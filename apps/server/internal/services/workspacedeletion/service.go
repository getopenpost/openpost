package workspacedeletion

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/url"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/auth"
	"github.com/openpost/backend/internal/services/identity"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
	"github.com/uptrace/bun/dialect/pgdialect"
)

const ReauthAction = "workspace.delete"

type ErrorKind string

const (
	ErrorInvalid   ErrorKind = "invalid"
	ErrorAuth      ErrorKind = "auth"
	ErrorForbidden ErrorKind = "forbidden"
	ErrorNotFound  ErrorKind = "not_found"
	ErrorConflict  ErrorKind = "conflict"
)

type UseCaseError struct {
	Kind    ErrorKind
	Message string
}

func (e *UseCaseError) Error() string { return e.Message }

type Confirmation struct {
	CanonicalName   string
	CurrentPassword string
	ReauthGrant     string
}

type Blocker struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type Preview struct {
	WorkspaceID      string    `json:"workspace_id"`
	WorkspaceName    string    `json:"workspace_name"`
	Removed          []string  `json:"removed"`
	Retained         []string  `json:"retained"`
	RecoveryPossible bool      `json:"recovery_possible"`
	Blockers         []Blocker `json:"blockers"`
}

type Service struct {
	db        *bun.DB
	auth      *auth.Service
	identity  *identity.Service
	decryptor AcceptURLDecryptor
}

type AcceptURLDecryptor interface {
	Decrypt([]byte) (string, error)
}

func NewService(db *bun.DB, authService *auth.Service, identityService *identity.Service, decryptors ...AcceptURLDecryptor) *Service {
	service := &Service{db: db, auth: authService, identity: identityService}
	if len(decryptors) > 0 {
		service.decryptor = decryptors[0]
	}
	return service
}

func (s *Service) Preview(ctx context.Context, workspaceID string, actor workspaceaccess.ActorFacts) (Preview, error) {
	workspace, err := s.authorizeOwner(ctx, workspaceID, actor)
	if err != nil {
		return Preview{}, err
	}
	blockers, err := s.blockers(ctx, s.db, workspace)
	if err != nil {
		return Preview{}, err
	}
	return Preview{
		WorkspaceID: workspace.ID, WorkspaceName: workspace.Name,
		Removed:          []string{"access", "content", "connected_assets"},
		Retained:         []string{"required_records"},
		RecoveryPossible: false, Blockers: blockers,
	}, nil
}

func (s *Service) Delete(ctx context.Context, workspaceID string, actor workspaceaccess.ActorFacts, confirmation Confirmation) error {
	workspace, objectKeys, err := s.prepareDeletion(ctx, workspaceID, actor, confirmation)
	if err != nil {
		return err
	}
	return s.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		return s.deleteInTransaction(txCtx, tx, workspace, actor, confirmation, objectKeys)
	})
}

func (s *Service) prepareDeletion(ctx context.Context, workspaceID string, actor workspaceaccess.ActorFacts, confirmation Confirmation) (*models.Workspace, []string, error) {
	workspace, err := s.authorizeOwner(ctx, workspaceID, actor)
	if err != nil {
		return nil, nil, err
	}
	if confirmation.CanonicalName != workspace.Name {
		return nil, nil, &UseCaseError{Kind: ErrorInvalid, Message: "Workspace name confirmation does not match the canonical name"}
	}
	blockers, err := s.blockers(ctx, s.db, workspace)
	if err != nil {
		return nil, nil, err
	}
	if len(blockers) > 0 {
		return nil, nil, &UseCaseError{Kind: ErrorConflict, Message: blockers[0].Message}
	}
	if err := s.reauthenticate(ctx, actor, confirmation); err != nil {
		return nil, nil, err
	}
	objectKeys, err := storedObjectKeys(ctx, s.db, workspaceID)
	if err != nil {
		return nil, nil, err
	}
	return workspace, objectKeys, nil
}

func (s *Service) deleteInTransaction(ctx context.Context, tx bun.Tx, workspace *models.Workspace, actor workspaceaccess.ActorFacts, confirmation Confirmation, objectKeys []string) error {
	// Every Workspace deletion in the Organization shares this lock, so two
	// concurrent requests cannot both observe a non-final Workspace.
	if err := organizationguard.LockOrganization(ctx, tx, workspace.OrganizationID); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	// FOR UPDATE: this transaction deletes the Workspace row.
	var current models.Workspace
	if err := tx.NewSelect().Model(&current).Where("id = ?", workspace.ID).For("UPDATE").Scan(ctx); err != nil {
		return err
	}
	if current.Name != confirmation.CanonicalName {
		return &UseCaseError{Kind: ErrorConflict, Message: "The Workspace name changed; review the deletion preview and enter the current canonical name"}
	}
	var member models.OrganizationMember
	err := tx.NewSelect().Model(&member).Where("organization_id = ? AND user_id = ?", current.OrganizationID, actor.UserID).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) || member.Role != models.OrganizationRoleOwner {
		return &UseCaseError{Kind: ErrorForbidden, Message: "Organization Owner role required"}
	}
	if err != nil {
		return err
	}
	currentBlockers, err := s.blockers(ctx, tx, &current)
	if err != nil {
		return err
	}
	if len(currentBlockers) > 0 {
		return &UseCaseError{Kind: ErrorConflict, Message: currentBlockers[0].Message}
	}
	if _, err := EnqueueStorageCleanup(ctx, tx, objectKeys); err != nil {
		return err
	}
	event := &models.WorkspaceLifecycleAuditEvent{
		ID: uuid.NewString(), OrganizationID: current.OrganizationID, WorkspaceID: current.ID,
		WorkspaceName: current.Name, ActorUserID: actor.UserID, Action: "workspace.deleted", CreatedAt: time.Now().UTC(),
	}
	if _, err := tx.NewInsert().Model(event).Exec(ctx); err != nil {
		return err
	}
	return DeleteWorkspaceData(ctx, tx, []string{workspace.ID}, s.decryptor)
}

func (s *Service) authorizeOwner(ctx context.Context, workspaceID string, actor workspaceaccess.ActorFacts) (*models.Workspace, error) {
	if strings.TrimSpace(actor.CredentialWorkspaceID) != "" || actor.ExternalInstallationID != "" {
		return nil, &UseCaseError{Kind: ErrorForbidden, Message: "workspace-bound tokens cannot access organization-level resources"}
	}
	var workspace models.Workspace
	if err := s.db.NewSelect().Model(&workspace).Where("id = ?", workspaceID).Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, &UseCaseError{Kind: ErrorNotFound, Message: "Workspace not found"}
		}
		return nil, err
	}
	decision, err := identity.EvaluateOrganizationAccess(ctx, s.db, workspace.OrganizationID, actor.UserID, actor.SessionID, actor.TokenID)
	if err != nil {
		return nil, err
	}
	if !decision.Allowed {
		return nil, &UseCaseError{Kind: ErrorForbidden, Message: "organization SSO authentication is required"}
	}
	var member models.OrganizationMember
	if err := s.db.NewSelect().Model(&member).Where("organization_id = ? AND user_id = ?", workspace.OrganizationID, actor.UserID).Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, &UseCaseError{Kind: ErrorForbidden, Message: "organization not accessible"}
		}
		return nil, err
	}
	if member.Role != models.OrganizationRoleOwner {
		return nil, &UseCaseError{Kind: ErrorForbidden, Message: "Organization Owner role required"}
	}
	return &workspace, nil
}

func (s *Service) reauthenticate(ctx context.Context, actor workspaceaccess.ActorFacts, confirmation Confirmation) error {
	var user models.User
	if err := s.db.NewSelect().Model(&user).Where("id = ?", actor.UserID).Scan(ctx); err != nil {
		return &UseCaseError{Kind: ErrorAuth, Message: "account not found"}
	}
	if s.identity != nil && strings.TrimSpace(confirmation.ReauthGrant) != "" {
		if err := s.identity.ConsumeReauthGrant(ctx, confirmation.ReauthGrant, actor.UserID, actor.SessionID, ReauthAction); err == nil {
			return nil
		}
		return &UseCaseError{Kind: ErrorAuth, Message: "recent reauthentication is required"}
	}
	passwordAllowed := true
	if s.identity != nil {
		allowed, err := s.identity.PasswordCredentialAllowed(ctx, actor.UserID)
		if err != nil {
			return err
		}
		passwordAllowed = allowed
	}
	if passwordAllowed && s.auth != nil && s.auth.CheckPassword(confirmation.CurrentPassword, user.PasswordHash) {
		return nil
	}
	if strings.TrimSpace(confirmation.CurrentPassword) == "" && strings.TrimSpace(confirmation.ReauthGrant) == "" {
		return &UseCaseError{Kind: ErrorInvalid, Message: "a current password or one-time reauthentication grant is required"}
	}
	return &UseCaseError{Kind: ErrorAuth, Message: "recent reauthentication is required"}
}

type deletionDB interface {
	NewSelect() *bun.SelectQuery
	NewRaw(query string, args ...any) *bun.RawQuery
}

func (s *Service) blockers(ctx context.Context, db deletionDB, workspace *models.Workspace) ([]Blocker, error) {
	var state struct {
		WorkspaceCount int64 `bun:"workspace_count"`
		ActiveBilling  bool  `bun:"active_billing"`
		PendingWrites  bool  `bun:"pending_writes"`
	}
	err := db.NewRaw(`SELECT
			(SELECT count(*) FROM workspaces WHERE organization_id = ?0) AS workspace_count,
			EXISTS (SELECT 1 FROM billing_subscriptions WHERE workspace_id = ?1 AND LOWER(status) IN (?2)) AS active_billing,
			EXISTS (SELECT 1 FROM provider_write_attempts WHERE workspace_id = ?1 AND status IN (?3)) AS pending_writes`,
		workspace.OrganizationID,
		workspace.ID,
		bun.List([]string{"active", "trialing", "past_due"}),
		bun.List([]string{"prepared", "sending", "ambiguous"}),
	).Scan(ctx, &state)
	if err != nil {
		return nil, err
	}
	blockers := []Blocker{}
	if state.WorkspaceCount <= 1 {
		blockers = append(blockers, Blocker{Code: "final_workspace", Message: "Create another Workspace before deleting the Organization's final Workspace"})
	}
	if state.ActiveBilling {
		blockers = append(blockers, Blocker{Code: "active_billing", Message: "Move or cancel the active billing subscription before deleting this Workspace"})
	}
	jobWrites, cleanup, err := s.jobBlockers(ctx, db, workspace.ID)
	if err != nil {
		return nil, err
	}
	if state.PendingWrites || jobWrites {
		blockers = append(blockers, Blocker{Code: "pending_external_writes", Message: "Wait for publishing and provider actions to finish or resolve them before deleting this Workspace"})
	}
	if cleanup {
		blockers = append(blockers, Blocker{Code: "pending_cleanup", Message: "Wait for the active Workspace cleanup job to finish before deleting this Workspace"})
	}
	return blockers, nil
}

func (s *Service) jobBlockers(ctx context.Context, db deletionDB, workspaceID string) (bool, bool, error) {
	pending, cleanup, err := inspectWorkspaceJobs(ctx, db, []string{workspaceID}, nil, s.decryptor)
	return pending > 0, cleanup > 0, err
}

func storedObjectKeys(ctx context.Context, db deletionDB, workspaceID string) ([]string, error) {
	return StoredObjectKeys(ctx, db, []string{workspaceID})
}

// StoredObjectKeys returns the durable blob keys owned by the supplied
// Workspaces so their database rows and cleanup jobs can be committed together.
func StoredObjectKeys(ctx context.Context, db deletionDB, workspaceIDs []string) ([]string, error) {
	var media []models.MediaAttachment
	if len(workspaceIDs) == 0 {
		return []string{}, nil
	}
	if err := db.NewSelect().Model(&media).Column("file_path", "thumbnail_object_key", "thumbnails").Where("workspace_id IN (?)", bun.List(workspaceIDs)).Scan(ctx); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	keys := extractMediaObjectKeys(media)
	ordered := make([]string, 0, len(keys))
	for key := range keys {
		ordered = append(ordered, key)
	}
	sort.Strings(ordered)
	return ordered, nil
}

func extractMediaObjectKeys(media []models.MediaAttachment) map[string]struct{} {
	keys := make(map[string]struct{}, len(media))
	for _, item := range media {
		fileKey := ""
		if strings.TrimSpace(item.FilePath) != "" {
			fileKey = filepath.Base(item.FilePath)
		}
		for _, key := range []string{fileKey, item.ThumbnailObjectKey} {
			if strings.TrimSpace(key) != "" {
				keys[key] = struct{}{}
			}
		}
		var thumbnails map[string]string
		if json.Unmarshal([]byte(item.ThumbnailsJSON), &thumbnails) == nil {
			for _, key := range thumbnails {
				if strings.TrimSpace(key) != "" {
					keys[key] = struct{}{}
				}
			}
		}
	}
	return keys
}

type PendingWork struct {
	ProviderWrites int `json:"pending_provider_writes"`
	Jobs           int `json:"pending_jobs"`
	CleanupJobs    int `json:"pending_cleanup_jobs"`
}

func InspectPendingWorkWithReferences(ctx context.Context, db deletionDB, workspaceIDs, extraReferences []string, decryptors ...AcceptURLDecryptor) (PendingWork, error) {
	result := PendingWork{}
	if len(workspaceIDs) == 0 && len(extraReferences) == 0 {
		return result, nil
	}
	count, err := pendingProviderWriteCount(ctx, db, workspaceIDs)
	if err != nil {
		return result, err
	}
	result.ProviderWrites = int(count)
	result.Jobs, result.CleanupJobs, err = inspectWorkspaceJobs(ctx, db, workspaceIDs, extraReferences, firstDecryptor(decryptors))
	if err != nil {
		return result, err
	}
	return result, nil
}

func pendingProviderWriteCount(ctx context.Context, db deletionDB, workspaceIDs []string) (int64, error) {
	if len(workspaceIDs) == 0 {
		return 0, nil
	}
	return db.NewSelect().Model((*models.ProviderWriteAttempt)(nil)).
		Where("workspace_id IN (?)", bun.List(workspaceIDs)).
		Where("status IN (?) OR (status = ? AND LOWER(provider_state) = ?)", bun.List([]string{"prepared", "sending", "ambiguous"}), "accepted", "scheduled").
		Count(ctx)
}

// jobReferencePredicate matches a job that names one of the references in ?0
// by id, by scope, or as any string value anywhere in its payload.
const jobReferencePredicate = `(id = ANY(?0) OR scope_id = ANY(?0) OR EXISTS (
	SELECT 1 FROM jsonb_path_query(payload, 'strict $.**') AS value
	WHERE jsonb_typeof(value) = 'string' AND value #>> '{}' = ANY(?0)))`

type unfinishedJob struct {
	ID      string `bun:"id"`
	Type    string `bun:"type"`
	ScopeID string `bun:"scope_id"`
	Payload string `bun:"payload"`
}

// inspectWorkspaceJobs counts unfinished jobs that reference the Workspaces'
// records or extraReferences, by the rule of jobReferencePredicate: cleanup
// jobs that are due or running, and every other job except future media
// cleanup, which the deletion supersedes. Few jobs are unfinished while a
// Workspace can own tens of thousands of records, so it looks up what the jobs
// name instead of loading every record.
func inspectWorkspaceJobs(ctx context.Context, db deletionDB, workspaceIDs, extraReferences []string, decryptor AcceptURLDecryptor) (int, int, error) {
	var jobs []unfinishedJob
	err := db.NewRaw(`SELECT id, type, scope_id, payload
		FROM jobs
		WHERE status IN (?0, ?1)
		  AND NOT (type = ?2 AND status = ?0 AND run_at > ?3)`,
		jobregistry.StatusPending, jobregistry.StatusProcessing, jobregistry.TypeMediaCleanup, time.Now().UTC(),
	).Scan(ctx, &jobs)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return 0, 0, err
	}
	if len(jobs) == 0 {
		return 0, 0, nil
	}
	namesByJob := make([][]string, len(jobs))
	names := []string{}
	for i, job := range jobs {
		if namesByJob[i], err = job.names(); err != nil {
			return 0, 0, err
		}
		names = append(names, namesByJob[i]...)
	}
	references, err := namedReferences(ctx, db, workspaceIDs, names, decryptor)
	if err != nil {
		return 0, 0, err
	}
	deleted := make(map[string]bool, len(references)+len(extraReferences))
	for _, reference := range nonEmptyReferences(append(references, extraReferences...)) {
		deleted[reference] = true
	}
	var pending, cleanup int
	for i, job := range jobs {
		if !slices.ContainsFunc(namesByJob[i], func(name string) bool { return deleted[name] }) {
			continue
		}
		if job.Type == jobregistry.TypeStorageDelete || job.Type == jobregistry.TypeMediaCleanup {
			cleanup++
		} else {
			pending++
		}
	}
	return pending, cleanup, nil
}

// namedReferences returns the deletion references that appear in names. It
// must find everything loadDeletionReferences would.
func namedReferences(ctx context.Context, db deletionDB, workspaceIDs, names []string, decryptor AcceptURLDecryptor) ([]string, error) {
	if len(workspaceIDs) == 0 {
		return nil, nil
	}
	var ids []string
	if err := db.NewRaw(`SELECT id FROM (`+workspaceReferencesQuery+`) AS reference (id) WHERE id = ANY(?1)`,
		pgdialect.Array(workspaceIDs), pgdialect.Array(names)).Scan(ctx, &ids); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	objectKeys, err := namedObjectKeys(ctx, db, workspaceIDs, names)
	if err != nil {
		return nil, err
	}
	legacyJobIDs, err := legacyInvitationDeliveryJobIDsMatching(ctx, db, workspaceIDs, names, decryptor)
	if err != nil {
		return nil, err
	}
	return slices.Concat(workspaceIDs, ids, objectKeys, legacyJobIDs), nil
}

// names lists every string that can name a record: the job's id, its scope and
// each string value anywhere in its payload.
func (j unfinishedJob) names() ([]string, error) {
	names := []string{j.ID, j.ScopeID}
	var payload any
	decoder := json.NewDecoder(strings.NewReader(j.Payload))
	decoder.UseNumber() // A number no float can hold is still valid jsonb.
	if err := decoder.Decode(&payload); err != nil {
		return nil, fmt.Errorf("read the payload of job %s: %w", j.ID, err)
	}
	collectJSONStrings(payload, func(value string) { names = append(names, value) })
	return names, nil
}

func collectJSONStrings(node any, add func(string)) {
	switch value := node.(type) {
	case string:
		add(value)
	case []any:
		for _, item := range value {
			collectJSONStrings(item, add)
		}
	case map[string]any:
		for _, item := range value {
			collectJSONStrings(item, add)
		}
	}
}

// namedObjectKeys returns the stored object keys that appear in names. SQL only
// narrows the rows and must keep every row extractMediaObjectKeys could match.
func namedObjectKeys(ctx context.Context, db deletionDB, workspaceIDs, names []string) ([]string, error) {
	var media []models.MediaAttachment
	err := db.NewRaw(`SELECT file_path, thumbnail_object_key, thumbnails
		FROM media_attachments
		WHERE workspace_id = ANY(?0) AND (
			thumbnail_object_key = ANY(?1)
			OR rtrim(file_path, '/') = ''
			OR substring(rtrim(file_path, '/') FROM '[^/]*$') = ANY(?1)
			OR (jsonb_typeof(thumbnails) = 'object' AND EXISTS (
				SELECT 1 FROM jsonb_each_text(thumbnails) AS thumbnail WHERE thumbnail.value = ANY(?1)))
		)`,
		pgdialect.Array(workspaceIDs), pgdialect.Array(names),
	).Scan(ctx, &media)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	return slices.Collect(maps.Keys(extractMediaObjectKeys(media))), nil
}

// OrganizationBillingReferences returns the billing identifiers that jobs of
// the Organization can carry in their payloads.
func OrganizationBillingReferences(ctx context.Context, db deletionDB, organizationID string) ([]string, error) {
	refs := []string{}
	err := db.NewRaw(`SELECT provider_subscription_id FROM billing_subscriptions WHERE organization_id = ?0 AND provider_subscription_id <> ''
		UNION ALL SELECT checkout_attempt_id FROM billing_checkout_attempts WHERE organization_id = ?0
		UNION ALL SELECT provider_subscription_id FROM billing_checkout_attempts WHERE organization_id = ?0 AND provider_subscription_id <> ''`,
		organizationID).Scan(ctx, &refs)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return refs, err
}

// workspaceReferencesQuery lists every identifier of a Workspace's records
// that a job payload can carry.
const workspaceReferencesQuery = `WITH publication AS (SELECT id FROM publications WHERE workspace_id = ANY(?0)),
	rendition AS (SELECT id FROM renditions WHERE publication_id IN (SELECT id FROM publication)),
	invitation AS (SELECT id, email_delivery_job_id FROM workspace_invitations WHERE workspace_id = ANY(?0))
SELECT id FROM publication
UNION ALL SELECT id FROM publication_segments WHERE publication_id IN (SELECT id FROM publication)
UNION ALL SELECT id FROM rendition
UNION ALL SELECT id FROM rendition_segments WHERE rendition_id IN (SELECT id FROM rendition)
UNION ALL SELECT id FROM social_accounts WHERE workspace_id = ANY(?0)
UNION ALL SELECT id FROM media_attachments WHERE workspace_id = ANY(?0)
UNION ALL SELECT id FROM conversations WHERE workspace_id = ANY(?0)
UNION ALL SELECT id FROM direct_messages WHERE workspace_id = ANY(?0)
UNION ALL SELECT id FROM invitation
UNION ALL SELECT email_delivery_job_id FROM invitation WHERE email_delivery_job_id <> ''
UNION ALL SELECT delivery_id FROM workspace_invitation_delivery_events WHERE invitation_id IN (SELECT id FROM invitation)
UNION ALL SELECT id FROM publication_builds WHERE workspace_id = ANY(?0)
UNION ALL SELECT provider_subscription_id FROM billing_subscriptions WHERE workspace_id = ANY(?0) AND provider_subscription_id <> ''
UNION ALL SELECT checkout_attempt_id FROM billing_checkout_attempts WHERE workspace_id = ANY(?0)
UNION ALL SELECT provider_subscription_id FROM billing_checkout_attempts WHERE workspace_id = ANY(?0) AND provider_subscription_id <> ''`

func loadDeletionReferences(ctx context.Context, db deletionDB, workspaceIDs, objectKeys []string, decryptor AcceptURLDecryptor) ([]string, error) {
	refs := append(append([]string{}, workspaceIDs...), objectKeys...)
	if len(workspaceIDs) == 0 {
		return refs, nil
	}
	var ids []string
	if err := db.NewRaw(workspaceReferencesQuery, pgdialect.Array(workspaceIDs)).Scan(ctx, &ids); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	legacyJobIDs, err := legacyInvitationDeliveryJobIDs(ctx, db, workspaceIDs, decryptor)
	if err != nil {
		return nil, err
	}
	return append(append(refs, ids...), legacyJobIDs...), nil
}

func legacyInvitationDeliveryJobIDs(ctx context.Context, db deletionDB, workspaceIDs []string, decryptor AcceptURLDecryptor) ([]string, error) {
	return legacyInvitationDeliveryJobIDsMatching(ctx, db, workspaceIDs, nil, decryptor)
}

//nolint:gocyclo // Each legacy-field and cryptographic boundary check must fail closed.
func legacyInvitationDeliveryJobIDsMatching(ctx context.Context, db deletionDB, workspaceIDs, candidateJobIDs []string, decryptor AcceptURLDecryptor) ([]string, error) {
	if decryptor == nil {
		return []string{}, nil
	}
	type invitationBoundary struct {
		ID string `bun:"id"`
	}
	var boundaries []invitationBoundary
	if err := db.NewSelect().TableExpr("workspace_invitations AS invitation").
		ColumnExpr("invitation.id").
		Where("invitation.workspace_id IN (?)", bun.List(workspaceIDs)).Scan(ctx, &boundaries); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	if len(boundaries) == 0 {
		return []string{}, nil
	}
	// Legacy invitation emails name neither the invitation nor the Workspace;
	// only their encrypted accept URL ties them to one.
	var jobs []models.Job
	query := db.NewSelect().Model(&jobs).Column("id", "payload").
		Where("type = ?", jobregistry.TypeNotificationEmail).
		Where("COALESCE(payload->>'invitation_id', '') = '' AND COALESCE(payload->>'workspace_id', '') = ''").
		Where("COALESCE(payload->>'accept_url_encrypted', '') <> ''")
	if candidateJobIDs != nil {
		query = query.Where("id = ANY(?)", pgdialect.Array(candidateJobIDs))
	}
	if err := query.Scan(ctx); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	jobIDs := []string{}
	for _, job := range jobs {
		var payload struct {
			InvitationID string `json:"invitation_id"`
			WorkspaceID  string `json:"workspace_id"`
			DeliveryID   string `json:"delivery_id"`
			AcceptURLEnc []byte `json:"accept_url_encrypted"`
		}
		if json.Unmarshal([]byte(job.Payload), &payload) != nil || payload.InvitationID != "" || payload.WorkspaceID != "" || len(payload.AcceptURLEnc) == 0 {
			continue
		}
		acceptURL, err := decryptor.Decrypt(payload.AcceptURLEnc)
		if err != nil {
			continue
		}
		parsed, err := url.Parse(acceptURL)
		if err != nil || strings.TrimSpace(parsed.Query().Get("token")) == "" {
			continue
		}
		tokenHash := hashInvitationToken(parsed.Query().Get("token"))
		for _, boundary := range boundaries {
			expectedID := uuid.NewSHA1(uuid.NameSpaceOID, []byte("workspace-invitation\x00"+boundary.ID+":"+tokenHash)).String()
			if job.ID == expectedID && (payload.DeliveryID == "" || payload.DeliveryID == expectedID) {
				jobIDs = append(jobIDs, job.ID)
				break
			}
		}
	}
	return jobIDs, nil
}

func hashInvitationToken(token string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(token)))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func firstDecryptor(decryptors []AcceptURLDecryptor) AcceptURLDecryptor {
	if len(decryptors) == 0 {
		return nil
	}
	return decryptors[0]
}

const StorageCleanupBatchSize = jobregistry.StorageDeleteMaxKeys

func EnqueueStorageCleanup(ctx context.Context, tx bun.Tx, objectKeys []string) ([]string, error) {
	return jobregistry.EnqueueStorageDeletes(ctx, tx, objectKeys)
}

// DeleteWorkspaceData deletes the Workspaces and, through their foreign keys,
// everything they own. Jobs and media that designs still protect have no
// cascading key and are handled here.
func DeleteWorkspaceData(ctx context.Context, tx bun.Tx, workspaceIDs []string, decryptors ...AcceptURLDecryptor) error {
	if len(workspaceIDs) == 0 {
		return nil
	}
	references, err := loadDeletionReferences(ctx, tx, workspaceIDs, nil, firstDecryptor(decryptors))
	if err != nil {
		return err
	}
	if err := DeleteJobsReferencing(ctx, tx, references); err != nil {
		return err
	}
	workspaceList := pgdialect.Array(workspaceIDs)
	for _, statement := range []string{
		// Screenshot templates, designs, design templates and Brand Kit fonts
		// protect their media from deletion (ON DELETE RESTRICT), which the
		// cascade from the Workspace checks before it reaches the designs;
		// release that ownership before the media goes.
		`DELETE FROM screenshot_template_media_references WHERE media_id IN (SELECT id FROM media_attachments WHERE workspace_id = ANY(?0))`,
		`DELETE FROM screenshot_template_recipe_media_references WHERE media_id IN (SELECT id FROM media_attachments WHERE workspace_id = ANY(?0))`,
		`DELETE FROM design_revision_media_references WHERE media_id IN (SELECT id FROM media_attachments WHERE workspace_id = ANY(?0))`,
		`DELETE FROM design_media_references WHERE media_id IN (SELECT id FROM media_attachments WHERE workspace_id = ANY(?0))`,
		`DELETE FROM design_template_media_references WHERE media_id IN (SELECT id FROM media_attachments WHERE workspace_id = ANY(?0))`,
		`DELETE FROM brand_fonts WHERE media_id IN (SELECT id FROM media_attachments WHERE workspace_id = ANY(?0))`,
		`DELETE FROM workspaces WHERE id = ANY(?0)`,
	} {
		if _, err := tx.NewRaw(statement, workspaceList).Exec(ctx); err != nil {
			return err
		}
	}
	return nil
}

// DeleteJobsReferencing deletes every job, in any status, that names one of
// the references by id, by scope or anywhere in its payload.
func DeleteJobsReferencing(ctx context.Context, tx bun.Tx, references []string) error {
	references = nonEmptyReferences(references)
	if len(references) == 0 {
		return nil
	}
	_, err := tx.NewRaw(`DELETE FROM jobs WHERE `+jobReferencePredicate, pgdialect.Array(references)).Exec(ctx)
	return err
}

// nonEmptyReferences drops blank values, which would otherwise match every
// job without a scope.
func nonEmptyReferences(references []string) []string {
	out := make([]string, 0, len(references))
	for _, reference := range references {
		if strings.TrimSpace(reference) != "" {
			out = append(out, reference)
		}
	}
	return out
}
