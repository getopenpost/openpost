package handlers

import (
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

func TestImageEditorBrandKitKeepsWorkspaceImageLogos(t *testing.T) {
	t.Parallel()
	h, ctx := newImageEditorHandlerTest(t)
	for _, model := range []any{(*models.BrandKit)(nil), (*models.BrandFont)(nil), (*models.ImageEditorEffectPreset)(nil)} {
		_, err := h.db.NewCreateTable().Model(model).Exec(ctx)
		require.NoError(t, err)
	}
	media := []models.MediaAttachment{
		{ID: "logo-1", WorkspaceID: "workspace-1", MimeType: "image/png", OriginalFilename: "logo.png"},
		{ID: "clip-1", WorkspaceID: "workspace-1", MimeType: "video/mp4", OriginalFilename: "clip.mp4"},
		{ID: "logo-other", WorkspaceID: "workspace-2", MimeType: "image/png", OriginalFilename: "theirs.png"},
	}
	_, err := h.db.NewInsert().Model(&media).Exec(ctx)
	require.NoError(t, err)

	save := &UpdateImageEditorBrandKitInput{}
	save.Body.WorkspaceID = "workspace-1"
	save.Body.Logos = []ImageEditorBrandLogo{
		{MediaID: "logo-1", Name: " Primary "},
		{MediaID: "logo-1", Name: "Duplicate"},
	}
	saved, err := h.updateBrandKit(ctx, save)
	require.NoError(t, err)
	require.Len(t, saved.Body.Logos, 1)
	require.Equal(t, "logo-1", saved.Body.Logos[0].MediaID)
	require.Equal(t, "Primary", saved.Body.Logos[0].Name)
	require.NotEmpty(t, saved.Body.Logos[0].ID)

	for _, mediaID := range []string{"clip-1", "logo-other"} {
		save.Body.Logos = []ImageEditorBrandLogo{{MediaID: mediaID}}
		_, err = h.updateBrandKit(ctx, save)
		require.Error(t, err, mediaID)
	}

	_, err = h.db.NewDelete().Model((*models.MediaAttachment)(nil)).Where("id = ?", "logo-1").Exec(ctx)
	require.NoError(t, err)
	loaded, err := h.getBrandKit(ctx, &GetImageEditorBrandKitInput{WorkspaceID: "workspace-1"})
	require.NoError(t, err)
	require.Empty(t, loaded.Body.Logos, "a deleted Media item must not stay in the kit")
}
