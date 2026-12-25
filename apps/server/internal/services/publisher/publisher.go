package publisher

import (
	"context"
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
	"github.com/openpost/backend/internal/services/publicationauth"
	"github.com/openpost/backend/internal/services/tokenmanager"
	"github.com/openpost/backend/internal/services/usage"
	"github.com/openpost/backend/internal/telemetry"
	"github.com/uptrace/bun"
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

// HandlePublishPublicationJob delivers one destination of a post. Every
// destination has its own job, so its uploads, checks, retries and attempts
// never wait for another account.
func (s *Service) HandlePublishPublicationJob(ctx context.Context, jobPayload string) error {
	var payload publishJobPayload
	if err := json.Unmarshal([]byte(jobPayload), &payload); err != nil {
		return err
	}
	switch {
	case payload.Action == publicationauth.ActionReply:
		receipts, err := s.preflightPublicationAuthorization(ctx, payload)
		if err != nil {
			return err
		}
		return s.publishRenditionReply(ctx, payload.RenditionID, payload.Body, payload.ParentID, payload.Settings, &receipts[0], publisherReadinessIntent(receipts[0].ExecutionIntent))
	case payload.RenditionID == "":
		return s.publishSharedJob(ctx, payload)
	default:
		return s.publishDestination(ctx, payload)
	}
}

func (s *Service) publishDestination(ctx context.Context, payload publishJobPayload) error {
	receipts, err := s.preflightPublicationAuthorization(ctx, payload)
	if err != nil {
		// Nothing was sent. If the worker does not try again, it settles the
		// destination together with the job.
		return err
	}
	receipt := &receipts[0]
	log.Printf("[Publisher] Processing publication %s for destination %s", payload.PublicationID, payload.RenditionID)
	publication := new(models.Publication)
	if err := s.db.NewSelect().Model(publication).Where("id = ?", payload.PublicationID).Scan(ctx); err != nil {
		return err
	}
	renditions, err := loadDeliverableRenditions(ctx, s.db, publication.ID, []string{payload.RenditionID})
	if err != nil {
		return err
	}
	var result error
	for index := range renditions {
		result = s.deliverRendition(ctx, publication, &renditions[index], receipt)
	}
	if err := s.finalizePublication(ctx, publication); err != nil {
		if providerwrite.IsAmbiguous(result) {
			// An unconfirmed write ends the job, but its result is not stored
			// yet. Run again: the destination is settled and is not sent twice.
			return err
		}
		return errors.Join(err, result)
	}
	return result
}

// deliverRendition sends one destination and stores its outcome. It returns
// what the job reports: a retry or a check with its own delay, an unconfirmed
// write, or nothing when the destination is settled.
func (s *Service) deliverRendition(
	ctx context.Context,
	publication *models.Publication,
	rendition *models.Rendition,
	receipt *models.PublicationAuthorization,
) error {
	wasRetry := rendition.Status == models.RenditionStatusFailed
	if wasRetry {
		s.recordPublicationLifecycleEvent(ctx, publication.WorkspaceID, publication.ID, rendition.ID, lifecycle.EventRetried, lifecycle.StatusStarted, "retrying failed rendition", map[string]any{
			"platform": rendition.Platform,
		})
	}
	err := s.markPublishing(ctx, publication.ID, rendition.ID)
	if err == nil {
		err = s.publishRendition(ctx, publication, rendition, receipt, publisherReadinessIntent(receipt.ExecutionIntent))
	}
	if err == nil {
		return nil
	}
	return s.recordRenditionFailure(ctx, publication, rendition, wasRetry, err)
}

// loadDeliverableRenditions returns the destinations that may still be sent
// or checked, in authored order.
func loadDeliverableRenditions(ctx context.Context, db bun.IDB, publicationID string, renditionIDs []string) ([]models.Rendition, error) {
	if len(renditionIDs) == 0 {
		return nil, nil
	}
	var renditions []models.Rendition
	err := db.NewSelect().Model(&renditions).
		Where("publication_id = ?", publicationID).
		Where("id IN (?)", bun.List(renditionIDs)).
		Where("status IN (?)", bun.List([]string{
			models.RenditionStatusDraft,
			models.RenditionStatusReady,
			models.RenditionStatusScheduled,
			models.RenditionStatusPublishing,
			models.RenditionStatusFailed,
		})).
		Where("(status != ? OR error_retryable = ?)", models.RenditionStatusFailed, true).
		Order("position ASC", "id ASC").
		Scan(ctx)
	return renditions, err
}

// recordRenditionFailure stores why a destination did not publish and returns
// what its job reports. A provider that still works on the post, or a failure
// worth another attempt, becomes a RetryableError with this destination's own
// delay. A rejected destination is settled, so its job completes.
func (s *Service) recordRenditionFailure(ctx context.Context, publication *models.Publication, rendition *models.Rendition, wasRetry bool, err error) error {
	failure := s.withPictureShape(ctx, rendition, deliveryfailure.Classify(err).Named(rendition.Platform))
	_, pending := providerwrite.IsPending(err)
	var result error
	switch {
	case pending || failure.Retryable:
		result = &RetryableError{Failure: failure, Provider: rendition.Platform, RenditionID: rendition.ID}
	case providerwrite.IsAmbiguous(err):
		result = err
	}
	if recovered := (*diagnostics.PanicError)(nil); errors.As(err, &recovered) {
		result = errors.Join(result, err)
	}
	if stateErr := s.persistRenditionOutcome(ctx, rendition.ID, failure); stateErr != nil {
		result = errors.Join(result, stateErr)
		if errors.Is(stateErr, providerwrite.ErrWriteInProgress) {
			// Only the current lease holder can report a delivery failure.
			return result
		}
		log.Printf("[Publisher] Failed to persist rendition %s outcome: %v", rendition.ID, stateErr)
	}
	if pending {
		return result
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
	return result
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
