package handlers

import (
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func TestPublicationListAndDetailKeepLegacyAttachmentMetadata(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	seedPublicationAuthorizationHandlerFixture(t, db)
	ctx := t.Context()
	_, err := db.NewInsert().Model(&[]models.MediaAttachment{
		{
			ID: "video", WorkspaceID: "workspace-1", FilePath: "clip.mp4", FileHash: "video",
			MimeType: "video/mp4", Size: 12345, OriginalFilename: "clip.mp4", Width: 1920, Height: 1080,
			DurationMS: 7600, FrameRate: 30, AspectRatio: "16:9", DominantType: "video",
			ThumbnailObjectKey: "poster.jpg", AltText: "Library caption", AnalysisStatus: "ready",
			PublicURLCheckedAt: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC), PublicURLStatus: 403, PublicURLError: "Forbidden",
		},
		{ID: "card", WorkspaceID: "workspace-1", FilePath: "card.png", FileHash: "card", MimeType: "image/png"},
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&[]models.RenditionMedia{
		{RenditionID: "rendition-1", MediaID: "video", Role: "attachment", DisplayOrder: 1, ThumbnailTimestampMS: 200},
		{RenditionID: "rendition-1", MediaID: "card", Role: "text_card"},
	}).Exec(ctx)
	require.NoError(t, err)

	h := &PublicationHandler{db: db}
	page, err := h.listPublicationsPage(ctx, &ListPublicationsInput{WorkspaceID: "workspace-1"}, "")
	require.NoError(t, err)
	require.Len(t, page.Body, 1)
	detail, err := h.loadPublicationResponse(ctx, "publication-1", "user-1")
	require.NoError(t, err)
	require.Equal(t, page.Body[0], detail)
	require.Equal(t, []MediaSummary{{
		ID: "video", URL: "/media/video", MimeType: "video/mp4", Size: 12345, OriginalFilename: "clip.mp4",
		Width: 1920, Height: 1080, DurationMS: 7600, FrameRate: 30, AspectRatio: "16:9", DominantType: "video",
		PosterThumbnailURL: "/media/video/poster", AltText: "Library caption", AnalysisStatus: "ready",
		PublicURLCheckedAt: "2026-01-01T00:00:00Z", PublicURLStatus: 403, PublicURLError: "Forbidden",
		Role: "attachment", DisplayOrder: 1, ThumbnailTimestampMS: 200,
	}}, detail.Media)
	require.Len(t, detail.Segments, 1)
	require.Equal(t, detail.Media, detail.Segments[0].Media)
	require.Len(t, detail.Renditions, 1)
	require.Equal(t, detail.Media, detail.Renditions[0].Media)
}
