package lifecycle

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/externalwebhooks"
	"github.com/uptrace/bun"
)

const (
	EventUploadStarted          = "upload_started"
	EventUploadResumed          = "upload_resumed"
	EventProviderProcessing     = "provider_processing"
	EventPublished              = "published"
	EventFailed                 = "failed"
	EventRetried                = "retried"
	EventAuthorizationConfirmed = "authorization_confirmed"
	EventDraftCreated           = "draft_created"
	EventDraftUpdated           = "draft_updated"
	EventScheduleChanged        = "schedule_changed"
	EventScheduled              = "scheduled"
	EventPublishQueued          = "publish_queued"
	EventCancelled              = "cancelled"
	EventCommentActionSucceeded = "comment_action_succeeded"
	EventVideoCoverFailed       = "video_cover_failed"
	EventModerationActionFailed = "moderation_action_failed"

	// MediaDeliveryProviderFetch marks an upload_started event whose media
	// the provider downloads from a public URL; OpenPost uploads nothing.
	MediaDeliveryProviderFetch = "provider_fetch"

	StatusInfo      = "info"
	StatusStarted   = "started"
	StatusSucceeded = "succeeded"
	StatusFailed    = "failed"
)

type Service struct {
	db bun.IDB
}

type EventInput struct {
	WorkspaceID    string
	PublicationID  string
	RenditionID    string
	Type           string
	Status         string
	Message        string
	Metadata       map[string]any
	IdempotencyKey string
	CreatedAt      time.Time
}

func NewService(db bun.IDB) *Service {
	return &Service{db: db}
}

func (s *Service) Record(ctx context.Context, input EventInput) (*models.PublicationLifecycleEvent, error) {
	if s == nil || s.db == nil {
		return nil, nil
	}
	if db, ok := s.db.(*bun.DB); ok {
		var event *models.PublicationLifecycleEvent
		err := db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
			var err error
			event, err = NewService(tx).record(ctx, input)
			return err
		})
		return event, err
	}
	return s.record(ctx, input)
}

func (s *Service) record(ctx context.Context, input EventInput) (*models.PublicationLifecycleEvent, error) {
	normalized, ok := normalizeEventInput(input)
	if !ok {
		return nil, nil
	}
	if normalized.IdempotencyKey != "" {
		existing, err := s.eventByIdempotencyKey(ctx, normalized.IdempotencyKey)
		if err == nil {
			return existing, nil
		}
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
	}
	metadataJSON, err := json.Marshal(normalized.Metadata)
	if err != nil {
		return nil, err
	}

	event := &models.PublicationLifecycleEvent{
		ID:             uuid.NewString(),
		WorkspaceID:    normalized.WorkspaceID,
		PublicationID:  normalized.PublicationID,
		RenditionID:    normalized.RenditionID,
		Type:           normalized.Type,
		Status:         normalized.Status,
		Message:        normalized.Message,
		MetadataJSON:   string(metadataJSON),
		IdempotencyKey: normalized.IdempotencyKey,
		CreatedAt:      normalized.CreatedAt,
	}
	if _, err := s.db.NewInsert().Model(event).Exec(ctx); err != nil {
		if event.IdempotencyKey != "" && isDuplicateLifecycleEvent(err) {
			existing, loadErr := s.eventByIdempotencyKey(ctx, event.IdempotencyKey)
			if loadErr == nil {
				return existing, nil
			}
		}
		return nil, err
	}
	if err := externalwebhooks.EnqueueEvent(ctx, s.db, *event); err != nil {
		return nil, err
	}
	return event, nil
}

func normalizeEventInput(input EventInput) (EventInput, bool) {
	input.WorkspaceID = strings.TrimSpace(input.WorkspaceID)
	input.PublicationID = strings.TrimSpace(input.PublicationID)
	input.RenditionID = strings.TrimSpace(input.RenditionID)
	input.Type = strings.TrimSpace(input.Type)
	input.Status = strings.TrimSpace(input.Status)
	input.IdempotencyKey = strings.TrimSpace(input.IdempotencyKey)
	if input.WorkspaceID == "" || input.PublicationID == "" || input.Type == "" {
		return EventInput{}, false
	}
	if input.Status == "" {
		input.Status = StatusInfo
	}
	if input.Metadata == nil {
		input.Metadata = map[string]any{}
	}
	if input.CreatedAt.IsZero() {
		input.CreatedAt = time.Now().UTC()
	} else {
		input.CreatedAt = input.CreatedAt.UTC()
	}
	return input, true
}

func (s *Service) ListForPublication(ctx context.Context, workspaceID, publicationID string, limit int) ([]models.PublicationLifecycleEvent, error) {
	if limit <= 0 || limit > 200 {
		limit = 100
	}
	var events []models.PublicationLifecycleEvent
	err := s.db.NewSelect().
		Model(&events).
		Where("workspace_id = ?", workspaceID).
		Where("publication_id = ?", publicationID).
		Order("created_at DESC").
		Limit(int64(limit)).
		Scan(ctx)
	return events, err
}

func (s *Service) eventByIdempotencyKey(ctx context.Context, key string) (*models.PublicationLifecycleEvent, error) {
	var event models.PublicationLifecycleEvent
	if err := s.db.NewSelect().Model(&event).Where("idempotency_key = ?", key).Scan(ctx); err != nil {
		return nil, err
	}
	return &event, nil
}

func isDuplicateLifecycleEvent(err error) bool {
	return database.IsUniqueViolation(err)
}
