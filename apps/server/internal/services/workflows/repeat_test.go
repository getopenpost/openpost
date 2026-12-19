package workflows

import (
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestRepeatPostStartsInactiveAndBindsReviewToCopy(t *testing.T) {
	t.Parallel()
	service, actor := workflowTestService(t, nil)
	def := Definition{Schema: 1, Source: Source{Kind: "interval", IntervalMinutes: 10080}, Steps: []Step{
		{ID: "draft", Kind: KindDraft, Inputs: map[string]Value{"source_publication_id": literal("original"), "source_revision": literal(7)}},
		{ID: "review", Kind: KindApproval, Inputs: map[string]Value{"publication_id": reference("draft.id")}},
		{ID: "schedule", Kind: KindSchedule, Inputs: map[string]Value{"publication_id": reference("review.publication_id"), "revision": reference("review.revision"), "minutes": literal(60)}},
	}}
	workflow, err := service.Save(t.Context(), actor, "ws", "", SaveRequest{Name: "Repeat launch", Definition: def})
	require.NoError(t, err)
	require.False(t, workflow.Enabled)
	require.Zero(t, workflow.PublishedRevision)
	require.NoError(t, Validate(workflow.Definition, true))
	source := workflow.Definition.Source
	now := time.Now().UTC()
	items, err := intervalItems(source, now.Add(-6*24*time.Hour))
	require.NoError(t, err)
	require.Empty(t, items)
	items, err = intervalItems(source, now.Add(-8*24*time.Hour))
	require.NoError(t, err)
	require.Len(t, items, 1)

	run, err := service.Start(t.Context(), actor, "ws", workflow.ID, ModePreview, map[string]any{}, workflow.Revision)
	require.NoError(t, err)
	for range def.Steps {
		runJob(t, service, run.ID)
	}
	preview, err := service.GetRun(t.Context(), actor, "ws", run.ID)
	require.NoError(t, err)
	require.Equal(t, StateSucceeded, preview.State, preview.Error)
	require.Len(t, preview.Steps, 3)
	require.Equal(t, "original", preview.Steps[0].Inputs["source_publication_id"])
	require.Equal(t, "preview-draft", preview.Steps[2].Inputs["publication_id"])
	require.EqualValues(t, 1, preview.Steps[2].Inputs["revision"])

	delete(def.Steps[0].Inputs, "source_revision")
	require.ErrorIs(t, Validate(def, true), ErrInvalid)
}
