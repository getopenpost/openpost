package imagegeneration

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/jpeg"
	"math/rand/v2"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/aiusage"
	"github.com/stretchr/testify/require"
)

func imageOf(width, height int) image.Image { return image.NewNRGBA(image.Rect(0, 0, width, height)) }

// accounts opens a stand-in for the models behind a key.
type accounts struct {
	open   func(ctx context.Context, workspaceID string) (ai.ImageProvider, error)
	server bool
}

func (a accounts) ImageAccount(_ context.Context, _, provider string) (ai.MediaAccount, error) {
	if provider != "sample" {
		return ai.MediaAccount{}, ai.ErrMediaKey
	}
	return ai.MediaAccount{Provider: provider, ServerKey: a.server}, nil
}

func (a accounts) OpenImages(ctx context.Context, workspaceID string, _ ai.MediaAccount) (ai.ImageProvider, error) {
	return a.open(ctx, workspaceID)
}

func workspaceRequest() ImageGenerationRequest {
	r := imageRequest()
	r.Provider, r.Model, r.Mode, r.Options = "sample", "sample-image", "draw", map[string]any{"size": "large"}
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
	s.SetAccounts(accounts{open: func(_ context.Context, workspaceID string) (ai.ImageProvider, error) {
		require.Equal(t, "ws", workspaceID)
		return workspace, nil
	}})
	elsewhere := workspaceRequest()
	elsewhere.Provider = "elsewhere"
	_, err = s.Create(t.Context(), actor, "submission-0", elsewhere)
	require.ErrorIs(t, err, ErrInvalid)
	run, err := s.Create(t.Context(), actor, "submission-1", workspaceRequest())
	require.NoError(t, err)
	require.ErrorIs(t, s.HandleJob(t.Context(), runPayload(run.ID)), ErrPending, "a lost answer is asked for again")
	workspace.submitError = nil
	require.ErrorIs(t, s.HandleJob(t.Context(), runPayload(run.ID)), ErrPending)
	require.NoError(t, s.HandleJob(t.Context(), runPayload(run.ID)))
	done, err := s.Get(t.Context(), actor, run.ID)
	require.NoError(t, err)
	require.Equal(t, "completed", done.State)
	require.Equal(t, "sample", done.Provider)
	require.Equal(t, charge, *done.CostMicrousd)
	calls, err := aiusage.NewService(s.db).List(t.Context(), "ws", "user")
	require.NoError(t, err)
	require.Empty(t, calls, "the instance does not pay for a workspace key")

	s.SetAccounts(accounts{server: true, open: func(context.Context, string) (ai.ImageProvider, error) { return workspace, nil }})
	run, err = s.Create(t.Context(), actor, "submission-2", workspaceRequest())
	require.NoError(t, err)
	require.ErrorIs(t, s.HandleJob(t.Context(), runPayload(run.ID)), ErrPending)
	require.NoError(t, s.HandleJob(t.Context(), runPayload(run.ID)))
	calls, err = aiusage.NewService(s.db).List(t.Context(), "ws", "user")
	require.NoError(t, err)
	require.Len(t, calls, 1, "the instance pays for its own key")
	require.Equal(t, "sample", calls[0].Provider)
	require.Equal(t, "sample-image", calls[0].Model)
	require.Equal(t, charge, *calls[0].CostMicrousd)
}

func TestWorkspaceModelReportsWhyItStopped(t *testing.T) {
	s, _, _, actor := testImageService(t)
	workspace := &imageProvider{submitError: &ai.MediaRefused{Message: "size must be small or medium."}}
	var openError error
	s.SetAccounts(accounts{open: func(context.Context, string) (ai.ImageProvider, error) { return workspace, openError }})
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

func TestWorkspaceRunEndsHonestlyWithoutItsKey(t *testing.T) {
	s, _, _, actor := testImageService(t)
	workspace := &imageProvider{}
	var openError error
	s.SetAccounts(accounts{open: func(context.Context, string) (ai.ImageProvider, error) {
		if openError != nil {
			return nil, openError
		}
		return workspace, nil
	}})
	create := func(key string) string {
		run, err := s.Create(t.Context(), actor, key, workspaceRequest())
		require.NoError(t, err)
		return run.ID
	}
	get := func(id string) ImageGenerationRun {
		run, err := s.Get(t.Context(), actor, id)
		require.NoError(t, err)
		require.Equal(t, "failed", run.State)
		return run
	}
	age := func(id string, by time.Duration) {
		_, err := s.db.NewUpdate().Model((*record)(nil)).Set("created_at = ?", time.Now().Add(-by)).Where("id = ?", id).Exec(t.Context())
		require.NoError(t, err)
	}

	accepted := create("submission-1")
	require.ErrorIs(t, s.HandleJob(t.Context(), runPayload(accepted)), ErrPending)
	openError = ai.ErrMediaKey
	for range 2 {
		require.ErrorIs(t, s.HandleJob(t.Context(), runPayload(accepted)), ErrBillingPending)
	}
	require.Equal(t, "pending", get(accepted).BillingState)
	age(accepted, 73*time.Hour)
	require.NoError(t, s.HandleJob(t.Context(), runPayload(accepted)))
	require.Equal(t, "unknown", get(accepted).BillingState)

	openError, workspace.submitError = nil, ai.ErrMediaUnavailable
	unanswered, silent := create("submission-2"), create("submission-3")
	require.ErrorIs(t, s.HandleJob(t.Context(), runPayload(unanswered)), ErrPending)
	age(silent, 2*accountSubmitWindow)
	require.NoError(t, s.HandleJob(t.Context(), runPayload(silent)))
	require.Equal(t, "unknown", get(silent).BillingState, "it may have arrived")
	openError = ai.ErrMediaKey
	require.NoError(t, s.HandleJob(t.Context(), runPayload(unanswered)))
	require.Equal(t, "unknown", get(unanswered).BillingState, "it may have arrived")
	unsent := create("submission-4")
	require.NoError(t, s.HandleJob(t.Context(), runPayload(unsent)))
	require.Equal(t, "not_charged", get(unsent).BillingState)

	openError, workspace.submitError, workspace.state = nil, nil, "generating"
	endless := create("submission-8")
	for range 2 {
		require.ErrorIs(t, s.HandleJob(t.Context(), runPayload(endless)), ErrPending)
	}
	age(endless, 25*time.Hour)
	require.ErrorIs(t, s.HandleJob(t.Context(), runPayload(endless)), ErrBillingPending)
	require.Equal(t, "pending", get(endless).BillingState)

	workspace.submitError = ai.ErrMediaUnavailable
	refused := create("submission-5")
	require.ErrorIs(t, s.HandleJob(t.Context(), runPayload(refused)), ErrPending)
	workspace.submitError = ai.ErrMediaKey
	require.NoError(t, s.HandleJob(t.Context(), runPayload(refused)))
	require.Equal(t, "unknown", get(refused).BillingState, "the first request may have arrived")
	neverAccepted := create("submission-6")
	require.NoError(t, s.HandleJob(t.Context(), runPayload(neverAccepted)))
	require.Equal(t, "not_charged", get(neverAccepted).BillingState)
	workspace.submitError = ai.ErrMediaUnavailable
	locked := create("submission-7")
	require.ErrorIs(t, s.HandleJob(t.Context(), runPayload(locked)), ErrPending)
	_, err := s.db.NewUpdate().Model((*models.WorkspaceMember)(nil)).Set("role = 'viewer'").Where("workspace_id = 'ws' AND user_id = 'user'").Exec(t.Context())
	require.NoError(t, err)
	require.NoError(t, s.HandleJob(t.Context(), runPayload(locked)))
	var stored record
	require.NoError(t, s.db.NewSelect().Model(&stored).Where("id = ?", locked).Scan(t.Context()))
	require.Equal(t, "failed", stored.State)
	require.Equal(t, "unknown", stored.BillingState, "the first request may have arrived")
}

func TestWorkspaceModelsEditTheirOwnLargeResults(t *testing.T) {
	s, provider, _, actor := testImageService(t)
	s.SetAccounts(accounts{open: func(context.Context, string) (ai.ImageProvider, error) { return provider, nil }})
	large, err := pngBytes(imageOf(4096, 4096))
	require.NoError(t, err)
	path, err := s.storage.Save(t.Context(), "large.png", bytes.NewReader(large))
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.MediaAttachment{ID: "large", WorkspaceID: "ws", FilePath: path, MimeType: "image/png", Width: 4096, Height: 4096, Size: int64(len(large)), AssetKind: "library", ProcessingStatus: "ready"}).Exec(t.Context())
	require.NoError(t, err)
	r := workspaceRequest()
	r.Operation, r.SourceMediaID, r.TargetLayerID, r.TargetFingerprint = "edit", "large", "layer", strings.Repeat("a", 64)
	_, err = s.Create(t.Context(), actor, "submission-1", r)
	require.NoError(t, err)
	input, err := s.providerInput(t.Context(), r)
	require.NoError(t, err)
	require.NotEmpty(t, input.Source)
	r.Provider = ""
	_, err = s.providerInput(t.Context(), r)
	require.ErrorIs(t, err, ErrInvalid, "built-in models keep their limits")
}

func TestLargePhotosFitInMedia(t *testing.T) {
	photo := func(side int) []byte {
		img := image.NewNRGBA(image.Rect(0, 0, side, side))
		_, _ = rand.NewChaCha8([32]byte{}).Read(img.Pix)
		var content bytes.Buffer
		require.NoError(t, jpeg.Encode(&content, img, nil))
		return content.Bytes()
	}
	small, err := outputPNG(photo(64), workspaceRequest())
	require.NoError(t, err)
	config, format, err := image.DecodeConfig(bytes.NewReader(small))
	require.NoError(t, err)
	require.Equal(t, "png", format)
	require.Equal(t, color.RGBAModel, config.ColorModel, "a photo has 8 bits per color")

	sent := photo(6000)
	saved, err := outputPNG(sent, workspaceRequest())
	require.NoError(t, err)
	require.True(t, bytes.Equal(sent, saved), "a PNG of this picture is larger than Media takes")
}

func TestWorkspaceModelRequestsAreChecked(t *testing.T) {
	require.NoError(t, validate(workspaceRequest()))
	for name, change := range map[string]func(*ImageGenerationRequest){
		"fill":             func(r *ImageGenerationRequest) { r.Operation = "fill" },
		"missing mode":     func(r *ImageGenerationRequest) { r.Mode = "" },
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
