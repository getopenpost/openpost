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

func (a *firstCommentAdapter) Publish(ctx context.Context, token, account string, req *platform.PublishRequest) (platform.PublishResult, error) {
	if req.ReplyToID != "" {
		if a.commentErr != nil {
			return platform.PublishResult{}, &platform.HTTPError{StatusCode: 400, Code: "meta:nonexistent"}
		}
		return (&platform.YouTubeAdapter{}).Publish(ctx, token, account, req)
	}
	return a.fakePublisherAdapter.Publish(ctx, token, account, req)
}

func (a *firstCommentAdapter) PostFirstComment(_ context.Context, _, _, postID, body string) (string, error) {
	a.comments = append(a.comments, postID+":"+body)
	if a.commentErr != nil {
		return "", a.commentErr
	}
	return "comment-id", nil
}

func TestComposerFirstCommentDelivery(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		provider, profile, scopes string
		retry                     bool
		commentErr                error
	}{
		{"youtube", "youtube.short", "https://www.googleapis.com/auth/youtube https://www.googleapis.com/auth/youtube.upload", false, nil},
		{"youtube", "youtube.short", "https://www.googleapis.com/auth/youtube https://www.googleapis.com/auth/youtube.upload", true, nil},
		{"instagram", "instagram.reel", "instagram_basic instagram_content_publish instagram_manage_comments", false, &platform.HTTPError{StatusCode: 400, Code: "meta:first_comment_rejected:20:1772107"}},
		{"instagram", "instagram.reel", "instagram_basic instagram_content_publish instagram_manage_comments", false, context.DeadlineExceeded},
	} {
		name := tc.provider
		if tc.retry {
			name += "/retry"
		} else if tc.commentErr == context.DeadlineExceeded {
			name += "/comment_timeout"
		}
		t.Run(name, func(t *testing.T) {
			ctx := t.Context()
			adapter := &firstCommentAdapter{commentErr: tc.commentErr}
			srv := newProviderLifecycleTestServer(t, testdb.New(t), adapter, tc.provider, models.ContentProfileShortVideo, tc.scopes)
			storage := &fakePublisherStorage{body: "clip"}
			srv.service.SetStorage(storage)
			srv.service.SetPublicMediaURL("https://media.example")
			_, err := srv.db.NewUpdate().Model((*models.Rendition)(nil)).Set("output_profile = ?", tc.profile).Set("target_key = ?", tc.provider).Where("id = ?", "rendition-1").Exec(ctx)
			require.NoError(t, err)
			for _, row := range []any{
				&models.MediaAttachment{ID: "video", WorkspaceID: "ws-1", FileHash: "clip", FilePath: "media/clip.mp4", MimeType: "video/mp4", Size: 4, ProcessingStatus: "ready"},
				&models.PublicationSegment{ID: "source", PublicationID: "publication-1", Body: "Launch update"},
				&models.RenditionSegment{ID: "a-root", RenditionID: "rendition-1", PublicationSegmentID: "source", Body: "Launch update", Status: models.RenditionStatusReady},
				&models.RenditionSegmentMedia{RenditionSegmentID: "a-root", MediaID: "video", Role: "attachment"},
				&models.RenditionSegment{ID: "b-followup", RenditionID: "rendition-1", PublicationSegmentID: "source", Position: 1, Body: "More here", BodyOverride: new("More here"), Status: models.RenditionStatusReady},
			} {
				_, err := srv.db.NewInsert().Model(row).Exec(ctx)
				require.NoError(t, err)
			}
			wantPublishes := 1
			if tc.retry {
				seedRejectedFollowUp(t, srv)
				wantPublishes = 0
			}
			require.NoError(t, srv.publishPublication(t))
			if tc.commentErr == context.DeadlineExceeded {
				// A repeated job must not resend a comment whose response was lost.
				require.NoError(t, srv.publishPublication(t))
			}
			var rendition models.Rendition
			require.NoError(t, srv.db.NewSelect().Model(&rendition).Scan(ctx))
			require.Equal(t, wantPublishes, adapter.publishCalls, rendition.ErrorMessage)
			if tc.retry {
				require.Empty(t, storage.opened, "retry must not read the video again")
			} else {
				require.Len(t, adapter.lastRequest.Media, 1)
				require.Equal(t, "video", adapter.lastRequest.Media[0].ID)
			}
			require.Equal(t, models.RenditionStatusPublished, rendition.Status, "%s %s", rendition.ErrorKind, rendition.ErrorCode)
			require.Equal(t, "external-post-id", rendition.ExternalID)
			require.Equal(t, []string{"external-post-id:More here"}, adapter.comments)
			var publication models.Publication
			require.NoError(t, srv.db.NewSelect().Model(&publication).Scan(ctx))
			require.Equal(t, models.PublicationStatusPublished, publication.Status)
			var delivery models.ProviderDelivery
			require.NoError(t, srv.db.NewSelect().Model(&delivery).Scan(ctx))
			require.Equal(t, providerwrite.DeliveryLive, delivery.State)
			require.Equal(t, "external-post-id", delivery.ExternalID)
			segments := loadSegments(t, srv)
			if tc.commentErr != nil {
				require.Equal(t, models.RenditionStatusPublished, segments[0].Status)
				require.Equal(t, "external-post-id", segments[0].ExternalID)
				require.Empty(t, rendition.ErrorKind)
				require.Equal(t, models.RenditionStatusFailed, segments[1].Status)
				require.False(t, segments[1].ErrorRetryable)
				require.Zero(t, segments[1].ErrorRetryAt)
				if tc.commentErr == context.DeadlineExceeded {
					require.Equal(t, FailureNetwork, segments[1].ErrorKind)
				} else {
					require.Equal(t, "meta:first_comment_rejected:20:1772107", segments[1].ErrorCode)
				}
				var failures []string
				require.NoError(t, srv.db.NewSelect().Model((*models.PublicationLifecycleEvent)(nil)).Column("type").
					Where("status = ?", lifecycle.StatusFailed).Scan(ctx, &failures))
				require.Equal(t, []string{lifecycle.EventModerationActionFailed}, failures)
			} else {
				require.Equal(t, models.RenditionStatusPublished, segments[1].Status)
				require.Equal(t, "comment-id", segments[1].ExternalID)
			}
		})
	}
}

// Earlier versions committed a successful root receipt, then replaced the
// current delivery with the rejection of a second publish for the comment.
func seedRejectedFollowUp(t *testing.T, srv *publisherLifecycleTestServer) {
	t.Helper()
	ctx, _ := srv.authorizedPublicationJob(t)
	var auth models.PublicationAuthorization
	require.NoError(t, srv.db.NewSelect().Model(&auth).Scan(ctx))
	for _, id := range []string{"a-root", "b-followup"} {
		input := providerwrite.Input{
			OperationID: "authorization:" + auth.ID + ":" + id + ":publish",
			Operation:   "publish", AuthorizationID: auth.ID, JobID: srv.jobID,
			WorkspaceID: "ws-1", PublicationID: auth.PublicationID, RenditionID: auth.RenditionID,
			SocialAccountID: auth.SocialAccountID, TargetKey: auth.TargetKey,
			Provider: "youtube", PayloadFingerprint: "sha256:test",
		}
		_, err := providerwrite.New(srv.db).Execute(ctx, input, func(_ context.Context, c *providerwrite.Control) (platform.PublishResult, error) {
			if id == "b-followup" {
				return (&platform.YouTubeAdapter{}).Publish(ctx, "", "", &platform.PublishRequest{ReplyToID: "external-post-id"})
			}
			require.NoError(t, c.Begin(platform.PublishResult{RetrySafety: platform.PublishRetryNever}))
			return platform.AcceptedPublishResult("external-post-id"), nil
		}, nil)
		if id == "b-followup" {
			require.ErrorContains(t, err, "thread replies")
		} else {
			require.NoError(t, err)
		}
	}
	_, err := srv.db.NewUpdate().Model((*models.RenditionSegment)(nil)).Set("status = 'published', external_id = 'external-post-id'").Where("id = 'a-root'").Exec(ctx)
	require.NoError(t, err)
	var d models.ProviderDelivery
	require.NoError(t, srv.db.NewSelect().Model(&d).Scan(ctx))
	require.Equal(t, providerwrite.DeliveryRejected, d.State)
}
