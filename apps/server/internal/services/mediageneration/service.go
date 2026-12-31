package mediageneration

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
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

const (
	// maxInputFiles and maxOptionsBytes bound what one stored request holds.
	// What a model accepts is for the provider to say.
	maxInputFiles   = 64
	maxOptionsBytes = 64 << 10
	recentRuns      = 30
)

// AIWorkNotifier tells the requester about a generation that outlasted their
// wait, in the transaction that ends it.
type AIWorkNotifier interface {
	RecordAIWork(context.Context, bun.IDB, notifications.AIWorkFacts)
}

type Service struct {
	db        *bun.DB
	sources   []*source
	encryptor *crypto.TokenEncryptor
	storage   mediastore.BlobStorage
	importer  MediaImporter
	notifier  AIWorkNotifier
}

// New lists the providers in order of preference: the first is offered first.
func New(db *bun.DB, providers []Provider, encryptor *crypto.TokenEncryptor, storage mediastore.BlobStorage, importer MediaImporter) *Service {
	return &Service{db: db, sources: newSources(providers), encryptor: encryptor, storage: storage, importer: importer}
}

func (s *Service) SetNotifier(notifier AIWorkNotifier) { s.notifier = notifier }

func validate(request *MediaGenerationRequest) error {
	request.Prompt = strings.TrimSpace(request.Prompt)
	if request.WorkspaceID == "" || request.Model == "" || request.Mode == "" {
		return ErrInvalid
	}
	files := 0
	for name, ids := range request.Inputs {
		if len(ids) == 0 {
			delete(request.Inputs, name)
			continue
		}
		files += len(ids)
	}
	options, err := json.Marshal(request.Options)
	if err != nil || files > maxInputFiles || len(options) > maxOptionsBytes {
		return ErrInvalid
	}
	return nil
}

// Estimate asks the provider what a request would cost. Nothing is generated.
func (s *Service) Estimate(ctx context.Context, actor workspaceaccess.ActorFacts, request MediaGenerationRequest) (int64, error) {
	if err := validate(&request); err != nil {
		return 0, err
	}
	if _, err := authorize(ctx, s.db, actor, request.WorkspaceID, workspaceaccess.LevelEdit); err != nil {
		return 0, err
	}
	at, err := s.access(ctx, request.WorkspaceID)
	if err != nil {
		return 0, err
	}
	prepared, err := s.providerRequest(ctx, at, request)
	if err != nil {
		return 0, err
	}
	return at.EstimateMedia(ctx, at.key, prepared)
}

// Create stores a request and its job. Repeating the same key returns the run
// it started the first time.
func (s *Service) Create(ctx context.Context, actor workspaceaccess.ActorFacts, key string, request MediaGenerationRequest) (MediaGenerationRun, error) {
	if err := validate(&request); err != nil || len(key) < 8 || len(key) > 200 {
		return MediaGenerationRun{}, ErrInvalid
	}
	encoded, err := json.Marshal(request)
	if err != nil {
		return MediaGenerationRun{}, err
	}
	hash := sha256.Sum256(encoded)
	fingerprint := hex.EncodeToString(hash[:])
	model := s.label(ctx, request)
	var stored record
	err = s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		authority, err := authorize(ctx, tx, actor, request.WorkspaceID, workspaceaccess.LevelEdit)
		if err != nil {
			return err
		}
		// Serialize repeated submissions of one idempotency key.
		if _, err = tx.ExecContext(ctx, "SELECT pg_advisory_xact_lock(hashtextextended('openpost:media-generation:' || ? || ':' || ? || ':' || ?, 0))", actor.UserID, request.WorkspaceID, key); err != nil {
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
		chosen, err := s.admit(ctx, tx, request)
		if err != nil {
			return err
		}
		proof, err := json.Marshal(authority)
		if err != nil {
			return err
		}
		now := time.Now().UTC()
		stored = record{
			ID: uuid.NewString(), WorkspaceID: request.WorkspaceID, UserID: actor.UserID, Provider: chosen.ID, ServerKey: chosen.own == nil,
			IdempotencyKey: key, Fingerprint: fingerprint, RequestJSON: string(encoded), AuthorityJSON: string(proof),
			ModelName: model.Name, MediaType: model.Type, State: StateQueued, CreatedAt: now, UpdatedAt: now,
		}
		if _, err = tx.NewInsert().Model(&stored).Exec(ctx); err != nil {
			return err
		}
		payload, _ := json.Marshal(map[string]string{"run_id": stored.ID})
		_, _, err = jobregistry.Enqueue(ctx, tx, jobregistry.Spec{Type: jobregistry.TypeMediaGeneration, Payload: string(payload), RunAt: now})
		return err
	})
	if err != nil {
		return MediaGenerationRun{}, err
	}
	runs, err := s.project(ctx, []record{stored})
	if err != nil {
		return MediaGenerationRun{}, err
	}
	return runs[0], nil
}

// label finds the model name and type. They only describe the run, so an
// unreadable list stops nothing.
func (s *Service) label(ctx context.Context, request MediaGenerationRequest) ai.GenerationModel {
	chosen, err := s.choose(ctx, s.db, request.WorkspaceID)
	if err != nil {
		return ai.GenerationModel{}
	}
	model, _ := chosen.catalog.find(ctx, request.Model)
	return model
}

// admit refuses a request that could not start.
func (s *Service) admit(ctx context.Context, tx bun.IDB, request MediaGenerationRequest) (choice, error) {
	chosen, err := s.choose(ctx, tx, request.WorkspaceID)
	if err != nil {
		return choice{}, err
	}
	return chosen, checkInputs(ctx, tx, request)
}

func (s *Service) Get(ctx context.Context, actor workspaceaccess.ActorFacts, id string) (MediaGenerationRun, error) {
	var stored record
	err := s.db.NewSelect().Model(&stored).Where("id = ? AND user_id = ?", id, actor.UserID).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return MediaGenerationRun{}, ErrNotFound
	}
	if err != nil {
		return MediaGenerationRun{}, err
	}
	if _, err = authorize(ctx, s.db, actor, stored.WorkspaceID, workspaceaccess.LevelRead); err != nil {
		return MediaGenerationRun{}, err
	}
	runs, err := s.project(ctx, []record{stored})
	if err != nil {
		return MediaGenerationRun{}, err
	}
	return runs[0], nil
}

// List returns the latest generations the person started in the Workspace.
func (s *Service) List(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID string) ([]MediaGenerationRun, error) {
	if _, err := authorize(ctx, s.db, actor, workspaceID, workspaceaccess.LevelRead); err != nil {
		return nil, err
	}
	var records []record
	if err := s.db.NewSelect().Model(&records).Where("workspace_id = ? AND user_id = ?", workspaceID, actor.UserID).Order("created_at DESC").Limit(recentRuns).Scan(ctx); err != nil {
		return nil, err
	}
	return s.project(ctx, records)
}

func (s *Service) project(ctx context.Context, records []record) ([]MediaGenerationRun, error) {
	runs := make([]MediaGenerationRun, 0, len(records))
	if len(records) == 0 {
		return runs, nil
	}
	ids := make([]string, 0, len(records))
	for _, stored := range records {
		ids = append(ids, stored.ID)
	}
	var results []result
	if err := s.db.NewSelect().Model(&results).Where("run_id IN (?)", bun.List(ids)).Order("run_id", "position").Scan(ctx); err != nil {
		return nil, err
	}
	media := map[string][]string{}
	for _, item := range results {
		media[item.RunID] = append(media[item.RunID], item.MediaID)
	}
	for _, stored := range records {
		var request MediaGenerationRequest
		_ = json.Unmarshal([]byte(stored.RequestJSON), &request)
		run := MediaGenerationRun{
			ID: stored.ID, WorkspaceID: stored.WorkspaceID, Model: request.Model, ModelName: stored.ModelName, Mode: request.Mode,
			Type: stored.MediaType, Prompt: request.Prompt, Inputs: request.Inputs, Options: request.Options,
			State: stored.State, ErrorMessage: stored.ErrorMessage, ResultMediaIDs: media[stored.ID], CostMicrousd: stored.CostMicrousd,
			CreatedAt: stored.CreatedAt, UpdatedAt: stored.UpdatedAt,
		}
		if run.ModelName == "" {
			run.ModelName = request.Model
		}
		if run.Inputs == nil {
			run.Inputs = map[string][]string{}
		}
		if run.Options == nil {
			run.Options = map[string]any{}
		}
		if run.ResultMediaIDs == nil {
			run.ResultMediaIDs = []string{}
		}
		runs = append(runs, run)
	}
	return runs, nil
}
