package contentreview

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/aiusage"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

type evaluatorFunc func(context.Context, ai.EvaluationRequest) (ai.EvaluationResult, error)

func (fn evaluatorFunc) Evaluate(ctx context.Context, req ai.EvaluationRequest) (ai.EvaluationResult, error) {
	return fn(ctx, req)
}

func TestCheckAccountsForFailureRefusalAndCancellation(t *testing.T) {
	db := testdb.New(t)
	now := time.Now().UTC()
	for _, row := range []any{
		&models.User{ID: "author", Email: "author@example.com", PasswordHash: "hash", CreatedAt: now},
		&models.Organization{ID: "org", Name: "Org", CreatedByID: "author", CreatedAt: now, UpdatedAt: now},
		&models.Workspace{ID: "ws", OrganizationID: "org", Name: "Workspace", CreatedAt: now},
	} {
		_, err := db.NewInsert().Model(row).Exec(t.Context())
		require.NoError(t, err)
	}
	usage := aiusage.NewService(db)
	parent := WithScope(t.Context(), "ws", "author", "receipt")
	questions := map[string]ai.Question{"source_appropriation": Question(SourceAppropriation)}
	checker := Checker{Usage: usage, Model: "judge"}
	result, err := checker.Check(parent, "draft_suggestion", "suggest", "example", questions)
	require.NoError(t, err)
	require.Empty(t, result.Outcome)
	for _, state := range []string{"failed", "refused", "cancelled"} {
		ctx, cancel := context.WithCancel(parent)
		checker.Evaluator = evaluatorFunc(func(_ context.Context, req ai.EvaluationRequest) (ai.EvaluationResult, error) {
			require.JSONEq(t, `"example"`, string(req.State))
			response := ai.EvaluationResult{RequestID: state, Usage: ai.DecisionUsage{TotalTokens: new(int64(11))}}
			if state == "cancelled" {
				cancel()
				return response, context.Canceled
			}
			if state == "failed" {
				return response, errors.New("offline")
			}
			response.Answers = map[string]ai.Answer{"source_appropriation": {Kind: ai.QuestionNoul, Refused: true}}
			return response, nil
		})
		result, err := checker.Check(ctx, "draft_suggestion", "suggest", "example", questions)
		cancel()
		if state == "cancelled" {
			require.ErrorIs(t, err, context.Canceled)
		} else {
			require.NoError(t, err)
		}
		require.Empty(t, result.Defects)
		require.Equal(t, int64(11), result.Generation.Usage.TotalTokens)
	}
	var calls []aiusage.DecisionCall
	require.NoError(t, db.NewSelect().Model(&calls).Where("workspace_id = ?", "ws").Scan(t.Context()))
	require.Len(t, calls, 3)
	for _, call := range calls {
		require.Equal(t, call.ProviderRequestID, call.State)
		require.Equal(t, "author", *call.UserID)
		require.Equal(t, "receipt", call.ParentReceipt)
		require.Equal(t, 1, call.QuestionCount)
		require.Equal(t, int64(11), *call.TotalTokens)
	}
}
