package queue

import (
	"context"
	"testing"
	"time"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/ownerissues"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

type ownerModel struct{}

func (ownerModel) Evaluate(context.Context, ai.EvaluationRequest) (ai.EvaluationResult, error) {
	return ai.EvaluationResult{Answers: map[string]ai.Answer{"priority": {Kind: ai.QuestionChoice, Choice: "high"}, "reason": {Kind: ai.QuestionChoice, Choice: "blocked"}}}, nil
}

func TestOwnerWorkersStartOnlyWhenConfigured(t *testing.T) {
	ctx, db := t.Context(), testdb.New(t)
	start := func(edition, owner string, evaluator ai.Evaluator) *BackgroundWorker {
		service := ownerissues.NewAutomation(db, edition, owner, evaluator, "mock")
		worker := NewWorker(db, "owner-poll", time.Second, Services{OwnerIssues: service})
		worker.scheduleDueJobs(ctx)
		return worker
	}
	jobs := func() []models.Job {
		var rows []models.Job
		require.NoError(t, db.NewSelect().Model(&rows).Where("type IN (?,?)", jobregistry.TypeOwnerGitHub, jobregistry.TypeOwnerTriage).Order("type ASC").Scan(ctx))
		return rows
	}
	disabled := start("self-hosted", "admin", ownerModel{})
	start("cloud", "", ownerModel{})
	require.Empty(t, jobs())
	start("cloud", "admin", nil)
	rows := jobs()
	require.Len(t, rows, 1)
	require.Equal(t, jobregistry.TypeOwnerGitHub, rows[0].Type)
	worker := start("cloud", "admin", ownerModel{})
	start("cloud", "admin", ownerModel{})
	require.Len(t, jobs(), 2)
	worker.SetLane(jobregistry.LaneCommentTriage)
	id, err := ownerissues.Upsert(ctx, db, ownerissues.Input{DedupeKey: "no-login", Title: "Blocked", Source: "posthog"})
	require.NoError(t, err)
	require.True(t, worker.processNextJobIfAvailable(ctx))
	d, err := ownerissues.Get(ctx, db, id)
	require.NoError(t, err)
	require.Equal(t, "high", d.Issue.Priority)
	rows = jobs()
	require.Equal(t, jobregistry.StatusPending, rows[1].Status)
	require.WithinDuration(t, time.Now().Add(time.Minute), rows[1].RunAt, 2*time.Second)
	disabled.SetLane(jobregistry.LaneCollection)
	require.True(t, disabled.processNextJobIfAvailable(ctx))
	require.Equal(t, jobregistry.StatusCompleted, jobs()[0].Status)
}
