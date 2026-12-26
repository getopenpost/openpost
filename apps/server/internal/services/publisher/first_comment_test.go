package publisher

import (
	"context"
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/lifecycle"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

type firstCommentAdapter struct {
	fakePublisherAdapter
	comments   []string
	commentErr error
}

func (a *firstCommentAdapter) PostFirstComment(_ context.Context, _, _, postID, body string) (string, error) {
	a.comments = append(a.comments, postID+":"+body)
	if a.commentErr != nil {
		return "", a.commentErr
	}
	return "comment-id", nil
}

func TestFirstCommentDelivery(t *testing.T) {
	t.Parallel()
	youtube := "https://www.googleapis.com/auth/youtube https://www.googleapis.com/auth/youtube.upload"
	instagram := "instagram_basic instagram_content_publish instagram_manage_comments"
	for _, tc := range []struct {
		name, provider, profile, scopes string
		// The post went out in an earlier run that stopped before the comment.
		postIsLive bool
		commentErr error
		wantCode   string
		wantKind   string
	}{
		{name: "sent", provider: "youtube", profile: "youtube.short", scopes: youtube},
		{name: "sent after a retry", provider: "youtube", profile: "youtube.short", scopes: youtube, postIsLive: true},
		{name: "refused", provider: "instagram", profile: "instagram.reel", scopes: instagram, commentErr: &platform.HTTPError{StatusCode: 400, Code: "meta:first_comment_rejected:20:1772107"}, wantCode: "meta:first_comment_rejected:20:1772107", wantKind: FailureValidation},
		{name: "answer lost", provider: "instagram", profile: "instagram.reel", scopes: instagram, commentErr: context.DeadlineExceeded, wantKind: FailureNetwork},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			ctx := t.Context()
			adapter := &firstCommentAdapter{commentErr: tc.commentErr}
			srv := newProviderLifecycleTestServer(t, testdb.New(t), adapter, tc.provider, models.ContentProfileShortVideo, tc.scopes)
			storage := &fakePublisherStorage{body: "clip"}
			srv.service.SetStorage(storage)
			srv.service.SetPublicMediaURL("https://media.example")
			_, err := srv.db.NewUpdate().Model((*models.Rendition)(nil)).Set("output_profile = ?", tc.profile).Set("target_key = ?", tc.provider).Where("id = ?", "rendition-1").Exec(ctx)
			require.NoError(t, err)
			post := &models.RenditionSegment{ID: "post", RenditionID: "rendition-1", PublicationSegmentID: "source", Body: "Launch update", SettingsJSON: `{"first_comment":" More here "}`, Status: models.RenditionStatusReady}
			if tc.postIsLive {
				post.Status, post.ExternalID = models.RenditionStatusPublished, "external-post-id"
			}
			for _, row := range []any{
				&models.MediaAttachment{ID: "video", WorkspaceID: "ws-1", FileHash: "clip", FilePath: "media/clip.mp4", MimeType: "video/mp4", Size: 4, ProcessingStatus: "ready"},
				&models.PublicationSegment{ID: "source", PublicationID: "publication-1", Body: "Launch update"},
				post,
				&models.RenditionSegmentMedia{RenditionSegmentID: "post", MediaID: "video", Role: "attachment"},
			} {
				_, err := srv.db.NewInsert().Model(row).Exec(ctx)
				require.NoError(t, err)
			}
			require.NoError(t, srv.publishPublication(t))
			// A repeated job never sends the comment again, whatever became of it.
			require.NoError(t, srv.publishPublication(t))

			var rendition models.Rendition
			require.NoError(t, srv.db.NewSelect().Model(&rendition).Scan(ctx))
			require.Equal(t, models.RenditionStatusPublished, rendition.Status, "%s %s", rendition.ErrorKind, rendition.ErrorCode)
			require.Equal(t, "external-post-id", rendition.ExternalID)
			require.Empty(t, rendition.ErrorKind, "the post is fine even when its comment is not")
			if tc.postIsLive {
				require.Zero(t, adapter.publishCalls)
				require.Empty(t, storage.opened, "a live post does not need its video again")
			} else {
				require.Equal(t, 1, adapter.publishCalls)
				require.Len(t, adapter.lastRequest.Media, 1)
				require.NotContains(t, adapter.lastRequest.Settings, platform.FirstCommentSettingKey)
				var delivery models.ProviderDelivery
				require.NoError(t, srv.db.NewSelect().Model(&delivery).Scan(ctx))
				require.Equal(t, providerwrite.DeliveryLive, delivery.State)
				require.Equal(t, "external-post-id", delivery.ExternalID)
			}
			require.Equal(t, []string{"external-post-id:More here"}, adapter.comments)
			var publication models.Publication
			require.NoError(t, srv.db.NewSelect().Model(&publication).Scan(ctx))
			require.Equal(t, models.PublicationStatusPublished, publication.Status)

			var comment models.RenditionFirstComment
			require.NoError(t, srv.db.NewSelect().Model(&comment).Scan(ctx))
			require.Equal(t, "post", comment.RenditionSegmentID)
			var failures []string
			require.NoError(t, srv.db.NewSelect().Model((*models.PublicationLifecycleEvent)(nil)).Column("type").
				Where("status = ?", lifecycle.StatusFailed).Scan(ctx, &failures))
			if tc.commentErr == nil {
				require.Equal(t, models.RenditionStatusPublished, comment.Status)
				require.Equal(t, "comment-id", comment.ExternalID)
				require.Empty(t, failures)
				return
			}
			require.Equal(t, models.RenditionStatusFailed, comment.Status)
			require.NotEmpty(t, comment.ErrorMessage)
			require.Equal(t, tc.wantKind, comment.ErrorKind)
			if tc.wantCode != "" {
				require.Equal(t, tc.wantCode, comment.ErrorCode)
			}
			require.Equal(t, []string{lifecycle.EventModerationActionFailed}, failures)
		})
	}
}
