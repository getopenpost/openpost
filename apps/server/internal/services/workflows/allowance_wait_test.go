package workflows

import (
	"context"
	"io"
	"net/http"
	"testing"
	"time"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/aiusage"
	"github.com/stretchr/testify/require"
)

type allowanceWriter struct{ ai.Client }

func (allowanceWriter) Generate(context.Context, ai.GenerateRequest) (ai.GenerateResult, error) {
	return ai.GenerateResult{Text: "Draft"}, nil
}

// withAllowance puts the workspace on the $10 plan after it used spent
// microdollars of it, and lets client write its texts.
func withAllowance(t *testing.T, s *Service, client ai.Client, spent int64) *aiusage.Allowance {
	t.Helper()
	ctx := t.Context()
	_, err := s.db.NewInsert().Model(&models.BillingSubscription{OrganizationID: "org", WorkspaceID: "ws", Provider: "paddle", ProviderCustomerID: "cus", ProviderSubscriptionID: "sub", PlanID: "founder", Status: "active"}).Exec(ctx)
	require.NoError(t, err)
	meter := aiusage.NewAllowance(s.db, nil)
	settle, err := meter.Hold(aiusage.WorkflowContext(ctx, "ws", "earlier"), spent)
	require.NoError(t, err)
	settle(spent)
	writer, err := ai.Account{Meter: meter}.Client(client, nil)
	require.NoError(t, err)
	s.SetAI(writer, "gpt-6-luna")
	return meter
}

func writeStep(text Value) Step {
	return Step{ID: "write", Kind: KindAIText, Inputs: map[string]Value{"text": text}}
}

func TestARunWaitsMinutesForWorkThatHoldsTheAllowance(t *testing.T) {
	ctx := t.Context()
	s, actor := workflowTestService(t, nil)
	meter := withAllowance(t, s, allowanceWriter{}, 9_900_000)
	settle, err := meter.Hold(aiusage.ImageContext(ctx, "ws", "running"), 100_000)
	require.NoError(t, err)
	w := saveTestWorkflow(t, s, actor, []Step{writeStep(literal("My notes"))})
	run, err := s.Start(ctx, actor, "ws", w.ID, ModeLive, map[string]any{}, w.Revision)
	require.NoError(t, err)
	runJob(t, s, run.ID)
	waiting := storedRun(t, s, run.ID)
	require.Equal(t, StateWaiting, waiting.State)
	require.WithinDuration(t, time.Now().Add(5*time.Minute), *waiting.WakeAt, time.Minute)
	settle(0)
	_, err = s.db.ExecContext(ctx, "UPDATE workflow_runs SET wake_at=now() WHERE id=?", run.ID)
	require.NoError(t, err)
	runJob(t, s, run.ID)
	require.Equal(t, StateSucceeded, storedRun(t, s, run.ID).State)
}

func TestABiggerPlanResumesWaitingRuns(t *testing.T) {
	ctx := t.Context()
	s, actor := workflowTestService(t, nil)
	withAllowance(t, s, allowanceWriter{}, 10_000_000)
	w := saveTestWorkflow(t, s, actor, []Step{writeStep(literal("My notes"))})
	run, err := s.Start(ctx, actor, "ws", w.ID, ModeLive, map[string]any{}, w.Revision)
	require.NoError(t, err)
	runJob(t, s, run.ID)
	waiting := storedRun(t, s, run.ID)
	require.Equal(t, StateWaiting, waiting.State)
	require.NoError(t, s.HandleJob(ctx, jobregistry.TypeWorkflowSweep, "{}"))
	require.Equal(t, waiting.WakeAt, storedRun(t, s, run.ID).WakeAt, "the plan is the same")

	_, err = s.db.ExecContext(ctx, "UPDATE billing_subscriptions SET plan_id='team' WHERE organization_id='org'")
	require.NoError(t, err)
	require.NoError(t, s.HandleJob(ctx, jobregistry.TypeWorkflowSweep, "{}"))
	due, err := s.db.NewSelect().Model((*models.Job)(nil)).Where("type=? AND run_at<=now() AND payload->>'run_id'=?", jobregistry.TypeWorkflowRun, run.ID).Exists(ctx)
	require.NoError(t, err)
	require.True(t, due)
	policy, err := loadAIPolicy(ctx, s.db, run.ID)
	require.NoError(t, err)
	require.Less(t, policy.PausedSeconds, int64(60), "the run waited for moments, not until the reset")
	runJob(t, s, run.ID)
	require.Equal(t, StateSucceeded, storedRun(t, s, run.ID).State)
}

func TestWaitingForTheAllowanceDoesNotShortenAnApproval(t *testing.T) {
	ctx := t.Context()
	s, actor := approvalTestService(t)
	first := true
	s.SetAI(generatorFunc(func(context.Context, ai.GenerateRequest) (ai.GenerateResult, error) {
		if first {
			first = false
			return ai.GenerateResult{}, &aiusage.Exhausted{Reset: time.Now().UTC().Add(31 * 24 * time.Hour)}
		}
		return ai.GenerateResult{Text: "A draft"}, nil
	}), "gpt-6-luna")
	w := saveTestWorkflow(t, s, actor, []Step{
		writeStep(literal("My notes")),
		{ID: "review", Kind: KindApproval, Inputs: map[string]Value{"publication_id": literal("post-1")}},
	})
	run, err := s.Start(ctx, actor, "ws", w.ID, ModeLive, map[string]any{}, w.Revision)
	require.NoError(t, err)
	runJob(t, s, run.ID)
	require.Equal(t, StateWaiting, storedRun(t, s, run.ID).State)
	pass := func(days int) {
		_, err := s.db.ExecContext(ctx, "UPDATE workflow_runs SET wake_at=NULL,created_at=created_at-make_interval(days=>?) WHERE id=?", days, run.ID)
		require.NoError(t, err)
	}
	pass(31)
	runJob(t, s, run.ID)
	runJob(t, s, run.ID)
	require.NoError(t, s.HandleJob(ctx, jobregistry.TypeWorkflowSweep, "{}"))
	require.Equal(t, StateApproval, storedRun(t, s, run.ID).State, "the person never had a day to approve")
	pass(30)
	require.NoError(t, s.HandleJob(ctx, jobregistry.TypeWorkflowSweep, "{}"))
	require.Equal(t, StateFailed, storedRun(t, s, run.ID).State)
}

func TestAnEmptyTextCostsNothing(t *testing.T) {
	ctx := t.Context()
	s, actor := workflowTestService(t, nil)
	requests := 0
	client, err := ai.NewOpenRouter(ai.OpenRouterConfig{APIKey: "test", HTTPClient: &http.Client{Transport: responseTransport(func(*http.Request) (*http.Response, error) {
		requests++
		return nil, io.ErrUnexpectedEOF
	})}})
	require.NoError(t, err)
	meter := withAllowance(t, s, client, 100)
	w := saveTestWorkflow(t, s, actor, []Step{writeStep(reference("source.body"))})
	run, err := s.Start(ctx, actor, "ws", w.ID, ModeLive, map[string]any{"body": ""}, w.Revision)
	require.NoError(t, err)
	runJob(t, s, run.ID)
	require.Equal(t, StateFailed, storedRun(t, s, run.ID).State)
	require.Zero(t, requests)
	status, err := meter.Status(ctx, "org", "ws", true)
	require.NoError(t, err)
	require.EqualValues(t, 100, status.UsedMicrousd)
}
