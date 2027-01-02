package aiusage

import (
	"context"
	"errors"
	"math"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/ai"
	"github.com/uptrace/bun"
)

// ErrDuplicateDecisionAttempt reports that a decision attempt with the same
// (workspace_id, feature, attempt_key) was already reserved or dispatched.
var ErrDuplicateDecisionAttempt = errors.New("decision attempt was already dispatched")

// DecisionCall records one AI decision evaluation independently of response
// parsing and caller lifetime. Nil counters indicate unknown provider metrics.
type DecisionCall struct {
	bun.BaseModel     `bun:"table:decision_ai_calls"`
	ID                string     `bun:"id,pk" json:"id"`
	OrganizationID    string     `json:"organization_id"`
	WorkspaceID       string     `json:"workspace_id"`
	UserID            *string    `json:"user_id,omitempty"`
	Feature           string     `json:"feature"`
	Operation         string     `json:"operation"`
	AttemptKey        string     `json:"attempt_key"`
	ParentReceipt     string     `json:"parent_receipt"`
	RequestedModel    string     `json:"requested_model"`
	Model             string     `json:"model"`
	Provider          string     `json:"provider"`
	Method            string     `json:"method"`
	RubricVersion     string     `json:"rubric_version"`
	QuestionCount     int        `json:"question_count"`
	ProviderRequestID string     `json:"provider_request_id"`
	State             string     `json:"state"`
	InputTokens       *int64     `json:"input_tokens"`
	OutputTokens      *int64     `json:"output_tokens"`
	TotalTokens       *int64     `json:"total_tokens"`
	CostMicrousd      *int64     `json:"cost_microusd"`
	LatencyMs         *int       `json:"latency_ms"`
	CreatedAt         time.Time  `json:"created_at"`
	FinishedAt        *time.Time `json:"finished_at"`
}

// DecisionIdentity identifies the Workspace, feature, operation, and stable
// attempt key for one decision dispatch.
type DecisionIdentity struct {
	WorkspaceID   string
	UserID        string
	Feature       string
	Operation     string
	AttemptKey    string
	ParentReceipt string
	RubricVersion string
}

// Evaluate reserves a durable decision-attempt record before calling evaluator,
// prevents duplicate dispatches for the same attempt key, and finalizes the
// accounting row even when the caller cancels or the provider returns invalid output.
func (s *Service) Evaluate(
	ctx context.Context,
	identity DecisionIdentity,
	evaluator ai.Evaluator,
	request ai.EvaluationRequest,
) (ai.EvaluationResult, error) {
	if evaluator == nil || strings.TrimSpace(request.Model) == "" {
		return ai.EvaluationResult{}, ai.ErrDecisionUnavailable
	}
	workspaceID := strings.TrimSpace(identity.WorkspaceID)
	feature := strings.TrimSpace(identity.Feature)
	operation := strings.TrimSpace(identity.Operation)
	attemptKey := strings.TrimSpace(identity.AttemptKey)
	if workspaceID == "" || feature == "" || operation == "" || attemptKey == "" || len(request.Questions) == 0 {
		return ai.EvaluationResult{}, ai.ErrInvalidDecisionRequest
	}

	var organizationID string
	if err := s.db.NewSelect().Table("workspaces").Column("organization_id").Where("id = ?", workspaceID).Scan(ctx, &organizationID); err != nil {
		return ai.EvaluationResult{}, err
	}

	var userID *string
	if trimmed := strings.TrimSpace(identity.UserID); trimmed != "" {
		userID = &trimmed
	}
	startedAt := time.Now().UTC()
	call := DecisionCall{
		ID:             uuid.NewString(),
		OrganizationID: organizationID,
		WorkspaceID:    workspaceID,
		UserID:         userID,
		Feature:        feature,
		Operation:      operation,
		AttemptKey:     attemptKey,
		ParentReceipt:  strings.TrimSpace(identity.ParentReceipt),
		RequestedModel: strings.TrimSpace(request.Model),
		RubricVersion:  strings.TrimSpace(identity.RubricVersion),
		QuestionCount:  len(request.Questions),
		State:          "dispatched",
		CreatedAt:      startedAt,
	}

	res, err := s.db.NewInsert().Model(&call).On("CONFLICT (workspace_id, feature, attempt_key) DO NOTHING").Exec(ctx)
	if err != nil {
		return ai.EvaluationResult{}, err
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return ai.EvaluationResult{}, err
	}
	if affected == 0 {
		return ai.EvaluationResult{}, ErrDuplicateDecisionAttempt
	}

	result, evalErr := evaluator.Evaluate(call.payer(ctx), request)
	writeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	var exhausted *Exhausted
	if errors.As(evalErr, &exhausted) {
		// This attempt never went out. A paused workflow may reuse its key.
		_, err := s.db.NewDelete().Model(&call).WherePK().Exec(writeCtx)
		return result, errors.Join(evalErr, err)
	}
	populateDecisionOutcome(ctx, &call, startedAt, result, evalErr)
	if _, err := s.db.NewUpdate().Model(&call).WherePK().Exec(writeCtx); err != nil {
		return result, err
	}
	return result, evalErr
}

func (call DecisionCall) payer(ctx context.Context) context.Context {
	category := "writing"
	if call.Feature == "inbox_comment_triage" {
		category = "inbox"
	}
	if call.UserID == nil {
		ctx = Background(ctx)
	}
	return withPayer(ctx, call.WorkspaceID, category, "decision:"+call.Feature+":"+call.AttemptKey)
}

func populateDecisionOutcome(ctx context.Context, call *DecisionCall, startedAt time.Time, result ai.EvaluationResult, evalErr error) {
	finishedAt := time.Now().UTC()
	latencyMs := max(0, int(finishedAt.Sub(startedAt).Milliseconds()))

	call.Model = strings.TrimSpace(result.Model)
	call.Provider = strings.TrimSpace(result.Provider)
	call.Method = string(result.Method)
	call.ProviderRequestID = strings.TrimSpace(result.RequestID)
	call.LatencyMs = &latencyMs
	call.FinishedAt = &finishedAt
	call.InputTokens = nonNegativeInt64Ptr(result.Usage.InputTokens)
	call.OutputTokens = nonNegativeInt64Ptr(result.Usage.OutputTokens)
	call.TotalTokens = nonNegativeInt64Ptr(result.Usage.TotalTokens)
	if cost := result.Usage.CostUSD; cost != nil && *cost >= 0 && *cost < 1_000_000 && !math.IsNaN(*cost) && !math.IsInf(*cost, 0) {
		micros := int64(math.Round(*cost * 1_000_000))
		call.CostMicrousd = &micros
	}
	call.State = decisionOutcomeState(ctx, result, evalErr)
}

func decisionOutcomeState(ctx context.Context, result ai.EvaluationResult, evalErr error) string {
	switch {
	case errors.Is(evalErr, context.Canceled) || errors.Is(ctx.Err(), context.Canceled):
		return "cancelled"
	case errors.Is(evalErr, ai.ErrInvalidDecisionResponse):
		return "invalid_output"
	case evalErr != nil:
		return "failed"
	case len(result.Answers) > 0 && allAnswersRefused(result.Answers):
		return "refused"
	default:
		return "completed"
	}
}

func allAnswersRefused(answers map[string]ai.Answer) bool {
	for _, answer := range answers {
		if !answer.Refused {
			return false
		}
	}
	return true
}

func nonNegativeInt64Ptr(v *int64) *int64 {
	if v == nil || *v < 0 {
		return nil
	}
	out := *v
	return &out
}
