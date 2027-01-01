package publisher

import (
	"context"
	"errors"
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

// refusingAdapter uploads a video that is live at once, loses the parts its
// network refuses, and can be interrupted after either step.
type refusingAdapter struct {
	fakePublisherAdapter
	uploadParts, publishParts []platform.PostPart
	stopUpload, stopPublish   bool
	uploads                   int
}

func (a *refusingAdapter) UploadMediaWithMetadata(context.Context, string, string, platform.UploadMediaRequest) (string, error) {
	return "", errors.New("the resumable upload must be used")
}

func (a *refusingAdapter) UploadMediaResumable(_ context.Context, _, _ string, _ platform.UploadMediaRequest, state platform.ResumableMediaUploadState, checkpoint platform.MediaUploadCheckpoint) (string, error) {
	if state.ProviderMediaID != "" {
		return state.ProviderMediaID, nil
	}
	a.uploads++
	state.ProviderMediaID = "video-1"
	state.Status = platform.MediaUploadUploaded
	state.RetryClassification = platform.MediaRetryReconcile
	state.RefusedParts = a.uploadParts
	if err := checkpoint(state); err != nil {
		return "", err
	}
	if a.stopUpload {
		a.stopUpload = false
		return "", &platform.MediaUploadError{RetryClassification: platform.MediaRetryReconcile, Err: errors.New("connection lost")}
	}
	return state.ProviderMediaID, nil
}

func (a *refusingAdapter) Publish(_ context.Context, _, _ string, req *platform.PublishRequest) (platform.PublishResult, error) {
	a.publishCalls++
	if err := req.BeginWrite(platform.PublishResult{ProviderState: "fake_publish", RetrySafety: platform.PublishRetryNever}); err != nil {
		return platform.PublishResult{}, err
	}
	result := platform.AcceptedPublishResult("video-1")
	result.RefusedParts = a.publishParts
	if err := req.Checkpoint(result); err != nil {
		return result, err
	}
	if a.stopPublish {
		a.stopPublish = false
		panic("worker stopped")
	}
	return result, nil
}

func TestPublishedPostKeepsItsRefusedParts(t *testing.T) {
	t.Parallel()
	thumbnail, limit := []platform.PostPart{platform.PartThumbnail}, []platform.PostPart{platform.PartReplyLimit}
	for _, tc := range []struct {
		name    string
		adapter refusingAdapter
		want    []string
	}{
		{"ordinary post", refusingAdapter{}, nil},
		{"refused upload part", refusingAdapter{uploadParts: thumbnail}, []string{"thumbnail"}},
		{"connection lost after the upload", refusingAdapter{uploadParts: thumbnail, stopUpload: true}, []string{"thumbnail"}},
		{"refused post part", refusingAdapter{publishParts: limit}, []string{"reply_limit"}},
		{"worker stopped after the acceptance", refusingAdapter{publishParts: limit, stopPublish: true}, []string{"reply_limit"}},
		{"both", refusingAdapter{uploadParts: thumbnail, publishParts: limit, stopPublish: true}, []string{"reply_limit", "thumbnail"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			ctx := t.Context()
			adapter := tc.adapter
			stops := adapter.stopUpload || adapter.stopPublish
			srv := newProviderLifecycleTestServer(t, testdb.New(t), &adapter, "x", models.ContentProfileShortVideo, "")
			srv.service.SetStorage(&fakePublisherStorage{body: "clip"})
			for _, row := range []any{
				&models.MediaAttachment{ID: "video", WorkspaceID: "ws-1", FileHash: "clip", FilePath: "clip.mp4", MimeType: "video/mp4", Size: 4, ProcessingStatus: "ready"},
				&models.RenditionMedia{RenditionID: "rendition-1", MediaID: "video"},
			} {
				_, err := srv.db.NewInsert().Model(row).Exec(ctx)
				require.NoError(t, err)
			}
			_, err := srv.db.NewUpdate().Model((*models.Rendition)(nil)).Set("output_profile = 'x.post'").Set("target_key = 'x'").Where("id = 'rendition-1'").Exec(ctx)
			require.NoError(t, err)
			if stops {
				require.Error(t, srv.publishPublication(t))
			}
			require.NoError(t, srv.publishPublication(t))

			var rendition models.Rendition
			require.NoError(t, srv.db.NewSelect().Model(&rendition).Scan(ctx))
			require.Equal(t, models.RenditionStatusPublished, rendition.Status)
			require.ElementsMatch(t, tc.want, rendition.RefusedParts)
			require.Equal(t, 1, adapter.uploads)
			require.Equal(t, 1, adapter.publishCalls)
		})
	}
}
