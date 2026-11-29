package workflows

import (
	"context"
	"errors"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestRetryFromFailedStepReusesSucceededOutputsWithFreshEffectIdentity(t *testing.T) {
	t.Parallel()
	var calls []EffectRequest
	buildFails := true
	s, actor := workflowTestService(t, actionFunc(func(_ context.Context, input EffectRequest) (EffectResult, error) {
		calls = append(calls, input)
		if input.Kind == KindBuild && buildFails {
			return EffectResult{}, errors.New("configure an AI provider before using Build draft")
		}
		return EffectResult{Output: map[string]any{"id": "post-" + input.StepID, "revision": 1}}, nil
	}))
	workflow := saveTestWorkflow(t, s, actor, []Step{
		{ID: "notes", Kind: KindDraft, Inputs: map[string]Value{"text": literal("Notes for {{source.title}}")}},
		{ID: "build", Kind: KindBuild, Inputs: map[string]Value{"text": reference("notes.id")}},
		{ID: "after", Kind: KindDraft, Inputs: map[string]Value{"text": reference("build.id")}},
	})
	original, err := s.Start(t.Context(), actor, "ws", workflow.ID, ModeLive, map[string]any{"title": "Release 2.0"}, workflow.Revision)
	require.NoError(t, err)
	runJob(t, s, original.ID)
	runJob(t, s, original.ID)
	failed, err := s.GetRun(t.Context(), actor, "ws", original.ID)
	require.NoError(t, err)
	require.Equal(t, StateFailed, failed.State)
	require.Len(t, calls, 2)

	// A finished run must be failed before its failed step can be retried, and
	// an unfinished run cannot be restarted.
	_, err = s.Retry(t.Context(), actor, "ws", original.ID, "elsewhere")
	require.ErrorIs(t, err, ErrInvalid)

	// Editing the draft after the failure does not change the retried snapshot.
	_, err = s.Save(t.Context(), actor, "ws", workflow.ID, SaveRequest{Name: workflow.Name, ExpectedRevision: workflow.Revision, Definition: Definition{Schema: 1, Source: Source{Kind: "manual"}, Steps: []Step{{ID: "replacement", Kind: KindDraft, Inputs: map[string]Value{"text": literal("edited")}}}}})
	require.NoError(t, err)

	buildFails = false
	retry, err := s.Retry(t.Context(), actor, "ws", original.ID, RetryFromFailedStep)
	require.NoError(t, err)
	require.NotEqual(t, original.ID, retry.ID)
	require.Equal(t, StateQueued, retry.State)
	require.Equal(t, failed.WorkflowRevision, retry.WorkflowRevision)
	require.Len(t, retry.Steps, 1, "only the succeeded step carries over")
	require.Equal(t, "notes", retry.Steps[0].StepID)

	runJob(t, s, retry.ID)
	runJob(t, s, retry.ID)
	final, err := s.GetRun(t.Context(), actor, "ws", retry.ID)
	require.NoError(t, err)
	require.Equal(t, StateSucceeded, final.State, final.Error)
	require.Len(t, calls, 4, "the succeeded draft is not created again")
	require.Equal(t, "build", calls[2].StepID)
	require.Equal(t, retry.ID, calls[2].RunID, "the retried effect uses a new receipt identity")
	require.Equal(t, "post-notes", calls[2].Inputs["text"])
	require.Equal(t, "post-build", calls[3].Inputs["text"])

	// The failed run keeps its history.
	kept, err := s.GetRun(t.Context(), actor, "ws", original.ID)
	require.NoError(t, err)
	require.Equal(t, StateFailed, kept.State)
	require.Equal(t, failed.Revision, kept.Revision)

	_, err = s.Retry(t.Context(), actor, "ws", retry.ID, RetryFromFailedStep)
	require.ErrorIs(t, err, ErrState, "a succeeded run has no failed step")
}

func TestRetryFromStartRunsTheSavedDraftWithOriginalSource(t *testing.T) {
	t.Parallel()
	var calls []EffectRequest
	s, actor := workflowTestService(t, actionFunc(func(_ context.Context, input EffectRequest) (EffectResult, error) {
		calls = append(calls, input)
		return EffectResult{Output: map[string]any{"id": "post", "revision": 1}}, nil
	}))
	workflow := saveTestWorkflow(t, s, actor, []Step{{ID: "wait", Kind: KindWait, Inputs: map[string]Value{"minutes": literal(10)}}})
	original, err := s.Start(t.Context(), actor, "ws", workflow.ID, ModeLive, map[string]any{"title": "Release 2.0"}, workflow.Revision)
	require.NoError(t, err)
	_, err = s.Retry(t.Context(), actor, "ws", original.ID, RetryFromStart)
	require.ErrorIs(t, err, ErrState, "an active run cannot be started again")
	runJob(t, s, original.ID)
	waiting, err := s.GetRun(t.Context(), actor, "ws", original.ID)
	require.NoError(t, err)
	_, err = s.Cancel(t.Context(), actor, "ws", original.ID, waiting.Revision)
	require.NoError(t, err)

	saved, err := s.Save(t.Context(), actor, "ws", workflow.ID, SaveRequest{Name: workflow.Name, ExpectedRevision: workflow.Revision, Definition: Definition{Schema: 1, Source: Source{Kind: "manual"}, Steps: []Step{{ID: "draft", Kind: KindDraft, Inputs: map[string]Value{"text": literal("Shipped: {{source.title}}")}}}}})
	require.NoError(t, err)
	again, err := s.Retry(t.Context(), actor, "ws", original.ID, RetryFromStart)
	require.NoError(t, err)
	require.Equal(t, saved.Revision, again.WorkflowRevision)
	runJob(t, s, again.ID)
	final, err := s.GetRun(t.Context(), actor, "ws", again.ID)
	require.NoError(t, err)
	require.Equal(t, StateSucceeded, final.State, final.Error)
	require.Len(t, calls, 1)
	require.Equal(t, "Shipped: Release 2.0", calls[0].Inputs["text"])
}

func TestRetryRejectsNodeTestsAndCommentReplies(t *testing.T) {
	t.Parallel()
	s, actor := workflowTestService(t, actionFunc(func(context.Context, EffectRequest) (EffectResult, error) {
		return EffectResult{}, errors.New("provider unavailable")
	}))
	workflow := saveTestWorkflow(t, s, actor, []Step{{ID: "text", Kind: KindText, Inputs: map[string]Value{"operation": literal("trim"), "text": reference("source.title")}}})
	test, err := s.TestNode(t.Context(), actor, "ws", workflow.ID, WorkflowNodeTestRequest{ExpectedRevision: workflow.Revision, StepID: "text", Data: map[string]any{"source": map[string]any{"title": " hi "}}})
	require.NoError(t, err)
	_, err = s.Retry(t.Context(), actor, "ws", test.ID, RetryFromStart)
	require.ErrorIs(t, err, ErrInvalid)

	reply := saveTestWorkflow(t, s, actor, []Step{{ID: "reply", Kind: KindCommentReply, Inputs: map[string]Value{"engagement_id": literal("comment-1"), "delivery": literal("automatic"), "text": literal("Thanks")}}})
	run, err := s.Start(t.Context(), actor, "ws", reply.ID, ModeLive, map[string]any{}, reply.Revision)
	require.NoError(t, err)
	runJob(t, s, run.ID)
	failed, err := s.GetRun(t.Context(), actor, "ws", run.ID)
	require.NoError(t, err)
	require.Equal(t, StateFailed, failed.State)
	_, err = s.Retry(t.Context(), actor, "ws", run.ID, RetryFromFailedStep)
	require.ErrorIs(t, err, ErrInvalid)
}

func TestListReportsEachWorkflowsLatestLiveRun(t *testing.T) {
	t.Parallel()
	s, actor := workflowTestService(t, actionFunc(func(context.Context, EffectRequest) (EffectResult, error) {
		return EffectResult{}, errors.New("provider unavailable")
	}))
	failing := saveTestWorkflow(t, s, actor, []Step{{ID: "draft", Kind: KindDraft, Inputs: map[string]Value{"text": literal("hi")}}})
	quiet := saveTestWorkflow(t, s, actor, []Step{{ID: "draft", Kind: KindDraft, Inputs: map[string]Value{"text": literal("hi")}}})
	live, err := s.Start(t.Context(), actor, "ws", failing.ID, ModeLive, map[string]any{}, failing.Revision)
	require.NoError(t, err)
	runJob(t, s, live.ID)
	// A later preview is not the workflow's live health.
	_, err = s.Start(t.Context(), actor, "ws", failing.ID, ModePreview, map[string]any{}, failing.Revision)
	require.NoError(t, err)
	_, err = s.Start(t.Context(), actor, "ws", quiet.ID, ModePreview, map[string]any{}, quiet.Revision)
	require.NoError(t, err)

	items, err := s.List(t.Context(), actor, "ws")
	require.NoError(t, err)
	byID := map[string]Workflow{}
	for _, item := range items {
		byID[item.ID] = item
	}
	require.NotNil(t, byID[failing.ID].LastRun)
	require.Equal(t, live.ID, byID[failing.ID].LastRun.ID)
	require.Equal(t, StateFailed, byID[failing.ID].LastRun.State)
	require.Nil(t, byID[quiet.ID].LastRun)
}
