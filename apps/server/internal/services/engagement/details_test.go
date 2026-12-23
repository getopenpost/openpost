package engagement

import (
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

func TestEngagementDetailShowsTheThreadAndThePostPicture(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := admissionTestService(t)
	now := time.Now().UTC().Truncate(time.Second)
	reply := func(id, parent string, minutes int) *models.EngagementItem {
		return &models.EngagementItem{ID: id, WorkspaceID: "w", RenditionID: "r", SocialAccountID: "a", Platform: "bluesky", RemoteID: "remote-" + id, ParentRemoteID: parent, Body: id, LastSeenAt: now, RemoteCreatedAt: now.Add(time.Duration(minutes) * time.Minute)}
	}
	for _, row := range []any{
		reply("second", "comment", 2),
		reply("first", "comment", 1),
		reply("nested", "remote-first", 3),
		&models.MediaAttachment{ID: "shared", WorkspaceID: "w", FilePath: "shared.jpg", MimeType: "image/jpeg", FileHash: "shared", ThumbnailsJSON: `{"sm":"sm.jpg"}`},
		&models.MediaAttachment{ID: "own", WorkspaceID: "w", FilePath: "own.mp4", MimeType: "video/mp4", FileHash: "own", ThumbnailObjectKey: "own-poster"},
		&models.PublicationSegment{ID: "ps", PublicationID: "p"},
		&models.PublicationSegmentMedia{SegmentID: "ps", MediaID: "shared"},
	} {
		_, err := s.db.NewInsert().Model(row).Exec(ctx)
		require.NoError(t, err)
	}
	ids := func(items []models.EngagementItem) []string {
		result := make([]string, 0, len(items))
		for _, item := range items {
			result = append(result, item.ID)
		}
		return result
	}
	detail, err := s.GetEngagement(ctx, Actor{UserID: "u"}, "w", "c")
	require.NoError(t, err)
	require.Equal(t, []string{"first", "second"}, ids(detail.Replies))
	require.Empty(t, detail.Parents)
	require.Equal(t, "/media/shared/thumb/sm", detail.Item.PublicationThumbnailURL)

	// An account version with its own media shows that picture instead.
	for _, row := range []any{
		&models.RenditionSegment{ID: "rs", RenditionID: "r", PublicationSegmentID: "ps"},
		&models.RenditionSegmentMedia{RenditionSegmentID: "rs", MediaID: "own"},
	} {
		_, err := s.db.NewInsert().Model(row).Exec(ctx)
		require.NoError(t, err)
	}
	detail, err = s.GetEngagement(ctx, Actor{UserID: "u"}, "w", "nested")
	require.NoError(t, err)
	require.Equal(t, []string{"first", "c"}, ids(detail.Parents))
	require.Empty(t, detail.Replies)
	require.Equal(t, "/media/own/poster", detail.Item.PublicationThumbnailURL)
}
