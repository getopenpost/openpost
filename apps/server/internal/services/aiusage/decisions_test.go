package aiusage

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

type evaluatorFunc func(context.Context, ai.EvaluationRequest) (ai.EvaluationResult, error)

func (f evaluatorFunc) Evaluate(ctx context.Context, req ai.EvaluationRequest) (ai.EvaluationResult, error) {
	return f(ctx, req)
}

func seedDecisionUsageWorkspace(t *testing.T) (*Service, string, string) {
	t.Helper()
	db := testdb.New(t)
	now := time.Now().UTC()
	for _, row := range []any{
		&models.User{ID: "user-1", Email: "founder@example.com", PasswordHash: "hash", CreatedAt: now},
		&models.Organization{ID: "org-1", Name: "Org", CreatedByID: "user-1", CreatedAt: now, UpdatedAt: now},
		&models.Workspace{ID: "ws-1", OrganizationID: "org-1", Name: "Workspace", CreatedAt: now},
	} {
		_, err := db.NewInsert().Model(row).Exec(t.Context())
		require.NoError(t, err)
	}
	return NewService(db), "ws-1", "user-1"
}

func TestDecisionEvaluateRecordsNullableUsageRefusalsInvalidOutputAndCancellation(t *testing.T) {
	svc, wsID, userID := seedDecisionUsageWorkspace(t)
	state := json.RawMessage(`{"comment":"hello"}`)
	req := ai.EvaluationRequest{
		Model: "typesafe/jev-1.13",
		State: state,
		Questions: map[string]ai.Question{
			"q1": ai.NoulQuestion("check", nil),
		},
	}

	// 1. Successful call with known usage and cost.
	inTok := int64(50)
	outTok := int64(0)
	totTok := int64(50)
	cost := 0.000012
	p := 0.85
	res, err := svc.Evaluate(t.Context(), DecisionIdentity{
		WorkspaceID:   wsID,
		UserID:        userID,
		Feature:       "workflows",
		Operation:     "ai_decision",
		AttemptKey:    "run-1:step-1",
		ParentReceipt: "wf-usage-1",
		RubricVersion: "v1",
	}, evaluatorFunc(func(_ context.Context, _ ai.EvaluationRequest) (ai.EvaluationResult, error) {
		return ai.EvaluationResult{
			Answers:        map[string]ai.Answer{"q1": {Kind: ai.QuestionNoul, Probability: &p}},
			RequestedModel: "typesafe/jev-1.13",
			Model:          "typesafe/jev-1.13",
			Provider:       "typesafe",
			RequestID:      "dec_ok",
			Method:         ai.DecisionMethodNative,
			Usage:          ai.DecisionUsage{InputTokens: &inTok, OutputTokens: &outTok, TotalTokens: &totTok, CostUSD: &cost},
		}, nil
	}), req)
	require.NoError(t, err)
	require.Equal(t, "dec_ok", res.RequestID)

	// 2. Duplicate attempt key must be rejected before dispatching again.
	dispatches := 0
	_, err = svc.Evaluate(t.Context(), DecisionIdentity{
		WorkspaceID: wsID,
		UserID:      userID,
		Feature:     "workflows",
		Operation:   "ai_decision",
		AttemptKey:  "run-1:step-1",
	}, evaluatorFunc(func(_ context.Context, _ ai.EvaluationRequest) (ai.EvaluationResult, error) {
		dispatches++
		return ai.EvaluationResult{}, nil
	}), req)
	require.ErrorIs(t, err, ErrDuplicateDecisionAttempt)
	require.Zero(t, dispatches)

	// 3. Invalid output preserves nullable counters and marks invalid_output.
	_, err = svc.Evaluate(t.Context(), DecisionIdentity{
		WorkspaceID: wsID,
		Feature:     "inbox_triage",
		Operation:   "comment_triage",
		AttemptKey:  "item-bad",
	}, evaluatorFunc(func(_ context.Context, _ ai.EvaluationRequest) (ai.EvaluationResult, error) {
		return ai.EvaluationResult{
			Model:     "typesafe/jev-1.13",
			Provider:  "typesafe",
			RequestID: "dec_bad",
			Method:    ai.DecisionMethodNative,
			Usage:     ai.DecisionUsage{InputTokens: &inTok},
		}, ai.ErrInvalidDecisionResponse
	}), req)
	require.ErrorIs(t, err, ai.ErrInvalidDecisionResponse)

	// 4. All-refused answers record refused state.
	_, err = svc.Evaluate(t.Context(), DecisionIdentity{
		WorkspaceID: wsID,
		Feature:     "composer_preflight",
		Operation:   "preflight",
		AttemptKey:  "rev-1",
	}, evaluatorFunc(func(_ context.Context, _ ai.EvaluationRequest) (ai.EvaluationResult, error) {
		return ai.EvaluationResult{
			Answers:   map[string]ai.Answer{"q1": {Kind: ai.QuestionNoul, Refused: true}},
			Model:     "typesafe/jev-1.13",
			Provider:  "typesafe",
			RequestID: "dec_refused",
			Method:    ai.DecisionMethodNative,
		}, nil
	}), req)
	require.NoError(t, err)

	// 5. Caller cancellation still finalizes accounting via detached context.
	cancelCtx, cancel := context.WithCancel(t.Context())
	_, err = svc.Evaluate(cancelCtx, DecisionIdentity{
		WorkspaceID: wsID,
		Feature:     "publication_builder",
		Operation:   "options_review",
		AttemptKey:  "build-cancel",
	}, evaluatorFunc(func(_ context.Context, _ ai.EvaluationRequest) (ai.EvaluationResult, error) {
		cancel()
		return ai.EvaluationResult{Method: ai.DecisionMethodNative}, context.Canceled
	}), req)
	require.ErrorIs(t, err, context.Canceled)

	var calls []DecisionCall
	require.NoError(t, svc.db.NewSelect().Model(&calls).Where("workspace_id = ?", wsID).Scan(t.Context()))
	require.Len(t, calls, 4)

	byKey := make(map[string]DecisionCall, len(calls))
	for _, c := range calls {
		byKey[c.AttemptKey] = c
	}

	okCall := byKey["run-1:step-1"]
	require.Equal(t, "completed", okCall.State)
	require.Equal(t, "wf-usage-1", okCall.ParentReceipt)
	require.Equal(t, "v1", okCall.RubricVersion)
	require.NotNil(t, okCall.UserID)
	require.Equal(t, userID, *okCall.UserID)
	require.NotNil(t, okCall.CostMicrousd)
	require.Equal(t, int64(12), *okCall.CostMicrousd)
	require.NotNil(t, okCall.FinishedAt)

	badCall := byKey["item-bad"]
	require.Equal(t, "invalid_output", badCall.State)
	require.Nil(t, badCall.UserID)
	require.NotNil(t, badCall.InputTokens)
	require.Nil(t, badCall.OutputTokens)
	require.Nil(t, badCall.CostMicrousd)

	require.Equal(t, "refused", byKey["rev-1"].State)
	require.Equal(t, "cancelled", byKey["build-cancel"].State)
	require.NotNil(t, byKey["build-cancel"].FinishedAt)
}

func TestDecisionEvaluateConcurrentAdmissionDispatchesOnce(t *testing.T) {
	svc, wsID, _ := seedDecisionUsageWorkspace(t)
	var dispatched atomic.Int32
	p := 0.7
	req := ai.EvaluationRequest{
		Model:     "typesafe/jev-1.13",
		State:     json.RawMessage(`"hello"`),
		Questions: map[string]ai.Question{"q": ai.NoulQuestion("check", nil)},
	}

	const workers = 6
	errs := make(chan error, workers)
	var wg sync.WaitGroup
	for range workers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := svc.Evaluate(t.Context(), DecisionIdentity{
				WorkspaceID: wsID,
				Feature:     "inbox_triage",
				Operation:   "comment_triage",
				AttemptKey:  "same-item-fp",
			}, evaluatorFunc(func(_ context.Context, _ ai.EvaluationRequest) (ai.EvaluationResult, error) {
				dispatched.Add(1)
				return ai.EvaluationResult{
					Answers: map[string]ai.Answer{"q": {Kind: ai.QuestionNoul, Probability: &p}},
					Model:   "typesafe/jev-1.13",
					Method:  ai.DecisionMethodNative,
				}, nil
			}), req)
			errs <- err
		}()
	}
	wg.Wait()
	close(errs)

	successes := 0
	duplicates := 0
	for err := range errs {
		switch {
		case err == nil:
			successes++
		case errors.Is(err, ErrDuplicateDecisionAttempt):
			duplicates++
		default:
			t.Fatalf("unexpected error: %v", err)
		}
	}
	require.Equal(t, 1, successes)
	require.Equal(t, workers-1, duplicates)
	require.Equal(t, int32(1), dispatched.Load())
}
