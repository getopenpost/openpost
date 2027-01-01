package imagegeneration

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

// DirectImages returns generated pixels as part of the initial paid call.
type DirectImages interface {
	GenerateImage(context.Context, ai.ImageRequest) (ai.ImageResponse, error)
}

type Service struct {
	direct   DirectImages
	accounts AccountImages
	db       *bun.DB
	provider ai.ImageProvider
	storage  mediastore.BlobStorage
	importer MediaImporter
	notifier AIWorkNotifier
}

// AIWorkNotifier tells the requester about an image that outlasted their wait,
// in the transaction that ends it.
type AIWorkNotifier interface {
	RecordAIWork(context.Context, bun.IDB, notifications.AIWorkFacts)
}

func New(db *bun.DB, provider ai.ImageProvider, storage mediastore.BlobStorage, importer MediaImporter) *Service {
	return &Service{db: db, provider: provider, storage: storage, importer: importer}
}

// SetOpenAI routes new requests directly to OpenAI. Existing requests keep
// their original provider, including fal results still awaiting reconciliation.
func (s *Service) SetOpenAI(direct DirectImages) { s.direct = direct }

// SetAccounts adds the models a generation key opens. They need no built-in
// provider.
func (s *Service) SetAccounts(accounts AccountImages) { s.accounts = accounts }

// SetNotifier connects the notice a requester gets when a slow image ends.
func (s *Service) SetNotifier(notifier AIWorkNotifier) { s.notifier = notifier }

func (s *Service) notifyEnded(ctx context.Context, tx bun.IDB, stored *record) {
	if s.notifier == nil {
		return
	}
	s.notifier.RecordAIWork(ctx, tx, notifications.AIWorkFacts{
		RecipientUserID: stored.UserID, WorkspaceID: stored.WorkspaceID, Kind: notifications.AIWorkImage,
		WorkID: stored.ID, DesignID: stored.ProjectID, Failed: stored.State != "completed",
		StartedAt: stored.CreatedAt, EndedAt: stored.UpdatedAt,
	})
}

func (s *Service) Available() bool {
	return s != nil && (s.provider != nil || s.direct != nil) && s.storage != nil && s.importer != nil
}

func (s *Service) offers(request ImageGenerationRequest) bool {
	if request.Provider == "" {
		return s.Available()
	}
	return s != nil && s.accounts != nil && s.storage != nil && s.importer != nil
}

func authorize(ctx context.Context, db bun.IDB, actor workspaceaccess.ActorFacts, workspaceID string, level workspaceaccess.Level) (workspaceaccess.StoredAuthority, error) {
	decision, err := workspaceaccess.NewAuthorizer(db).Authorize(ctx, workspaceID, actor, level)
	if err != nil {
		return workspaceaccess.StoredAuthority{}, err
	}
	if !decision.Allowed {
		return workspaceaccess.StoredAuthority{}, ErrAccess
	}
	return workspaceaccess.StoredAuthority{UserID: actor.UserID, WorkspaceID: workspaceID, OrganizationID: decision.OrganizationID, IdentityProviderID: decision.ProviderID, AssuredAt: time.Now().UTC()}, nil
}

func (s *Service) Create(ctx context.Context, actor workspaceaccess.ActorFacts, key string, request ImageGenerationRequest) (ImageGenerationRun, error) {
	if !s.offers(request) {
		return ImageGenerationRun{}, ErrUnavailable
	}
	request.Prompt = strings.TrimSpace(request.Prompt)
	if err := validate(request); err != nil || len(key) < 8 || len(key) > 160 {
		return ImageGenerationRun{}, ErrInvalid
	}
	encoded, err := json.Marshal(request)
	if err != nil {
		return ImageGenerationRun{}, err
	}
	endpoint, err := s.endpoint(ctx, request)
	if err != nil {
		return ImageGenerationRun{}, err
	}
	hash := sha256.Sum256(encoded)
	fingerprint := hex.EncodeToString(hash[:])
	var stored record
	err = s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		authority, err := authorize(ctx, tx, actor, request.WorkspaceID, workspaceaccess.LevelEdit)
		if err != nil {
			return err
		}
		// Serialize duplicate browser submissions of one idempotency key.
		if _, err = tx.ExecContext(ctx, "SELECT pg_advisory_xact_lock(hashtextextended('openpost:image-generation:' || ? || ':' || ? || ':' || ?, 0))", actor.UserID, request.WorkspaceID, key); err != nil {
			return err
		}
		err = tx.NewSelect().Model(&stored).Where("user_id = ? AND workspace_id = ? AND idempotency_key = ?", actor.UserID, request.WorkspaceID, key).Scan(ctx)
		if err == nil {
			if stored.Fingerprint != fingerprint {
				return ErrConflict
			}
			return nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if err = s.checkSource(ctx, tx, request); err != nil {
			return err
		}
		proof, err := json.Marshal(authority)
		if err != nil {
			return err
		}
		now := time.Now().UTC()
		stored = record{ID: uuid.NewString(), WorkspaceID: request.WorkspaceID, UserID: actor.UserID, ProjectID: request.ProjectID, IdempotencyKey: key, Fingerprint: fingerprint, RequestJSON: string(encoded), AuthorityJSON: string(proof), SourceMediaID: request.SourceMediaID, Endpoint: endpoint, State: "queued", BillingState: "pending", CreatedAt: now, UpdatedAt: now}
		if _, err = tx.NewInsert().Model(&stored).Exec(ctx); err != nil {
			return err
		}
		payload, _ := json.Marshal(map[string]string{"run_id": stored.ID})
		_, _, err = jobregistry.Enqueue(ctx, tx, jobregistry.Spec{Type: jobregistry.TypeImageGeneration, Payload: string(payload), RunAt: now})
		return err
	})
	return project(stored), err
}

// endpoint pins the provider a request goes to, whatever is configured later.
func (s *Service) endpoint(ctx context.Context, request ImageGenerationRequest) (string, error) {
	edit := request.Operation != "generate"
	switch {
	case request.Provider != "":
		account, err := s.accounts.ImageAccount(ctx, request.WorkspaceID, request.Provider)
		if errors.Is(err, ai.ErrMediaKey) {
			return "", ErrInvalid
		}
		return accountEndpoint(account, request.Mode), err
	case s.direct != nil:
		return ai.OpenAIImageEndpoint(edit), nil
	default:
		return ai.ImageEndpoint(request.Model, edit), nil
	}
}

func (s *Service) checkSource(ctx context.Context, db bun.IDB, request ImageGenerationRequest) error {
	if request.SourceMediaID == "" {
		return nil
	}
	var source models.MediaAttachment
	err := db.NewSelect().Model(&source).Where("id = ? AND workspace_id = ?", request.SourceMediaID, request.WorkspaceID).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrAccess
	}
	if err != nil {
		return err
	}
	if !source.TrashedAt.IsZero() || source.ProcessingStatus != "ready" || source.AssetKind != "library" {
		return ErrAccess
	}
	maxBytes, maxPixels := imageLimits(request)
	if source.Size > int64(maxBytes) || source.Width <= 0 || source.Height <= 0 || int64(source.Width)*int64(source.Height) > maxPixels {
		return ErrInvalid
	}
	switch source.MimeType {
	case "image/png", "image/jpeg", "image/webp":
	default:
		return ErrInvalid
	}
	return nil
}

func (s *Service) Get(ctx context.Context, actor workspaceaccess.ActorFacts, id string) (ImageGenerationRun, error) {
	var stored record
	err := s.db.NewSelect().Model(&stored).Where("id = ? AND user_id = ?", id, actor.UserID).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return ImageGenerationRun{}, ErrNotFound
	}
	if err != nil {
		return ImageGenerationRun{}, err
	}
	if _, err = authorize(ctx, s.db, actor, stored.WorkspaceID, workspaceaccess.LevelRead); err != nil {
		return ImageGenerationRun{}, err
	}
	return project(stored), nil
}

func (s *Service) List(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID, projectID string) ([]ImageGenerationRun, error) {
	if _, err := authorize(ctx, s.db, actor, workspaceID, workspaceaccess.LevelRead); err != nil {
		return nil, err
	}
	var records []record
	if err := s.db.NewSelect().Model(&records).Where("workspace_id = ? AND user_id = ? AND project_id = ?", workspaceID, actor.UserID, projectID).Order("created_at DESC").Limit(30).Scan(ctx); err != nil {
		return nil, err
	}
	runs := make([]ImageGenerationRun, 0, len(records))
	for _, item := range records {
		runs = append(runs, project(item))
	}
	return runs, nil
}

func project(stored record) ImageGenerationRun {
	var request ImageGenerationRequest
	_ = json.Unmarshal([]byte(stored.RequestJSON), &request)
	return ImageGenerationRun{SourceMediaID: stored.SourceMediaID, ID: stored.ID, WorkspaceID: stored.WorkspaceID, ProjectID: stored.ProjectID, PageID: request.PageID, Operation: request.Operation, Prompt: request.Prompt, Model: request.Model, Provider: request.Provider, State: stored.State, ErrorMessage: stored.ErrorMessage, ResultMediaID: stored.ResultMediaID, TargetLayerID: request.TargetLayerID, TargetFingerprint: request.TargetFingerprint, CostMicrousd: stored.CostMicrousd, BillingState: stored.BillingState, CreatedAt: stored.CreatedAt}
}
