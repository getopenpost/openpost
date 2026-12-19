package publisher

import (
	"context"
	"io"
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

type facebookCoverAdapter struct {
	fakePublisherAdapter
	calls          int
	videoID, image string
}

func (f *facebookCoverAdapter) SetVideoThumbnail(_ context.Context, _, videoID, _ string, source io.Reader) error {
	f.calls++
	f.videoID = videoID
	image, err := io.ReadAll(source)
	if err != nil {
		return err
	}
	f.image = string(image)
	if f.calls == 1 {
		return platform.ErrFacebookVideoProcessing
	}
	return nil
}

func TestFacebookThumbnailJob(t *testing.T) {
	ctx := t.Context()
	adapter := &facebookCoverAdapter{fakePublisherAdapter: fakePublisherAdapter{externalID: "fb-video"}}
	srv := newProviderLifecycleTestServer(t, testdb.New(t), adapter, "facebook", models.ContentProfileShortVideo, "pages_manage_posts pages_read_engagement pages_manage_engagement pages_read_user_content pages_show_list")
	srv.service.SetStorage(&fakePublisherStorage{body: "episode image"})
	srv.service.SetPublicMediaURL("https://media.example")
	for _, row := range []any{
		&models.MediaAttachment{ID: "video", WorkspaceID: "ws-1", MimeType: "video/mp4", FilePath: "clip.mp4", FileHash: "video"},
		&models.MediaAttachment{ID: "cover", WorkspaceID: "ws-1", MimeType: "image/jpeg", FilePath: "cover.jpg", FileHash: "cover"},
		&models.PublicationSegment{ID: "source", PublicationID: "publication-1", Body: "Launch update"},
		&models.RenditionSegment{ID: "output", RenditionID: "rendition-1", PublicationSegmentID: "source", Body: "Launch update", Status: models.RenditionStatusReady},
		&models.RenditionSegmentMedia{RenditionSegmentID: "output", MediaID: "video", Role: "attachment"},
	} {
		_, err := srv.db.NewInsert().Model(row).Exec(ctx)
		require.NoError(t, err)
	}
	_, err := srv.db.NewUpdate().Model((*models.Rendition)(nil)).Set("output_profile = ?", "facebook.reel").Set("target_key = ?", "facebook").Set("settings_json = ?", `{"thumbnail_media_id":"cover"}`).Where("id = ?", "rendition-1").Exec(ctx)
	require.NoError(t, err)
	require.NoError(t, srv.publishPublication(t))
	require.Equal(t, 1, adapter.publishCalls, "%+v", srv.lifecycleEvents(t))
	require.Zero(t, adapter.calls)
	var job models.Job
	require.NoError(t, srv.db.NewSelect().Model(&job).Where("type = ?", "facebook_thumbnail").Scan(ctx))
	require.Equal(t, 5, job.MaxAttempts)
	require.ErrorIs(t, srv.service.HandleFacebookThumbnailJob(ctx, job.Payload), platform.ErrFacebookVideoProcessing)
	require.NoError(t, srv.service.HandleFacebookThumbnailJob(ctx, job.Payload))
	require.Equal(t, 2, adapter.calls)
	require.Equal(t, "fb-video", adapter.videoID)
	require.Equal(t, "episode image", adapter.image)
	require.Equal(t, 1, adapter.publishCalls)
	var rendition models.Rendition
	require.NoError(t, srv.db.NewSelect().Model(&rendition).Where("id = ?", "rendition-1").Scan(ctx))
	require.Equal(t, models.RenditionStatusPublished, rendition.Status)
	// An old job may not apply a different asset if the authorized selection changes.
	_, err = srv.db.NewUpdate().Model(&rendition).Set("settings_json = ?", `{"thumbnail_media_id":"other-cover"}`).WherePK().Exec(ctx)
	require.NoError(t, err)
	require.Error(t, srv.service.HandleFacebookThumbnailJob(ctx, job.Payload))
	require.Equal(t, 2, adapter.calls)
}
