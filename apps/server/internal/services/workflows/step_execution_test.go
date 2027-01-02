package workflows

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestAStepThatWaitsForItsTurnIsNotAskedEveryFewSeconds(t *testing.T) {
	t.Parallel()
	turn := false
	s, actor := workflowTestService(t, actionFunc(func(context.Context, EffectRequest) (EffectResult, error) {
		if !turn {
			return EffectResult{Pending: true, RetryAfter: time.Minute}, nil
		}
		return EffectResult{Output: map[string]any{"id": "post-1"}}, nil
	}))
	workflow := saveTestWorkflow(t, s, actor, []Step{{ID: "draft", Kind: KindDraft, Inputs: map[string]Value{"text": literal("News")}}})
	run, err := s.Start(t.Context(), actor, "ws", workflow.ID, ModeLive, map[string]any{}, workflow.Revision)
	require.NoError(t, err)
	runJob(t, s, run.ID)
	waiting := storedRun(t, s, run.ID)
	require.Equal(t, StateWaiting, waiting.State)
	require.WithinDuration(t, time.Now().Add(time.Minute), *waiting.WakeAt, 20*time.Second)

	turn = true
	_, err = s.db.ExecContext(t.Context(), "UPDATE workflow_runs SET wake_at=now() WHERE id=?", run.ID)
	require.NoError(t, err)
	runJob(t, s, run.ID)
	require.Equal(t, StateSucceeded, storedRun(t, s, run.ID).State)
}
