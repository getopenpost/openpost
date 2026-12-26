// Package jobregistry owns durable job identities and scheduling policy that
// must be shared by enqueue callers, migrations, and the queue worker.
package jobregistry

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/uptrace/bun"
)

const (
	StatusPending        = "pending"
	StatusProcessing     = "processing"
	StatusCompleted      = "completed"
	StatusFailed         = "failed"
	StorageDeleteMaxKeys = 10_000

	mediaCleanupDedupeKey       = "daily"
	queueReminderSweepScope     = "notifications"
	queueReminderSweepDedupeKey = "hourly"
)

// Identity is the exact database key used to deduplicate active jobs.
type Identity struct {
	ScopeID   string
	DedupeKey string
}

// MediaCleanupPayload identifies the workspace lifecycle sweep. Historical
// payloads may also contain a days field; JSON decoding deliberately ignores it
// because retention policy belongs to medialifecycle and is not configurable.
type MediaCleanupPayload struct {
	WorkspaceID string `json:"workspace_id"`
}

type PublicationBuildPayload struct {
	BuildID string `json:"build_id"`
}

type BotIngressPayload struct {
	EventID     string `json:"event_id"`
	WorkspaceID string `json:"workspace_id,omitempty"`
}

type InvalidPayloadError struct {
	err error
}

func (err *InvalidPayloadError) Error() string { return err.err.Error() }
func (err *InvalidPayloadError) Unwrap() error { return err.err }

func IsInvalidPayload(err error) bool {
	var invalid *InvalidPayloadError
	return errors.As(err, &invalid)
}

func Lookup(jobType string) (Definition, bool) {
	definition, ok := definitions[jobType]
	return definition, ok
}

// NewJob builds a pending Job row from the registered defaults. Production
// code creates jobs through Enqueue, which also applies the dedupe identity;
// tests use NewJob to build fixture rows in other states.
func NewJob(jobType, payload string, runAt time.Time) (*models.Job, error) {
	definition, ok := Lookup(jobType)
	if !ok {
		return nil, fmt.Errorf("job type %q is not registered", jobType)
	}
	now := time.Now().UTC()
	if runAt.IsZero() {
		runAt = now
	}
	return &models.Job{
		ID:          uuid.NewString(),
		Type:        definition.Type,
		Payload:     payload,
		Status:      StatusPending,
		RunAt:       runAt.UTC(),
		MaxAttempts: definition.DefaultMaxAttempts,
		CreatedAt:   now,
	}, nil
}

// Spec describes one Job to create. Retry policy always comes from the
// registered definition.
type Spec struct {
	Type    string
	Payload string
	// RunAt is when the job becomes due; zero means now.
	RunAt time.Time
	// ID fixes the job ID when another record must name the job first, such
	// as an authorization receipt, a delivery row or an API response.
	ID string
	// Identity deduplicates active jobs of a kind without a registered
	// identity. Kinds with one derive it from the payload instead.
	Identity Identity
	// Coalesce creates nothing when an active job already holds the identity
	// or another active-uniqueness key, or the fixed ID already exists.
	Coalesce bool
}

// Enqueue is the one way to create a durable Job. It applies the registered
// defaults and dedupe identity and inserts the Job in the caller's
// transaction. created is false only when Coalesce found an existing job.
func Enqueue(ctx context.Context, db bun.IDB, spec Spec) (job *models.Job, created bool, err error) {
	job, err = NewJob(spec.Type, spec.Payload, spec.RunAt)
	if err != nil {
		return nil, false, err
	}
	if spec.ID != "" {
		job.ID = spec.ID
	}
	identity := spec.Identity
	if definition := definitions[job.Type]; definition.identity != nil {
		if spec.Identity != (Identity{}) {
			return nil, false, fmt.Errorf("job type %q derives its identity from the payload", job.Type)
		}
		if identity, err = definition.identity(job.Payload); err != nil {
			return nil, false, err
		}
	}
	job.ScopeID = strings.TrimSpace(identity.ScopeID)
	job.DedupeKey = strings.TrimSpace(identity.DedupeKey)
	insert := db.NewInsert().Model(job)
	if spec.Coalesce {
		insert = insert.On("CONFLICT DO NOTHING")
	}
	result, err := insert.Exec(ctx)
	if err != nil {
		return nil, false, fmt.Errorf("enqueue %s: %w", job.Type, err)
	}
	if !spec.Coalesce {
		return job, true, nil
	}
	rows, err := result.RowsAffected()
	if err != nil {
		return nil, false, fmt.Errorf("inspect %s enqueue: %w", job.Type, err)
	}
	return job, rows == 1, nil
}

// ReplacePayload changes what a stored job does and keeps its identity in
// step. The caller holds the job.
func ReplacePayload(ctx context.Context, db bun.IDB, jobID, jobType, payload string) error {
	definition, ok := definitions[jobType]
	if !ok || definition.identity == nil {
		return fmt.Errorf("job type %q does not derive its identity from the payload", jobType)
	}
	identity, err := definition.identity(payload)
	if err != nil {
		return err
	}
	_, err = db.NewUpdate().Model((*models.Job)(nil)).
		Set("payload = ?", payload).
		Set("scope_id = ?", strings.TrimSpace(identity.ScopeID)).
		Set("dedupe_key = ?", strings.TrimSpace(identity.DedupeKey)).
		Where("id = ? AND type = ?", jobID, jobType).
		Exec(ctx)
	return err
}

// publishPublicationPayload is the delivery identity every publish job
// payload carries. Content and settings fields stay with their writers.
type publishPublicationPayload struct {
	PublicationID        string `json:"publication_id"`
	RenditionID          string `json:"rendition_id"`
	AuthorizationBatchID string `json:"authorization_batch_id"`
}

// publishPublicationIdentity keys a delivery by its authorization batch and
// target, so one authorization can never have two active delivery jobs.
func publishPublicationIdentity(payload string) (Identity, error) {
	var decoded publishPublicationPayload
	if err := json.Unmarshal([]byte(payload), &decoded); err != nil {
		return Identity{}, &InvalidPayloadError{err: fmt.Errorf("decode publish publication payload: %w", err)}
	}
	publicationID := strings.TrimSpace(decoded.PublicationID)
	batchID := strings.TrimSpace(decoded.AuthorizationBatchID)
	if publicationID == "" || batchID == "" {
		return Identity{}, &InvalidPayloadError{err: errors.New("publication_id and authorization_batch_id are required for publishing")}
	}
	target := strings.TrimSpace(decoded.RenditionID)
	if target == "" {
		target = "*"
	}
	return Identity{ScopeID: publicationID, DedupeKey: "authorization:" + batchID + ":" + target}, nil
}

// StorageMultipartUpload names an incomplete storage multipart upload that a
// storage deletion job aborts.
type StorageMultipartUpload struct {
	Key      string `json:"key"`
	UploadID string `json:"upload_id"`
}

// StorageDeletePayload is the storage deletion job payload.
type StorageDeletePayload struct {
	Keys             []string                 `json:"keys"`
	MultipartUploads []StorageMultipartUpload `json:"multipart_uploads,omitempty"`
}

// EnqueueStorageDeletes records object cleanup in the caller's transaction so
// database ownership cannot disappear before the worker has the object keys.
func EnqueueStorageDeletes(ctx context.Context, db bun.IDB, objectKeys []string) ([]string, error) {
	return EnqueueStorageCleanup(ctx, db, objectKeys, nil)
}

// EnqueueStorageCleanup also aborts incomplete multipart uploads. Each upload
// travels in the job that deletes its object key.
func EnqueueStorageCleanup(ctx context.Context, db bun.IDB, objectKeys []string, uploads []StorageMultipartUpload) ([]string, error) {
	jobIDs := make([]string, 0, (len(objectKeys)+StorageDeleteMaxKeys-1)/StorageDeleteMaxKeys)
	for start := 0; start < len(objectKeys); start += StorageDeleteMaxKeys {
		end := min(start+StorageDeleteMaxKeys, len(objectKeys))
		batch := StorageDeletePayload{Keys: objectKeys[start:end]}
		inBatch := make(map[string]struct{}, len(batch.Keys))
		for _, key := range batch.Keys {
			inBatch[key] = struct{}{}
		}
		for _, upload := range uploads {
			if _, ok := inBatch[upload.Key]; ok {
				batch.MultipartUploads = append(batch.MultipartUploads, upload)
			}
		}
		payload, err := json.Marshal(batch)
		if err != nil {
			return nil, fmt.Errorf("encode storage deletion payload: %w", err)
		}
		job, err := NewJob(TypeStorageDelete, string(payload), time.Now().UTC())
		if err != nil {
			return nil, err
		}
		if _, err := db.NewInsert().Model(job).Exec(ctx); err != nil {
			return nil, fmt.Errorf("enqueue storage deletion: %w", err)
		}
		jobIDs = append(jobIDs, job.ID)
	}
	return jobIDs, nil
}

// IdentityForPayload decodes the registered payload instead of inspecting its
// serialized bytes. It is used by forward migrations as well as enqueue code.
func IdentityForPayload(jobType, payload string) (Identity, error) {
	definition, ok := Lookup(jobType)
	if !ok || definition.identity == nil {
		return Identity{}, fmt.Errorf("job type %q has no registered identity", jobType)
	}
	return definition.identity(payload)
}

func DecodeMediaCleanupPayload(payload string) (MediaCleanupPayload, error) {
	var decoded MediaCleanupPayload
	if err := json.Unmarshal([]byte(payload), &decoded); err != nil {
		return MediaCleanupPayload{}, &InvalidPayloadError{err: fmt.Errorf("decode media cleanup payload: %w", err)}
	}
	decoded.WorkspaceID = strings.TrimSpace(decoded.WorkspaceID)
	if decoded.WorkspaceID == "" {
		return MediaCleanupPayload{}, &InvalidPayloadError{err: errors.New("workspace_id is required for media cleanup")}
	}
	return decoded, nil
}

func mediaCleanupIdentity(payload string) (Identity, error) {
	decoded, err := DecodeMediaCleanupPayload(payload)
	if err != nil {
		return Identity{}, err
	}
	return MediaCleanupIdentity(decoded.WorkspaceID)
}

func DecodePublicationBuildPayload(payload string) (PublicationBuildPayload, error) {
	var decoded PublicationBuildPayload
	if err := json.Unmarshal([]byte(payload), &decoded); err != nil {
		return PublicationBuildPayload{}, &InvalidPayloadError{err: fmt.Errorf("decode publication build payload: %w", err)}
	}
	decoded.BuildID = strings.TrimSpace(decoded.BuildID)
	if decoded.BuildID == "" {
		return PublicationBuildPayload{}, &InvalidPayloadError{err: errors.New("build_id is required for publication build")}
	}
	return decoded, nil
}

func publicationBuildIdentity(payload string) (Identity, error) {
	decoded, err := DecodePublicationBuildPayload(payload)
	if err != nil {
		return Identity{}, err
	}
	return PublicationBuildIdentity(decoded.BuildID)
}

func EncodeBotIngressPayload(payload BotIngressPayload) (string, error) {
	payload.EventID = strings.TrimSpace(payload.EventID)
	payload.WorkspaceID = strings.TrimSpace(payload.WorkspaceID)
	if !validBotIngressReference(payload.EventID, true) || !validBotIngressReference(payload.WorkspaceID, false) {
		return "", &InvalidPayloadError{err: errors.New("invalid bot ingress event reference")}
	}
	encoded, err := json.Marshal(payload)
	if err != nil {
		return "", &InvalidPayloadError{err: fmt.Errorf("encode bot ingress payload: %w", err)}
	}
	return string(encoded), nil
}

func DecodeBotIngressPayload(payload string) (BotIngressPayload, error) {
	var decoded BotIngressPayload
	decoder := json.NewDecoder(strings.NewReader(payload))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&decoded); err != nil {
		return BotIngressPayload{}, &InvalidPayloadError{err: fmt.Errorf("decode bot ingress payload: %w", err)}
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		return BotIngressPayload{}, &InvalidPayloadError{err: errors.New("decode bot ingress payload: trailing data")}
	}
	decoded.EventID = strings.TrimSpace(decoded.EventID)
	decoded.WorkspaceID = strings.TrimSpace(decoded.WorkspaceID)
	if !validBotIngressReference(decoded.EventID, true) || !validBotIngressReference(decoded.WorkspaceID, false) {
		return BotIngressPayload{}, &InvalidPayloadError{err: errors.New("invalid bot ingress event reference")}
	}
	return decoded, nil
}

func botIngressIdentity(payload string) (Identity, error) {
	decoded, err := DecodeBotIngressPayload(payload)
	if err != nil {
		return Identity{}, err
	}
	scopeID := decoded.WorkspaceID
	if scopeID == "" {
		scopeID = TypeBotIngress
	}
	return Identity{ScopeID: scopeID, DedupeKey: decoded.EventID}, nil
}

func validBotIngressReference(value string, required bool) bool {
	if required && value == "" || len(value) > 200 {
		return false
	}
	for _, char := range value {
		if char < 0x20 || char == 0x7f {
			return false
		}
	}
	return true
}

func PublicationBuildIdentity(buildID string) (Identity, error) {
	buildID = strings.TrimSpace(buildID)
	if buildID == "" {
		return Identity{}, errors.New("build_id is required for publication build")
	}
	return Identity{ScopeID: buildID, DedupeKey: "generate"}, nil
}

func MediaCleanupIdentity(workspaceID string) (Identity, error) {
	workspaceID = strings.TrimSpace(workspaceID)
	if workspaceID == "" {
		return Identity{}, errors.New("workspace_id is required for media cleanup")
	}
	return Identity{ScopeID: workspaceID, DedupeKey: mediaCleanupDedupeKey}, nil
}

// EnqueueMediaCleanup atomically creates one active recurring chain for a
// workspace. Completed and failed history never suppresses a new chain.
func EnqueueMediaCleanup(ctx context.Context, db bun.IDB, workspaceID string, runAt time.Time) (string, bool, error) {
	workspaceID = strings.TrimSpace(workspaceID)
	if workspaceID == "" {
		return "", false, errors.New("workspace_id is required for media cleanup")
	}
	if runAt.IsZero() {
		runAt = time.Now().UTC().Add(definitions[TypeMediaCleanup].Recurrence)
	}
	payload, err := json.Marshal(MediaCleanupPayload{WorkspaceID: workspaceID})
	if err != nil {
		return "", false, fmt.Errorf("encode media cleanup payload: %w", err)
	}
	identity, err := MediaCleanupIdentity(workspaceID)
	if err != nil {
		return "", false, err
	}
	job, err := NewJob(TypeMediaCleanup, string(payload), runAt)
	if err != nil {
		return "", false, err
	}
	job.ScopeID = identity.ScopeID
	job.DedupeKey = identity.DedupeKey
	var id string
	var created bool
	err = organizationguard.WithWorkspace(ctx, db, workspaceID, func(txCtx context.Context, fenced bun.IDB) error {
		var enqueueErr error
		id, created, enqueueErr = enqueueMediaCleanupOnce(txCtx, fenced, job)
		return enqueueErr
	})
	if err != nil {
		return "", false, err
	}
	return id, created, nil
}

// EnqueueQueueReminderSweep creates the single active recurring reminder scan.
func EnqueueQueueReminderSweep(ctx context.Context, db bun.IDB, runAt time.Time) (string, bool, error) {
	if runAt.IsZero() {
		runAt = time.Now().UTC()
	}
	job, err := NewJob(TypeQueueReminderSweep, `{}`, runAt)
	if err != nil {
		return "", false, err
	}
	job.ScopeID = queueReminderSweepScope
	job.DedupeKey = queueReminderSweepDedupeKey
	result, err := db.NewInsert().Model(job).On("CONFLICT DO NOTHING").Exec(ctx)
	if err != nil {
		return "", false, err
	}
	created, err := result.RowsAffected()
	if err != nil {
		return "", false, err
	}
	if created == 1 {
		return job.ID, true, nil
	}
	var id string
	err = db.NewSelect().Model((*models.Job)(nil)).Column("id").
		Where("type = ? AND scope_id = ? AND dedupe_key = ?", job.Type, job.ScopeID, job.DedupeKey).
		Where("status IN (?)", bun.List([]string{StatusPending, StatusProcessing})).Scan(ctx, &id)
	return id, false, err
}

func enqueueMediaCleanupOnce(ctx context.Context, db bun.IDB, job *models.Job) (string, bool, error) {
	result, err := db.NewInsert().Model(job).On("CONFLICT DO NOTHING").Exec(ctx)
	if err != nil {
		return "", false, fmt.Errorf("enqueue media cleanup: %w", err)
	}
	rows, err := result.RowsAffected()
	if err != nil {
		return "", false, fmt.Errorf("inspect media cleanup enqueue: %w", err)
	}
	if rows == 1 {
		return job.ID, true, nil
	}

	var existing models.Job
	if err := db.NewSelect().Model(&existing).
		Where("type = ? AND scope_id = ? AND dedupe_key = ?", job.Type, job.ScopeID, job.DedupeKey).
		Where("status IN (?, ?)", StatusPending, StatusProcessing).
		Limit(1).
		Scan(ctx); err != nil {
		return "", false, fmt.Errorf("load active media cleanup after enqueue conflict: %w", err)
	}
	return existing.ID, false, nil
}

// EnsureActiveDedupeIndex installs the cross-database uniqueness contract.
// The forward migration backfills exact identities before calling this helper.
func EnsureActiveDedupeIndex(ctx context.Context, db bun.IDB) error {
	_, err := db.NewCreateIndex().
		Index("jobs_active_dedupe_unique_idx").
		Table("jobs").
		Column("type", "scope_id", "dedupe_key").
		Unique().
		Where("status IN ('pending', 'processing') AND scope_id <> '' AND dedupe_key <> ''").
		IfNotExists().
		Exec(ctx)
	return err
}

// MediaUploadVerifyPayload names a pending direct upload whose stored object a
// job reads and hashes, and the size limit its completion applies.
type MediaUploadVerifyPayload struct {
	MediaID   string `json:"media_id"`
	SizeLimit int64  `json:"size_limit"`
}

func EncodeMediaUploadVerifyPayload(payload MediaUploadVerifyPayload) (string, error) {
	encoded, err := json.Marshal(payload)
	if err != nil {
		return "", fmt.Errorf("encode media upload verification payload: %w", err)
	}
	return string(encoded), nil
}

func DecodeMediaUploadVerifyPayload(payload string) (MediaUploadVerifyPayload, error) {
	var decoded MediaUploadVerifyPayload
	if err := json.Unmarshal([]byte(payload), &decoded); err != nil {
		return decoded, &InvalidPayloadError{err: err}
	}
	if strings.TrimSpace(decoded.MediaID) == "" || decoded.SizeLimit <= 0 {
		return decoded, &InvalidPayloadError{err: errors.New("media_id and size_limit are required")}
	}
	return decoded, nil
}

// mediaUploadVerifyIdentity allows one active verification per upload.
func mediaUploadVerifyIdentity(payload string) (Identity, error) {
	decoded, err := DecodeMediaUploadVerifyPayload(payload)
	if err != nil {
		return Identity{}, err
	}
	return Identity{ScopeID: decoded.MediaID, DedupeKey: "verify"}, nil
}

// PlanningRunPayload identifies one generation of a planning run.
type PlanningRunPayload struct {
	RunID      string `json:"run_id"`
	Generation int    `json:"generation"`
}

func DecodePlanningRunPayload(payload string) (PlanningRunPayload, error) {
	var decoded PlanningRunPayload
	if err := json.Unmarshal([]byte(payload), &decoded); err != nil {
		return decoded, &InvalidPayloadError{err: err}
	}
	if strings.TrimSpace(decoded.RunID) == "" || decoded.Generation < 1 {
		return decoded, &InvalidPayloadError{err: errors.New("run_id and generation are required")}
	}
	return decoded, nil
}

func planningRunIdentity(payload string) (Identity, error) {
	decoded, err := DecodePlanningRunPayload(payload)
	if err != nil {
		return Identity{}, err
	}
	return Identity{ScopeID: decoded.RunID, DedupeKey: fmt.Sprint(decoded.Generation)}, nil
}

// RepurposePayload identifies an immutable source analysis attempt.
type RepurposePayload struct {
	SuggestionID string `json:"suggestion_id"`
	Generation   int    `json:"generation"`
}

func DecodeRepurposePayload(payload string) (RepurposePayload, error) {
	var decoded RepurposePayload
	if err := json.Unmarshal([]byte(payload), &decoded); err != nil {
		return decoded, &InvalidPayloadError{err: err}
	}
	if strings.TrimSpace(decoded.SuggestionID) == "" || decoded.Generation < 1 {
		return decoded, &InvalidPayloadError{err: errors.New("suggestion_id and generation are required")}
	}
	return decoded, nil
}
func repurposeIdentity(payload string) (Identity, error) {
	decoded, err := DecodeRepurposePayload(payload)
	if err != nil {
		return Identity{}, err
	}
	return Identity{ScopeID: decoded.SuggestionID, DedupeKey: fmt.Sprint(decoded.Generation)}, nil
}

type CommentTriagePayload struct {
	WorkspaceID string `json:"workspace_id"`
	ItemID      string `json:"item_id"`
	Fingerprint string `json:"fingerprint"`
	Day         string `json:"day"`
}

func commentTriageIdentity(payload string) (Identity, error) {
	var p CommentTriagePayload
	if json.Unmarshal([]byte(payload), &p) != nil || p.WorkspaceID == "" || p.ItemID == "" || p.Fingerprint == "" || p.Day == "" {
		return Identity{}, &InvalidPayloadError{err: errors.New("invalid comment triage payload")}
	}
	return Identity{ScopeID: p.WorkspaceID, DedupeKey: p.ItemID + ":" + p.Fingerprint}, nil
}
