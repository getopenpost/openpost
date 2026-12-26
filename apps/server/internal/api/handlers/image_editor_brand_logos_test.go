package handlers

import (
	"context"
	"testing"
	"time"

	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

func TestImageEditorBrandKitKeepsWorkspaceImageLogos(t *testing.T) {
	t.Parallel()
	h, ctx := newImageEditorHandlerTest(t)
	seedFKWorkspace(t, h.db, "workspace-2", "", "user-1")
	media := []models.MediaAttachment{
		{ID: "logo-1", WorkspaceID: "workspace-1", FileHash: "logo-1", MimeType: "image/png", OriginalFilename: "logo.png"},
		{ID: "clip-1", WorkspaceID: "workspace-1", FileHash: "clip-1", MimeType: "video/mp4", OriginalFilename: "clip.mp4"},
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

func TestImageEditorBrandKitKeepsUnchangedFontsLicenseAcknowledgement(t *testing.T) {
	t.Parallel()
	h, user1Ctx := newImageEditorHandlerTest(t)
	_, err := h.db.NewInsert().Model(&models.User{ID: "user-2", Email: "editor@example.com", DisplayName: "Editor"}).Exec(user1Ctx)
	require.NoError(t, err)
	_, err = h.db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "workspace-1", UserID: "user-2", Role: models.WorkspaceRoleAdmin}).Exec(user1Ctx)
	require.NoError(t, err)
	user2Ctx := context.WithValue(context.Background(), middleware.UserIDKey, "user-2")

	fonts := []models.MediaAttachment{
		{ID: "font-1", WorkspaceID: "workspace-1", FileHash: "font-1", MimeType: "font/woff2", OriginalFilename: "inter.woff2"},
		{ID: "font-2", WorkspaceID: "workspace-1", FileHash: "font-2", MimeType: "font/woff2", OriginalFilename: "mono.woff2"},
	}
	_, err = h.db.NewInsert().Model(&fonts).Exec(user1Ctx)
	require.NoError(t, err)

	// User 1 adds font-1 and acknowledges its license.
	save := &UpdateImageEditorBrandKitInput{}
	save.Body.WorkspaceID = "workspace-1"
	save.Body.Fonts = []ImageEditorBrandFont{
		{MediaID: "font-1", Family: "Inter", Weight: 400, Style: "normal", LicenseAcknowledged: true},
	}
	first, err := h.updateBrandKit(user1Ctx, save)
	require.NoError(t, err)
	require.Len(t, first.Body.Fonts, 1)
	font1ID := first.Body.Fonts[0].ID

	// Pin the original acknowledgement and creation timestamps in the past so any overwrite is obvious.
	originalAckAt := time.Date(2026, time.January, 15, 9, 30, 0, 0, time.UTC)
	_, err = h.db.NewUpdate().Model((*models.BrandFont)(nil)).
		Set("license_acknowledged_at = ?", originalAckAt).
		Set("created_at = ?", originalAckAt).
		Where("id = ?", font1ID).
		Exec(user1Ctx)
	require.NoError(t, err)

	// User 2 saves the brand kit, keeping font-1 untouched and adding font-2.
	save2 := &UpdateImageEditorBrandKitInput{}
	save2.Body.WorkspaceID = "workspace-1"
	save2.Body.Name = "Updated brand"
	save2.Body.Fonts = []ImageEditorBrandFont{
		{ID: font1ID, MediaID: "font-1", Family: "Inter", Weight: 400, Style: "normal", LicenseAcknowledged: true},
		{MediaID: "font-2", Family: "Mono", Weight: 400, Style: "normal", LicenseAcknowledged: true},
	}
	second, err := h.updateBrandKit(user2Ctx, save2)
	require.NoError(t, err)
	require.Len(t, second.Body.Fonts, 2)

	var stored []models.BrandFont
	require.NoError(t, h.db.NewSelect().Model(&stored).Where("brand_kit_id = ?", second.Body.ID).Order("media_id ASC").Scan(user1Ctx))
	require.Len(t, stored, 2)
	require.Equal(t, font1ID, stored[0].ID, "unchanged font row ID must stay intact")
	require.Equal(t, "user-1", stored[0].LicenseAcknowledgedBy, "unchanged font must keep original acknowledger")
	require.True(t, originalAckAt.Equal(stored[0].LicenseAcknowledgedAt), "unchanged font must keep original acknowledgement timestamp")
	require.True(t, originalAckAt.Equal(stored[0].CreatedAt), "unchanged font must keep original created_at")
	require.Equal(t, "user-2", stored[1].LicenseAcknowledgedBy, "newly added font records the acknowledging user")
	require.True(t, stored[1].LicenseAcknowledgedAt.After(originalAckAt))

	// Two fonts can trade names in one save.
	swap := &UpdateImageEditorBrandKitInput{}
	swap.Body.WorkspaceID = "workspace-1"
	swap.Body.Fonts = []ImageEditorBrandFont{
		{MediaID: "font-1", Family: "Mono", Weight: 400, Style: "normal", LicenseAcknowledged: true},
		{MediaID: "font-2", Family: "Inter", Weight: 400, Style: "normal", LicenseAcknowledged: true},
	}
	swapped, err := h.updateBrandKit(user2Ctx, swap)
	require.NoError(t, err)
	families := map[string]string{}
	for _, font := range swapped.Body.Fonts {
		families[font.MediaID] = font.Family
	}
	require.Equal(t, map[string]string{"font-1": "Mono", "font-2": "Inter"}, families)

	swap.Body.Fonts = swap.Body.Fonts[:1]
	trimmed, err := h.updateBrandKit(user2Ctx, swap)
	require.NoError(t, err)
	require.Len(t, trimmed.Body.Fonts, 1)
}
