package publisher

import (
	"context"
	"strings"
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/stretchr/testify/require"
)

type fakeTikTokMetadataUploader struct {
	fakePublisherAdapter
	metadataCalls int
}

func (f *fakeTikTokMetadataUploader) UploadMediaWithMetadata(_ context.Context, _, _ string, _ platform.UploadMediaRequest) (string, error) {
	f.metadataCalls++
	return "v_inbox_file~v2.42", nil
}

func TestPublisherCachesTikTokVideoFileUploadAcrossRetriesAndReconciliation(t *testing.T) {
	t.Parallel()

	adapter := &fakeTikTokMetadataUploader{}
	srv := newMediaFixture(t, "tiktok", models.ContentProfileShortVideo, `{"content_posting_method":"UPLOAD"}`,
		models.MediaAttachment{ID: "video-1", FilePath: "uploads/video-1.mp4", MimeType: "video/mp4"})

	firstID, err := srv.upload(t, adapter)
	require.NoError(t, err)
	require.Equal(t, "v_inbox_file~v2.42", firstID)
	require.Equal(t, 1, adapter.metadataCalls)

	// Subsequent retry or reconciliation wake-up must reuse the persisted
	// publish_id instead of uploading the video to TikTok inbox again.
	secondID, err := srv.upload(t, adapter)
	require.NoError(t, err)
	require.Equal(t, "v_inbox_file~v2.42", secondID)
	require.Equal(t, 1, adapter.metadataCalls)
}

func TestPublisherUsesPublicMediaURLForTikTokPhotoUploadMode(t *testing.T) {
	t.Parallel()

	adapter := &fakeTikTokMetadataUploader{}
	srv := newMediaFixture(t, "tiktok", models.ContentProfileCarousel, `{"content_posting_method":"UPLOAD"}`,
		models.MediaAttachment{ID: "photo-1", FilePath: "uploads/photo-1.jpg", MimeType: "image/jpeg"})

	mediaURL, err := srv.upload(t, adapter)
	require.NoError(t, err)
	require.True(t, strings.HasPrefix(mediaURL, "https://media.example/media/photo-1.jpg"), "expected public media URL, got %q", mediaURL)
	require.Equal(t, 0, adapter.metadataCalls, "TikTok photo UPLOAD mode uses PULL_FROM_URL and must not call FILE_UPLOAD")
}
