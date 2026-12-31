package imagegeneration

import (
	"context"
	"image"
	"testing"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/services/aiusage"
	"github.com/stretchr/testify/require"
)

func imageOf(width, height int) image.Image { return image.NewNRGBA(image.Rect(0, 0, width, height)) }

func workspaceRequest() ImageGenerationRequest {
	r := imageRequest()
	r.Provider, r.Model, r.Mode, r.Options = workspaceProvider, "sample-image", "draw", map[string]any{"size": "large"}
	r.Quality, r.Size, r.Background = "auto", "auto", "auto"
	return r
}

func TestWorkspaceModelNeedsNoServerProvider(t *testing.T) {
	s, _, _, actor := testImageService(t)
	s.provider = nil
	_, err := s.Create(t.Context(), actor, "submission-1", workspaceRequest())
	require.ErrorIs(t, err, ErrUnavailable)

	charge := int64(4200)
	workspace := &imageProvider{charge: &charge, submitError: ai.ErrMediaUnavailable}
	content, err := pngBytes(imageOf(2, 2))
	require.NoError(t, err)
	workspace.content = content
	s.SetWorkspaceImages(func(_ context.Context, workspaceID string) (ai.ImageProvider, error) {
		require.Equal(t, "ws", workspaceID)
		return workspace, nil
	})
	run, err := s.Create(t.Context(), actor, "submission-1", workspaceRequest())
	require.NoError(t, err)
	require.ErrorIs(t, s.HandleJob(t.Context(), runPayload(run.ID)), ErrPending, "a lost answer is asked for again")
	workspace.submitError = nil
	require.ErrorIs(t, s.HandleJob(t.Context(), runPayload(run.ID)), ErrPending)
	require.NoError(t, s.HandleJob(t.Context(), runPayload(run.ID)))
	done, err := s.Get(t.Context(), actor, run.ID)
	require.NoError(t, err)
	require.Equal(t, "completed", done.State)
	require.Equal(t, workspaceProvider, done.Provider)
	require.Equal(t, charge, *done.CostMicrousd)
	calls, err := aiusage.NewService(s.db).List(t.Context(), "ws", "user")
	require.NoError(t, err)
	require.Empty(t, calls, "the instance does not pay for a workspace key")
}

func TestWorkspaceModelReportsWhyItStopped(t *testing.T) {
	s, _, _, actor := testImageService(t)
	workspace := &imageProvider{submitError: &ai.MediaRefused{Message: "size must be small or medium."}}
	var openError error
	s.SetWorkspaceImages(func(context.Context, string) (ai.ImageProvider, error) { return workspace, openError })
	run, err := s.Create(t.Context(), actor, "submission-1", workspaceRequest())
	require.NoError(t, err)
	require.NoError(t, s.HandleJob(t.Context(), runPayload(run.ID)))
	failed, err := s.Get(t.Context(), actor, run.ID)
	require.NoError(t, err)
	require.Equal(t, "size must be small or medium.", failed.ErrorMessage)
	require.Equal(t, "not_charged", failed.BillingState)

	openError = ai.ErrMediaKey
	run, err = s.Create(t.Context(), actor, "submission-2", workspaceRequest())
	require.NoError(t, err)
	require.NoError(t, s.HandleJob(t.Context(), runPayload(run.ID)))
	failed, err = s.Get(t.Context(), actor, run.ID)
	require.NoError(t, err)
	require.Contains(t, failed.ErrorMessage, "API key")
}

func TestWorkspaceModelRequestsAreChecked(t *testing.T) {
	require.NoError(t, validate(workspaceRequest()))
	for name, change := range map[string]func(*ImageGenerationRequest){
		"fill":             func(r *ImageGenerationRequest) { r.Operation = "fill" },
		"missing mode":     func(r *ImageGenerationRequest) { r.Mode = "" },
		"unknown provider": func(r *ImageGenerationRequest) { r.Provider = "elsewhere" },
		"built-in options": func(r *ImageGenerationRequest) { *r = imageRequest(); r.Options = map[string]any{"a": 1} },
		"unknown built-in": func(r *ImageGenerationRequest) { *r = imageRequest(); r.Model = "sample-image" },
	} {
		r := workspaceRequest()
		change(&r)
		require.ErrorIs(t, validate(r), ErrInvalid, name)
	}
	large, err := pngBytes(imageOf(4096, 4096))
	require.NoError(t, err)
	_, err = outputPNG(large, workspaceRequest())
	require.NoError(t, err)
	_, err = outputPNG(large, imageRequest())
	require.ErrorIs(t, err, ErrInvalid)
}
