package aiusage

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/ai"
	"github.com/uptrace/bun"
)

// EditorCall stores provider accounting independently of response parsing and
// browser lifetime. Nil counters mean that the provider usage is unknown.
type EditorCall struct {
	bun.BaseModel     `bun:"table:editor_ai_calls"`
	ID                string     `bun:"id,pk" json:"id"`
	OrganizationID    string     `json:"organization_id"`
	WorkspaceID       string     `json:"workspace_id"`
	UserID            string     `json:"user_id"`
	ProjectID         string     `json:"project_id"`
	RunID             string     `json:"run_id"`
	Step              int        `json:"step"`
	RequestedModel    string     `json:"requested_model"`
	Model             string     `json:"model"`
	ProviderRequestID string     `json:"provider_request_id"`
	State             string     `json:"state"`
	Provider          string     `bun:",notnull,default:'openrouter'" json:"provider"`
	Operation         string     `bun:",notnull,default:'assistant'" json:"operation"`
	InputTokens       *int64     `json:"input_tokens"`
	OutputTokens      *int64     `json:"output_tokens"`
	TotalTokens       *int64     `json:"total_tokens"`
	CostMicrousd      *int64     `json:"cost_microusd"`
	CreatedAt         time.Time  `json:"created_at"`
	FinishedAt        *time.Time `json:"finished_at"`
}

type EditorIdentity struct {
	WorkspaceID, UserID, ProjectID, RunID string
	Step                                  int
	// Operation names the feature that made the call. Empty keeps the editor assistant.
	Operation string
}
type Service struct{ db *bun.DB }

func NewService(db *bun.DB) *Service { return &Service{db: db} }

func (s *Service) Generate(ctx context.Context, identity EditorIdentity, generator ai.Generator, request ai.GenerateRequest) (ai.GenerateResult, error) {
	// An explicit receipt (for example a rewrite) takes precedence over the feature default.
	if tracked, ok := generator.(trackedGenerator); ok {
		generator = tracked.generator
	}
	var result ai.GenerateResult
	err := s.record(ctx, identity, request.Model, providerName(generator), func() (providerCall, error) {
		var err error
		result, err = generator.Generate(identity.payer(ctx), request)
		return providerCall{model: result.Model, requestID: result.RequestID, usage: result.Usage}, err
	})
	return result, err
}

// Chat records one streamed model turn the same way Generate records a
// structured one, before the caller reads any of its tool calls.
func (s *Service) Chat(ctx context.Context, identity EditorIdentity, chatter ai.Chatter, request ai.ChatRequest, onText func(string)) (ai.ChatResult, error) {
	var result ai.ChatResult
	err := s.record(ctx, identity, request.Model, providerName(chatter), func() (providerCall, error) {
		var err error
		result, err = chatter.Chat(identity.payer(ctx), request, onText)
		return providerCall{model: result.Model, requestID: result.RequestID, usage: result.Usage}, err
	})
	return result, err
}

func (i EditorIdentity) payer(ctx context.Context) context.Context {
	feature := "writing"
	if i.Operation == "find_clips" {
		feature = "clips"
	} else if i.Operation == "" || strings.HasSuffix(i.Operation, "assistant") {
		feature = "assistant"
	}
	return withPayer(ctx, i.WorkspaceID, feature, fmt.Sprintf("editor:%s:%d", i.RunID, i.Step))
}

type providerCall struct {
	model, requestID string
	usage            ai.Usage
}

// record stores the attempt before dispatch and its outcome afterwards, even
// when the browser has already gone.
func (s *Service) record(ctx context.Context, identity EditorIdentity, model, provider string, dispatch func() (providerCall, error)) error {
	call := EditorCall{ID: uuid.NewString(), WorkspaceID: identity.WorkspaceID, UserID: identity.UserID, ProjectID: identity.ProjectID, RunID: identity.RunID, Step: identity.Step, Provider: provider, Operation: identity.Operation, RequestedModel: model, State: "dispatched", CreatedAt: time.Now().UTC()}
	if err := s.db.NewSelect().Table("workspaces").Column("organization_id").Where("id = ?", identity.WorkspaceID).Scan(ctx, &call.OrganizationID); err != nil {
		return err
	}
	if _, err := s.db.NewInsert().Model(&call).Exec(ctx); err != nil {
		return err
	}
	result, dispatchErr := dispatch()
	call.Model, call.ProviderRequestID = result.model, result.requestID
	call.State = "completed"
	if dispatchErr != nil {
		call.State = "failed"
	}
	if result.usage.TotalTokens > 0 || result.usage.InputTokens > 0 || result.usage.OutputTokens > 0 {
		input, output, total := max(0, result.usage.InputTokens), max(0, result.usage.OutputTokens), max(0, result.usage.TotalTokens)
		call.InputTokens, call.OutputTokens, call.TotalTokens = &input, &output, &total
	}
	if cost := result.usage.CostUSD; cost != nil && *cost >= 0 && *cost < 1_000_000 && !math.IsNaN(*cost) && !math.IsInf(*cost, 0) {
		micros := int64(math.Round(*cost * 1_000_000))
		call.CostMicrousd = &micros
	}
	finished := time.Now().UTC()
	call.FinishedAt = &finished
	writeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	var exhausted *Exhausted
	if errors.As(dispatchErr, &exhausted) {
		return errors.Join(dispatchErr, DiscardUndispatched(writeCtx, s.db, call.RunID, call.Step))
	}
	if _, err := s.db.NewUpdate().Model(&call).WherePK().Exec(writeCtx); err != nil {
		return err
	}
	return dispatchErr
}

// DiscardUndispatched removes the pending history entry when the allowance
// gate stopped the call before it reached the provider.
func DiscardUndispatched(ctx context.Context, db bun.IDB, runID string, step int) error {
	_, err := db.NewDelete().Model((*EditorCall)(nil)).Where("run_id=? AND step=? AND state='dispatched'", runID, step).Exec(ctx)
	return err
}

func (s *Service) Invalid(ctx context.Context, runID string, step int) error {
	writeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	_, err := s.db.NewUpdate().Model((*EditorCall)(nil)).Set("state = 'invalid_output'").Where("run_id = ? AND step = ?", runID, step).Exec(writeCtx)
	return err
}

func (s *Service) List(ctx context.Context, workspaceID, userID string) ([]EditorCall, error) {
	var calls = []EditorCall{}
	err := s.db.NewSelect().Model(&calls).Where("workspace_id = ? AND user_id = ?", workspaceID, userID).Order("created_at DESC").Limit(100).Scan(ctx)
	return calls, err
}
