package publisher

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"maps"
	"strings"
	"sync"
	"time"

	"github.com/openpost/backend/internal/connectors"
	"github.com/openpost/backend/internal/deliveryfailure"
	"github.com/openpost/backend/internal/diagnostics"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	servicecrypto "github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/services/lifecycle"
	"github.com/openpost/backend/internal/services/mediasigner"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/services/provideruserresolutions"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/services/publishrecovery"
	"github.com/openpost/backend/internal/services/tokenmanager"
	"github.com/openpost/backend/internal/services/usage"
	"github.com/openpost/backend/internal/telemetry"
	"github.com/uptrace/bun"
	"golang.org/x/sync/errgroup"
)

type Service struct {
	connectionPublisher          func(context.Context, models.SocialAccount) (platform.Publisher, error)
	db                           *bun.DB
	tm                           *tokenmanager.TokenManager
	providerMu                   sync.RWMutex
	providers                    map[string]platform.Publisher
	connectorRegistry            *connectors.Registry
	connectorStore               *connectors.Store
	disableLinkedInThreadReplies bool
	publicMediaURL               string
	mediaSigner                  *mediasigner.Signer
	storage                      mediastore.BlobStorage
	mediaStateEncryptor          *servicecrypto.TokenEncryptor
	usage                        *usage.Service
	quota                        entitlements.Service
	notifications                *notifications.Service
	reposts                      RepostScheduler
	readiness                    *providerreadiness.Service
	telemetry                    telemetry.Recorder
	userResolutions              *provideruserresolutions.Service
}

type RepostScheduler interface {
	ScheduleForRendition(ctx context.Context, renditionID string) error
}

func NewService(db *bun.DB, tm *tokenmanager.TokenManager) *Service {
	return &Service{
		db:              db,
		tm:              tm,
		providers:       make(map[string]platform.Publisher),
		usage:           usage.NewService(db),
		quota:           entitlements.NewSelfHostedService(),
		userResolutions: provideruserresolutions.NewService(db),
	}
}

func (s *Service) SetDisableLinkedInThreadReplies(disable bool) {
	s.disableLinkedInThreadReplies = disable
}

func (s *Service) SetPublicMediaURL(url string) {
	s.publicMediaURL = url
}

func (s *Service) SetMediaSigner(signer *mediasigner.Signer) {
	s.mediaSigner = signer
}

func (s *Service) SetStorage(storage mediastore.BlobStorage) {
	s.storage = storage
}

func (s *Service) SetMediaStateEncryptor(encryptor *servicecrypto.TokenEncryptor) {
	s.mediaStateEncryptor = encryptor
}

func (s *Service) SetUsage(usageService *usage.Service) {
	if usageService != nil {
		s.usage = usageService
	}
}

func (s *Service) SetEntitlement(entitlement entitlements.Service) {
	if entitlement != nil {
		s.quota = entitlement
	}
}

func (s *Service) SetNotificationService(service *notifications.Service) {
	s.notifications = service
}

func (s *Service) SetRepostScheduler(service RepostScheduler) {
	s.reposts = service
}

func (s *Service) SetProviderReadiness(service *providerreadiness.Service) {
	s.readiness = service
}

func (s *Service) SetTelemetry(recorder telemetry.Recorder) {
	s.telemetry = recorder
}

func (s *Service) SetProvider(platformName string, publisher platform.Publisher) {
	s.providerMu.Lock()
	defer s.providerMu.Unlock()
	s.providers[platformName] = publisher
}

// SetConnectionPublisher installs the workspace publishing connection resolver.
func (s *Service) SetConnectionPublisher(resolve func(context.Context, models.SocialAccount) (platform.Publisher, error)) {
	s.connectionPublisher = resolve
}

func (s *Service) SetConnectorRegistry(registry *connectors.Registry, store *connectors.Store) {
	s.connectorRegistry = registry
	s.connectorStore = store
}

type publishJobTargets struct {
	PublicationID        string `json:"publication_id"`
	RenditionID          string `json:"rendition_id"`
	Action               string `json:"action"`
	AuthorizationBatchID string `json:"authorization_batch_id"`
}

// updateRetryableFailures applies a change to the retryable failed outputs a
// publish job owns: its explicit rendition, or otherwise its authorization
// targets within its batch. Reply jobs never own their rendition's delivery
// state.
func updateRetryableFailures(ctx context.Context, db bun.IDB, jobID, jobType, jobPayload string, change func(*bun.UpdateQuery) *bun.UpdateQuery) error {
	if jobType != jobregistry.TypePublishPublication {
		return nil
	}
	var targets publishJobTargets
	if err := json.Unmarshal([]byte(jobPayload), &targets); err != nil {
		return err
	}
	if targets.PublicationID == "" || targets.Action == "reply" {
		return nil
	}
	renditions := db.NewSelect().Model((*models.Rendition)(nil)).Column("id").Where("publication_id = ?", targets.PublicationID)
	batchID := strings.TrimSpace(targets.AuthorizationBatchID)
	switch {
	case targets.RenditionID != "":
		renditions = renditions.Where("id = ?", targets.RenditionID)
	case batchID != "" || jobID != "":
		authorized := db.NewSelect().
			Model((*models.PublicationAuthorization)(nil)).
			Column("rendition_id").
			Where("publication_id = ?", targets.PublicationID)
		if batchID != "" {
			authorized = authorized.Where("batch_id = ?", batchID)
		}
		if jobID != "" {
			authorized = authorized.Where("job_id = ?", jobID)
		}
		renditions = renditions.Where("id IN (?)", authorized)
	}
	for _, model := range []any{(*models.Rendition)(nil), (*models.RenditionSegment)(nil)} {
		query := change(db.NewUpdate().Model(model)).
			Where("status = ? AND error_retryable = ?", models.RenditionStatusFailed, true)
		if _, isRendition := model.(*models.Rendition); isRendition {
			query = query.Where("id IN (?)", renditions)
		} else {
			query = query.Where("rendition_id IN (?)", renditions)
		}
		if _, err := query.Exec(ctx); err != nil {
			return err
		}
	}
	return nil
}

// UpdateJobRetryAt keeps user-visible destination retry metadata aligned with
// the worker's final bounded and jittered run time. The worker calls it in the
// same transaction as its lease-fenced failure write, so a lost lease cannot
// change the retry time shown for a newer attempt.
func (s *Service) UpdateJobRetryAt(ctx context.Context, db bun.IDB, jobID, jobType, jobPayload string, retryAt time.Time) error {
	return updateRetryableFailures(ctx, db, jobID, jobType, jobPayload, func(query *bun.UpdateQuery) *bun.UpdateQuery {
		return query.Set("error_retry_at = ?", retryAt.UTC())
	})
}

// MarkTerminalPublishFailure stops advertising an automatic retry once the
// worker has exhausted a publish job's attempts. The worker calls it in the
// same transaction as its lease-fenced terminal failure write.
func (s *Service) MarkTerminalPublishFailure(ctx context.Context, db bun.IDB, jobID, jobType, jobPayload string) error {
	return updateRetryableFailures(ctx, db, jobID, jobType, jobPayload, func(query *bun.UpdateQuery) *bun.UpdateQuery {
		return query.Set("error_retryable = ?", false).Set("error_retry_at = NULL")
	})
}

func (s *Service) HandlePublishPublicationJob(ctx context.Context, jobPayload string) error {
	var payload publishJobPayload
	if err := json.Unmarshal([]byte(jobPayload), &payload); err != nil {
		return err
	}
	receipts, err := s.preflightPublicationAuthorization(ctx, payload)
	if err != nil {
		return s.handlePreflightError(ctx, payload.PublicationID, payload.RenditionID, err)
	}
	readinessIntent := publisherReadinessIntent(receipts[0].ExecutionIntent)
	if payload.Action == "reply" {
		return s.publishRenditionReply(ctx, payload.RenditionID, payload.Body, payload.ParentID, payload.Settings, &receipts[0], readinessIntent)
	}
	if payload.PublicationID == "" {
		return fmt.Errorf("publication_id is required")
	}

	log.Printf("[Publisher] Processing publication %s", payload.PublicationID)
	publication := new(models.Publication)
	if err := s.db.NewSelect().Model(publication).Where("id = ?", payload.PublicationID).Scan(ctx); err != nil {
		return err
	}
	if err := s.markPublicationPublishing(ctx, publication); err != nil {
		return err
	}

	renditions, receiptByRendition, err := s.loadAuthorizedRenditions(ctx, publication.ID, payload.RenditionID, receipts)
	if err != nil {
		return err
	}

	outcome := s.publishRenditions(ctx, publication, renditions, receiptByRendition, readinessIntent)
	if err := s.finalizePublication(ctx, publication); err != nil {
		return outcome.finalizationErr(err)
	}
	return outcome.err()
}

// accountConcurrency bounds how many accounts of one post upload at the same time.
const accountConcurrency = 4

// publishRenditions sends every destination and collects the failures, so one
// destination cannot strand another. Accounts go out together, because a long
// upload to one network must not hold back the rest. The versions of one
// account go out in authored order.
func (s *Service) publishRenditions(
	ctx context.Context,
	publication *models.Publication,
	renditions []models.Rendition,
	receipts map[string]*models.PublicationAuthorization,
	intent providerreadiness.ExecutionIntent,
) *publishOutcome {
	var accounts []string
	versions := map[string][]*models.Rendition{}
	for i := range renditions {
		account := renditions[i].SocialAccountID
		if versions[account] == nil {
			accounts = append(accounts, account)
		}
		versions[account] = append(versions[account], &renditions[i])
	}
	var (
		mu      sync.Mutex
		outcome publishOutcome
		group   errgroup.Group
	)
	fail := func(rendition *models.Rendition, wasRetry bool, err error) {
		mu.Lock()
		defer mu.Unlock()
		s.recordRenditionFailure(ctx, publication, rendition, wasRetry, err, &outcome)
	}
	group.SetLimit(accountConcurrency)
	for _, account := range accounts {
		group.Go(func() (err error) {
			// The worker recovers its own goroutine only.
			defer func() {
				if recovered := recover(); recovered != nil {
					err = &diagnostics.PanicError{Recovered: recovered, Frames: diagnostics.CaptureFrames(2)}
				}
			}()
			for _, rendition := range versions[account] {
				wasRetry := rendition.Status == models.RenditionStatusFailed
				if err := s.startRendition(ctx, publication, rendition, receipts[rendition.ID], intent, wasRetry); err != nil {
					fail(rendition, wasRetry, err)
				}
			}
			return nil
		})
	}
	if err := group.Wait(); err != nil {
		outcome.panics = errors.Join(outcome.panics, err)
	}
	return &outcome
}

func (s *Service) startRendition(
	ctx context.Context,
	publication *models.Publication,
	rendition *models.Rendition,
	receipt *models.PublicationAuthorization,
	intent providerreadiness.ExecutionIntent,
	wasRetry bool,
) error {
	if wasRetry {
		s.recordPublicationLifecycleEvent(ctx, publication.WorkspaceID, publication.ID, rendition.ID, lifecycle.EventRetried, lifecycle.StatusStarted, "retrying failed rendition", map[string]any{
			"platform": rendition.Platform,
		})
	}
	if err := s.markDeliveryPublishing(ctx, (*models.Rendition)(nil), rendition.ID); err != nil {
		return err
	}
	return s.publishRendition(ctx, publication, rendition, receipt, intent)
}

// loadAuthorizedRenditions returns the publication's deliverable renditions
// that this job's receipts authorize, in authored order.
func (s *Service) loadAuthorizedRenditions(ctx context.Context, publicationID, renditionID string, receipts []models.PublicationAuthorization) ([]models.Rendition, map[string]*models.PublicationAuthorization, error) {
	receiptByRendition := make(map[string]*models.PublicationAuthorization, len(receipts))
	allowedRenditionIDs := make([]string, 0, len(receipts))
	for index := range receipts {
		receiptByRendition[receipts[index].RenditionID] = &receipts[index]
		allowedRenditionIDs = append(allowedRenditionIDs, receipts[index].RenditionID)
	}
	var renditions []models.Rendition
	query := s.db.NewSelect().Model(&renditions).
		Where("publication_id = ?", publicationID).
		Where("status IN (?)", bun.List([]string{
			models.RenditionStatusDraft,
			models.RenditionStatusReady,
			models.RenditionStatusScheduled,
			models.RenditionStatusPublishing,
			models.RenditionStatusFailed,
		})).
		Where("(status != ? OR error_retryable = ?)", models.RenditionStatusFailed, true).
		Where("id IN (?)", bun.List(allowedRenditionIDs)).
		Order("position ASC", "id ASC")
	if renditionID != "" {
		query = query.Where("id = ?", renditionID)
	}
	if err := query.Scan(ctx); err != nil {
		return nil, nil, err
	}
	return renditions, receiptByRendition, nil
}

type publishOutcome struct {
	retry, pending               *RetryableError
	terminalWrite, panics, state error
}

// finalizationErr preserves a pending provider continuation or typed retry
// backoff even when finalization fails so the worker honors provider delays
// instead of falling back to default backoff or exhausting continuation retries.
func (o *publishOutcome) finalizationErr(finalizeErr error) error {
	if o.pending != nil {
		if o.retry != nil && o.retry.Failure.RetryAfter > o.pending.Failure.RetryAfter {
			o.pending.Failure.RetryAfter = o.retry.Failure.RetryAfter
		}
		return errors.Join(finalizeErr, o.pending, o.panics, o.state)
	}
	if o.retry != nil {
		return errors.Join(finalizeErr, o.retry, o.panics, o.state)
	}
	return errors.Join(finalizeErr, o.panics, o.state)
}

// err reports the job result. A pending provider receipt still needs
// reconciliation, so the job stays a continuation even when another
// destination asks for a longer retry delay.
func (o *publishOutcome) err() error {
	collected := errors.Join(o.panics, o.state)
	switch {
	case o.pending != nil:
		if o.retry != nil && o.retry.Failure.RetryAfter > o.pending.Failure.RetryAfter {
			o.pending.Failure.RetryAfter = o.retry.Failure.RetryAfter
		}
		return errors.Join(o.pending, collected)
	case o.retry != nil:
		return errors.Join(o.retry, collected)
	case o.terminalWrite != nil:
		return errors.Join(o.terminalWrite, collected)
	default:
		return collected
	}
}

func (s *Service) recordRenditionFailure(ctx context.Context, publication *models.Publication, rendition *models.Rendition, wasRetry bool, err error, outcome *publishOutcome) {
	if recovered := (*diagnostics.PanicError)(nil); errors.As(err, &recovered) {
		outcome.panics = errors.Join(outcome.panics, err)
	}
	if providerwrite.IsAmbiguous(err) {
		outcome.terminalWrite = err
	}
	failure := s.withPictureShape(ctx, rendition, deliveryfailure.Classify(err).Named(rendition.Platform))
	if failure.Retryable && (outcome.retry == nil || failure.RetryAfter > outcome.retry.Failure.RetryAfter) {
		outcome.retry = &RetryableError{Failure: failure, Provider: rendition.Platform, RenditionID: rendition.ID}
	}
	if stateErr := s.persistRenditionOutcome(ctx, rendition.ID, failure); stateErr != nil {
		outcome.state = errors.Join(outcome.state, stateErr)
		if errors.Is(stateErr, providerwrite.ErrWriteInProgress) {
			// Only the current lease holder can report a delivery failure.
			return
		}
		log.Printf("[Publisher] Failed to persist rendition %s outcome: %v", rendition.ID, stateErr)
	}
	if _, pending := providerwrite.IsPending(err); pending {
		outcome.pending = &RetryableError{Failure: failure, Provider: rendition.Platform, RenditionID: rendition.ID}
		return
	}
	log.Printf("[Publisher] Rendition %s failed (%s, status=%d, code=%s)", rendition.ID, failure.Kind, failure.HTTPStatus, failure.Code)
	if diagnostic := platform.ProviderErrorDiagnostic(err); diagnostic != "" {
		log.Printf("[Publisher] Rendition %s provider diagnostics (%s)", rendition.ID, diagnostic)
	}
	properties := map[string]any{
		"error_kind":  failure.Kind,
		"error_code":  failure.Code,
		"http_status": failure.HTTPStatus,
		"retryable":   failure.Retryable,
		"retry":       wasRetry,
	}
	metadata := mergePublisherSettings(properties, map[string]any{"platform": rendition.Platform})
	if detail := providerwrite.MediaFailure(err); detail != nil {
		metadata["media_failure"] = detail
	}
	s.recordPublicationLifecycleEvent(ctx, publication.WorkspaceID, publication.ID, rendition.ID, lifecycle.EventFailed, lifecycle.StatusFailed, "rendition publish failed", metadata)
	s.captureRenditionEvent(ctx, telemetry.EventRenditionFailed, publication, rendition, properties, "", time.Time{})
}

// handlePreflightError persists terminal authorization preflight failures
// atomically with publication finalization. If persisting that terminal state
// fails transiently, the returned error stays retryable so a later worker
// attempt can finish recording the failure instead of stranding the post.
func (s *Service) handlePreflightError(ctx context.Context, publicationID, renditionID string, err error) error {
	if failure := deliveryfailure.Classify(err); !failure.Retryable {
		if stateErr := s.persistTerminalPreflightFailure(ctx, publicationID, renditionID, failure); stateErr != nil {
			log.Printf("[Publisher] Failed to persist terminal preflight failure: %v", stateErr)
			return errors.Join(err, &RetryableError{Failure: Failure{
				Kind:      FailureUnknown,
				Code:      "publication_finalization_pending",
				Retryable: true,
				Action:    FailureActionRetry,
				Message:   stateErr.Error(),
			}})
		}
	}
	return err
}

// persistTerminalPreflightFailure keeps an authorized queued publication from
// remaining visibly scheduled after a terminal failure before any provider
// call. The immutable receipt-to-job link scopes the affected destinations;
// unauthenticated or tampered payload IDs cannot fail another publication.
// Rendition failures and publication finalization commit in one fenced
// transaction so a finalization rollback never leaves a publication stranded
// as scheduled with already-failed renditions.
func (s *Service) persistTerminalPreflightFailure(
	ctx context.Context,
	publicationID,
	renditionID string,
	failure Failure,
) error {
	execution, ok := providerwrite.JobExecutionFromContext(ctx)
	publicationID = strings.TrimSpace(publicationID)
	renditionID = strings.TrimSpace(renditionID)
	if !ok || publicationID == "" {
		return nil
	}

	var publication models.Publication
	if err := s.db.NewSelect().Model(&publication).
		Where("id = ? AND status = ?", publicationID, models.PublicationStatusScheduled).
		Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		return err
	}

	var receipts []models.PublicationAuthorization
	query := s.db.NewSelect().Model(&receipts).
		Where("job_id = ? AND publication_id = ?", execution.ID, publication.ID)
	if renditionID != "" {
		query = query.Where("rendition_id = ?", renditionID)
	}
	if err := query.Order("rendition_id ASC").Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		return err
	}
	if len(receipts) == 0 {
		return nil
	}

	var failed []string
	var status string
	if err := s.fencedTx(ctx, func(ctx context.Context, tx bun.Tx) error {
		var txErr error
		failed, status, txErr = s.failScheduledRenditionsTx(ctx, tx, &publication, receipts, failure)
		return txErr
	}); err != nil {
		return err
	}
	if len(failed) == 0 {
		return nil
	}
	for _, failedRenditionID := range failed {
		s.recordPublicationLifecycleEvent(ctx, publication.WorkspaceID, publication.ID, failedRenditionID,
			lifecycle.EventFailed, lifecycle.StatusFailed, "publication authorization preflight failed",
			map[string]any{"error_kind": failure.Kind, "error_code": failure.Code, "retryable": false},
		)
	}
	s.cleanupPublishedTemporaryMedia(ctx, publication.ID, status)
	return nil
}

func (s *Service) failScheduledRenditionsTx(
	ctx context.Context,
	tx bun.Tx,
	publication *models.Publication,
	receipts []models.PublicationAuthorization,
	failure Failure,
) ([]string, string, error) {
	now := time.Now().UTC()
	// Lock the publication row before renditions to keep the canonical
	// publications -> renditions lock order without writing the row when
	// this job owns no scheduled renditions.
	if err := publishrecovery.LockPublicationRow(ctx, tx, publication.ID); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, "", err
	}
	failed := make([]string, 0, len(receipts))
	for _, receipt := range receipts {
		result, err := setDeliveryFailure(tx.NewUpdate().Model((*models.Rendition)(nil)), failure, now).
			Where("id = ? AND publication_id = ? AND status = ?", receipt.RenditionID, publication.ID, models.RenditionStatusScheduled).
			Exec(ctx)
		if err != nil {
			return nil, "", err
		}
		if affected, _ := result.RowsAffected(); affected > 0 {
			failed = append(failed, receipt.RenditionID)
		}
	}
	if len(failed) == 0 {
		return nil, "", nil
	}
	status, err := s.finalizePublicationTx(ctx, tx, publication)
	if err != nil {
		return nil, "", err
	}
	return failed, status, nil
}

func (s *Service) captureRenditionEvent(
	ctx context.Context,
	eventName string,
	publication *models.Publication,
	rendition *models.Rendition,
	properties map[string]any,
	eventUUID string,
	timestamp time.Time,
) {
	if s.telemetry == nil || publication == nil || rendition == nil {
		return
	}
	if properties == nil {
		properties = map[string]any{}
	}
	properties["publication_id"] = publication.ID
	properties["rendition_id"] = rendition.ID
	properties["platform"] = rendition.Platform
	properties["profile"] = rendition.Profile
	properties["output_profile"] = rendition.OutputProfile
	properties["intent"] = publication.Intent
	properties["content_profile"] = publication.ContentProfile
	if err := s.telemetry.Capture(ctx, telemetry.Event{
		Name:        eventName,
		DistinctID:  publication.CreatedByID,
		WorkspaceID: publication.WorkspaceID,
		UUID:        eventUUID,
		Timestamp:   timestamp,
		Properties:  properties,
	}); err != nil {
		log.Printf("[Publisher] failed to enqueue rendition telemetry: %v", err)
	}
}

func (s *Service) scheduleReposts(ctx context.Context, renditionID string) {
	if s.reposts == nil {
		return
	}
	if err := s.reposts.ScheduleForRendition(ctx, renditionID); err != nil {
		log.Printf("[Publisher] failed to schedule repost automation for rendition %s: %v", renditionID, err)
	}
}

func (s *Service) recordPublishedPost(ctx context.Context, workspaceID, operationID string) {
	if s.quota != nil {
		if entitlements.RequiresTransactionalAdmission(s.quota) {
			// A plan can change while the provider is processing the original write.
			exists, err := s.db.NewSelect().Model((*models.MonthlyUsageReservation)(nil)).Where("operation_key = ? AND workspace_id = ? AND state <> ?", operationID, workspaceID, "released").Exists(ctx)
			if err != nil {
				log.Printf("[Publisher] Failed to resolve published usage receipt: %v", err)
				return
			}
			if exists {
				return
			}
		} else {
			policy, err := s.providerUsagePolicy(ctx, s.db, workspaceID, entitlements.LimitPublishedPostsMonthly)
			if err != nil {
				log.Printf("[Publisher] Failed to resolve published usage policy: %v", err)
				return
			}
			if !policy.Unlimited {
				return
			}
		}
	}
	s.recordUsage(ctx, workspaceID, entitlements.LimitPublishedPostsMonthly)
}

func (s *Service) recordUsage(ctx context.Context, workspaceID string, metric entitlements.LimitKey) {
	if s.usage == nil || workspaceID == "" {
		return
	}
	if _, err := s.usage.IncrementMonthly(ctx, workspaceID, metric, 1, time.Now().UTC()); err != nil {
		log.Printf("[Publisher] Failed to record usage metric %s for workspace %s: %v", metric, workspaceID, err)
	}
}

func (s *Service) recordPublicationLifecycleEvent(ctx context.Context, workspaceID, publicationID, renditionID, eventType, status, message string, metadata map[string]any) {
	if s == nil || s.db == nil {
		return
	}
	_, err := lifecycle.NewService(s.db).Record(ctx, lifecycle.EventInput{
		WorkspaceID:   workspaceID,
		PublicationID: publicationID,
		RenditionID:   renditionID,
		Type:          eventType,
		Status:        status,
		Message:       message,
		Metadata:      metadata,
	})
	if err != nil {
		log.Printf("[Publisher] Failed to record lifecycle event %s for publication %s rendition %s: %v", eventType, publicationID, renditionID, err)
	}
}

func mergePublisherSettings(base, overrides map[string]interface{}) map[string]interface{} {
	out := make(map[string]interface{}, len(base))
	maps.Copy(out, base)
	maps.Copy(out, overrides)
	return out
}

func publisherExternalURL(externalID string) string {
	if strings.HasPrefix(externalID, "http://") || strings.HasPrefix(externalID, "https://") {
		return externalID
	}
	return ""
}

func mustPublisherJSON(value interface{}) string {
	if value == nil {
		return "{}"
	}
	data, err := json.Marshal(value)
	if err != nil {
		return "{}"
	}
	return string(data)
}

// settingStringPublisher stays strict on purpose (issue #414): it reads
// media IDs and the content-posting-method mode, where coercing a stored
// number via fmt.Sprint would manufacture a database lookup or mode match
// instead of skipping the setting. Only string and fmt.Stringer values are
// accepted; use settingx.String for general adapter settings that follow
// the tolerant coercion rule.
func settingStringPublisher(settings map[string]interface{}, key string) string {
	switch value := settings[key].(type) {
	case string:
		return strings.TrimSpace(value)
	case fmt.Stringer:
		return strings.TrimSpace(value.String())
	default:
		return ""
	}
}

func firstContentLine(content string) string {
	for _, line := range strings.Split(content, "\n") {
		if trimmed := strings.TrimSpace(line); trimmed != "" {
			return trimmed
		}
	}
	return ""
}
