package handlers

import (
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/workflows"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/stretchr/testify/require"
)

func TestWorkflowRepeatDraft(t *testing.T) {
	t.Parallel()
	db := workflowHandlerDB(t)
	handler := NewPublicationHandler(db, workflowSession{}, nil)
	commands := handler.publicationApplication()
	variantText := "For this account"
	scheduled := time.Now().UTC().Add(24 * time.Hour)
	original, err := commands.Create(t.Context(), "user", CreatePublicationBody{
		WorkspaceID: "ws", Title: "Weekly update", ContentProfile: models.ContentProfileShortText,
		SourceText: "Launch {{source.title}}", ScheduledAt: &scheduled,
		Segments: []PublicationSegmentInput{{ID: "intro", Body: "Launch {{source.title}}"}},
		Renditions: []RenditionInput{{SocialAccountID: "account", ScheduleOverride: &scheduled,
			Segments: []RenditionSegmentInput{{PublicationSegmentID: "intro", BodyOverride: &variantText}},
		}},
	})
	require.NoError(t, err)
	actions := newTestWorkflowActions(handler)
	input := workflows.EffectRequest{
		Kind: workflows.KindDraft, Inputs: map[string]any{"source_publication_id": original.ID, "source_revision": original.Revision},
		Authority: workspaceaccess.StoredAuthority{UserID: "user", WorkspaceID: "ws", OrganizationID: "org", AssuredAt: time.Now().UTC()},
		RunID:     "first", StepID: "copy", ExpiresAt: time.Now().Add(time.Hour),
	}
	unauthorized := input
	unauthorized.Authority.WorkspaceID = "elsewhere"
	_, err = actions.Execute(t.Context(), unauthorized)
	require.ErrorIs(t, err, workflows.ErrAccess)

	first, err := actions.Execute(t.Context(), input)
	require.NoError(t, err)
	copyID := first.Output["id"].(string)
	require.NotEqual(t, original.ID, copyID)
	draft, err := commands.Get(t.Context(), "user", copyID)
	require.NoError(t, err)
	require.Equal(t, "draft", draft.Status)
	require.Empty(t, draft.ScheduledAt)
	require.Equal(t, original.SourceText, draft.SourceText)
	require.Len(t, draft.Renditions, 1)
	require.Equal(t, "account", draft.Renditions[0].SocialAccountID)
	require.NotEqual(t, original.Renditions[0].ID, draft.Renditions[0].ID)
	require.Len(t, draft.Segments, 1)
	require.NotEqual(t, original.Segments[0].ID, draft.Segments[0].ID)
	require.Empty(t, draft.Renditions[0].ScheduleOverride)
	require.Len(t, draft.Renditions[0].Segments, 1)
	require.Equal(t, &variantText, draft.Renditions[0].Segments[0].BodyOverride)
	require.Equal(t, draft.Segments[0].ID, draft.Renditions[0].Segments[0].PublicationSegmentID)

	input.RunID = "second"
	second, err := actions.Execute(t.Context(), input)
	require.NoError(t, err)
	require.NotEqual(t, copyID, second.Output["id"])
	_, err = db.NewUpdate().Model((*models.Publication)(nil)).Set("revision = revision + 1").Where("id = ?", original.ID).Exec(t.Context())
	require.NoError(t, err)
	replay, err := actions.Execute(t.Context(), input)
	require.NoError(t, err)
	require.Equal(t, second, replay)
	input.RunID = "third"
	_, err = actions.Execute(t.Context(), input)
	require.ErrorIs(t, err, errWorkflowSourceChanged)
	count, err := db.NewSelect().Model((*models.Publication)(nil)).Count(t.Context())
	require.NoError(t, err)
	require.EqualValues(t, 3, count)
}
