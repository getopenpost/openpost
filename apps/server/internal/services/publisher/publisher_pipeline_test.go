package publisher

import (
	"cmp"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/openpost/backend/internal/deliveryfailure"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/medialifecycle"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/services/publicationauth"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func TestMediaDeliveryRejectsMalformedPersistedSettingsBeforeProviderAccess(t *testing.T) {
	service := &Service{}
	target := &mediaUploadTarget{
		account:   &models.SocialAccount{Platform: "tiktok"},
		rendition: &models.Rendition{Profile: models.ContentProfileCarousel, SettingsJSON: "[]"},
	}
	mediaID, err := service.platformMediaID(t.Context(), target, models.MediaAttachment{MimeType: "image/png"})
	require.ErrorContains(t, err, "rendition upload settings")
	require.Empty(t, mediaID)
}

func TestMediaAttachedOnlyToASegmentBelongsToItsRendition(t *testing.T) {
	t.Parallel()
	srv := newMediaFixture(t, "youtube", "video", "{}", models.MediaAttachment{ID: "attached", MimeType: "video/mp4", FilePath: "media/attached"})
	ctx := t.Context()
	// Generated text cards are attached to rendition segments only.
	for _, media := range []models.MediaAttachment{
		{ID: "text-card", FileHash: "hash-text-card", WorkspaceID: "ws-1", MimeType: "image/png", FilePath: "media/text-card"},
		{ID: "unattached", FileHash: "hash-unattached", WorkspaceID: "ws-1", MimeType: "image/png", FilePath: "media/unattached"},
	} {
		_, err := srv.db.NewInsert().Model(&media).Exec(ctx)
		require.NoError(t, err)
	}
	_, err := srv.db.NewInsert().Model(&models.RenditionSegment{ID: "segment-1", RenditionID: srv.rendition.ID, PublicationSegmentID: "source-1"}).Exec(ctx)
	require.NoError(t, err)
	_, err = srv.db.NewInsert().Model(&models.RenditionSegmentMedia{RenditionSegmentID: "segment-1", MediaID: "text-card", Role: "attachment"}).Exec(ctx)
	require.NoError(t, err)

	for _, mediaID := range []string{"attached", "text-card"} {
		require.NoError(t, srv.service.validateRenditionMediaDeliveryOwner(ctx, &srv.publication, &srv.rendition, &srv.account, models.MediaAttachment{ID: mediaID}), mediaID)
	}
	err = srv.service.validateRenditionMediaDeliveryOwner(ctx, &srv.publication, &srv.rendition, &srv.account, models.MediaAttachment{ID: "unattached"})
	require.ErrorContains(t, err, "media unattached does not belong to rendition rendition-1")
}

func TestUploadSettingMediaIsScopedToThePublicationWorkspace(t *testing.T) {
	t.Parallel()
	srv := newMediaFixture(t, "youtube", "video", "{}", models.MediaAttachment{ID: "video", MimeType: "video/mp4", FilePath: "media/video"})
	ctx := t.Context()
	for _, media := range []models.MediaAttachment{
		{ID: "own-thumbnail", FileHash: "hash-own-thumbnail", WorkspaceID: "ws-1", MimeType: "image/png", FilePath: "media/own-thumbnail"},
		{ID: "foreign-thumbnail", FileHash: "hash-foreign-thumbnail", WorkspaceID: "ws-2", MimeType: "image/png", FilePath: "media/foreign-thumbnail"},
		{ID: "foreign-caption", FileHash: "hash-foreign-caption", WorkspaceID: "ws-2", MimeType: "text/vtt", FilePath: "media/foreign-caption"},
	} {
		_, err := srv.db.NewInsert().Model(&media).Exec(ctx)
		require.NoError(t, err)
	}

	req, closeReaders, err := srv.service.renditionUploadRequest(ctx, "ws-1", &srv.rendition, srv.media, map[string]any{"thumbnail_media_id": "own-thumbnail"}, false)
	require.NoError(t, err)
	closeReaders()
	require.NotNil(t, req.ThumbnailReader)

	for _, settings := range []map[string]any{
		{"thumbnail_media_id": "foreign-thumbnail"},
		{"cover_media_id": "foreign-thumbnail"},
		{"caption_media_id": "foreign-caption"},
		{"caption_tracks": []any{map[string]any{"media_id": "foreign-caption", "language_code": "fr"}}},
	} {
		_, _, err := srv.service.renditionUploadRequest(ctx, "ws-1", &srv.rendition, srv.media, settings, false)
		require.ErrorContains(t, err, "loading", "%v must not read another workspace's media", settings)
	}
	require.NotContains(t, srv.storage.opened, "foreign-thumbnail")
	require.NotContains(t, srv.storage.opened, "foreign-caption")
}

func TestYouTubeCaptionFilesSurviveMediaCleanupAndRetry(t *testing.T) {
	ctx := t.Context()
	fixture := newMediaFixture(t, "youtube", "video", `{"caption_tracks":[{"media_id":"track-a","language_code":"en"},{"media_id":"track-b","language_code":"es"}]}`, models.MediaAttachment{ID: "video", FilePath: "clip.mp4", MimeType: "video/mp4"})
	for _, id := range []string{"track-a", "track-b"} {
		_, err := fixture.db.NewInsert().Model(&models.MediaAttachment{
			ID: id, FileHash: "hash-" + id, FilePath: id + ".vtt", MimeType: "text/vtt", Size: 12, WorkspaceID: "ws-1",
			RetentionClass: medialifecycle.RetentionTemporary, TrashedAt: time.Now(), TrashReason: medialifecycle.TrashReasonExpired,
		}).Exec(ctx)
		require.NoError(t, err)
	}
	err := fixture.db.RunInTx(ctx, &sql.TxOptions{}, func(ctx context.Context, tx bun.Tx) error {
		return medialifecycle.KeepPublicationMedia(ctx, tx, &fixture.publication)
	})
	require.NoError(t, err)
	count, err := fixture.db.NewSelect().Model((*models.MediaAttachment)(nil)).Where("trashed_at IS NULL AND mime_type = ?", "text/vtt").Count(ctx)
	require.NoError(t, err)
	require.Equal(t, int64(2), count)
	adapter := &fakeResumablePublisherAdapter{}
	_, err = fixture.upload(t, adapter)
	require.ErrorContains(t, err, "simulated worker interruption")
	_, err = fixture.upload(t, adapter)
	require.NoError(t, err)
	var ids []string
	require.NoError(t, fixture.db.NewSelect().Table("rendition_media_delivery_relations").Column("related_media_id").Order("role").Scan(ctx, &ids))
	require.Equal(t, []string{"track-a", "track-b"}, ids)
	_, err = fixture.upload(t, adapter)
	require.NoError(t, err)
	require.Equal(t, 2, adapter.uploadCalls)
}

func TestLaterSegmentValidationFailsBeforeTheFirstSegmentPublishes(t *testing.T) {
	t.Parallel()
	adapter := &resolvingFakeAdapter{resolved: map[string]string{}}
	srv := newTaggedUsersTestServer(t, adapter)
	ctx := t.Context()
	// The second output tags a handle X cannot resolve.
	insertTaggedUsersSegmentFixture(t, srv, "source-second", "output-second", "media-second", `{"tagged_users":"@ghost"}`)
	_, err := srv.db.NewUpdate().Model((*models.PublicationSegment)(nil)).Set("position = 1").Where("id = ?", "source-second").Exec(ctx)
	require.NoError(t, err)
	_, err = srv.db.NewUpdate().Model((*models.RenditionSegment)(nil)).Set("position = 1").Where("id = ?", "output-second").Exec(ctx)
	require.NoError(t, err)
	_, err = srv.db.NewInsert().Model(&models.PublicationSegment{ID: "source-first", PublicationID: "publication-1", Position: 0, Body: "First", SettingsJSON: "{}"}).Exec(ctx)
	require.NoError(t, err)
	_, err = srv.db.NewInsert().Model(&models.RenditionSegment{ID: "output-first", RenditionID: "rendition-1", PublicationSegmentID: "source-first", Position: 0, Body: "First", SettingsJSON: "{}", Status: models.RenditionStatusReady}).Exec(ctx)
	require.NoError(t, err)

	// The destination fails terminally, so the job itself completes.
	require.NoError(t, srv.publishPublication(t))

	require.Zero(t, adapter.publishCalls, "no output may be sent while a later output is invalid")
	var segments []models.RenditionSegment
	require.NoError(t, srv.db.NewSelect().Model(&segments).Order("position ASC").Scan(ctx))
	require.Len(t, segments, 2)
	require.NotEqual(t, models.RenditionStatusPublished, segments[0].Status)
	require.Equal(t, models.RenditionStatusFailed, segments[1].Status)
}

func TestJobRetryMetadataOnlyChangesTheJobsRendition(t *testing.T) {
	t.Parallel()
	srv := newPublisherLifecycleTestServer(t, &fakePublisherAdapter{})
	ctx := t.Context()
	seedFailedRetryableRenditions(t, srv)
	retryAt := time.Now().UTC().Add(time.Hour).Truncate(time.Second)

	require.NoError(t, srv.service.UpdateJobRetryAt(ctx, srv.db, "job-1", "publish_publication", `{"publication_id":"publication-1","rendition_id":"rendition-1"}`, retryAt))

	for _, segment := range loadSegments(t, srv) {
		if segment.RenditionID == "rendition-1" {
			require.True(t, segment.ErrorRetryAt.Equal(retryAt), segment.ID)
		} else {
			require.True(t, segment.ErrorRetryAt.IsZero(), "sibling rendition segment %s must keep its retry time", segment.ID)
		}
	}
}

func TestEndedJobStopsAdvertisingRetries(t *testing.T) {
	t.Parallel()
	srv := newPublisherLifecycleTestServer(t, &fakePublisherAdapter{})
	ctx := t.Context()
	seedFailedRetryableRenditions(t, srv)
	srv.authorize(t, "job-1", "rendition-1")
	for _, model := range []any{(*models.Rendition)(nil), (*models.RenditionSegment)(nil)} {
		_, err := srv.db.NewUpdate().Model(model).
			Set("error_retry_at = ?", time.Now().UTC()).Set("error_kind = ?", FailureNetwork).Set("error_message = 'OpenPost will try again.'").
			Where("1 = 1").Exec(ctx)
		require.NoError(t, err)
	}

	require.NoError(t, srv.service.SettleEndedJob(ctx, srv.db, "job-1", "publish_publication", `{"publication_id":"publication-1"}`, context.DeadlineExceeded))

	var renditions []models.Rendition
	require.NoError(t, srv.db.NewSelect().Model(&renditions).Order("id ASC").Scan(ctx))
	require.Len(t, renditions, 2)
	require.False(t, renditions[0].ErrorRetryable)
	require.True(t, renditions[0].ErrorRetryAt.IsZero())
	require.NotContains(t, renditions[0].ErrorMessage, "try again", "no further attempt follows")
	require.True(t, renditions[1].ErrorRetryable, "another job's rendition keeps its retry")
	require.False(t, renditions[1].ErrorRetryAt.IsZero())
	for _, segment := range loadSegments(t, srv) {
		require.Equal(t, segment.RenditionID != "rendition-1", segment.ErrorRetryable, segment.ID)
		require.Equal(t, segment.RenditionID == "rendition-1", segment.ErrorRetryAt.IsZero(), segment.ID)
	}
}

// authorize stores the publish receipt that binds a destination to a job.
func (s *publisherLifecycleTestServer) authorize(t *testing.T, jobID, renditionID string) {
	t.Helper()
	now := time.Now().UTC()
	_, err := s.db.NewInsert().Model(&models.PublicationAuthorization{
		ID: "receipt-" + jobID, BatchID: "batch-" + jobID, WorkspaceID: "ws-1", PublicationID: "publication-1", RenditionID: renditionID,
		SocialAccountID: "account-1", TargetKey: "x:account-1", JobID: jobID, Action: "publish", PolicyMode: "immediate",
		ActorOrigin: "worker", ActorUserID: "user-1", PublicationRevision: 1,
		ContentHash: "sha256:content", MediaHash: "sha256:media", SettingsHash: "sha256:settings", ScheduledAt: now, ConfirmedAt: now,
	}).Exec(t.Context())
	require.NoError(t, err)
}

func seedFailedRetryableRenditions(t *testing.T, srv *publisherLifecycleTestServer) {
	t.Helper()
	ctx := t.Context()
	_, err := srv.db.NewInsert().Model(&models.Rendition{ID: "rendition-2", PublicationID: "publication-1", SocialAccountID: "account-1", TargetKey: "second", Platform: "x", Profile: models.ContentProfileShortText}).Exec(ctx)
	require.NoError(t, err)
	for _, renditionID := range []string{"rendition-1", "rendition-2"} {
		_, err := srv.db.NewInsert().Model(&models.RenditionSegment{ID: "segment-" + renditionID, RenditionID: renditionID, PublicationSegmentID: "source-1"}).Exec(ctx)
		require.NoError(t, err)
	}
	for _, model := range []any{(*models.Rendition)(nil), (*models.RenditionSegment)(nil)} {
		_, err := srv.db.NewUpdate().Model(model).
			Set("status = ?", models.RenditionStatusFailed).Set("error_retryable = ?", true).
			Where("1 = 1").Exec(ctx)
		require.NoError(t, err)
	}
}

func loadSegments(t *testing.T, srv *publisherLifecycleTestServer) []models.RenditionSegment {
	t.Helper()
	var segments []models.RenditionSegment
	require.NoError(t, srv.db.NewSelect().Model(&segments).Order("id ASC").Scan(t.Context()))
	require.Len(t, segments, 2)
	return segments
}

type instanceCredentialAdapter struct{ *fakePublisherAdapter }

func (instanceCredentialAdapter) UsesInstanceCredential() bool { return true }

func TestReplyWithInstanceCredentialDoesNotRequireAccountToken(t *testing.T) {
	t.Parallel()
	adapter := &fakePublisherAdapter{externalID: "reply-1"}
	srv := newPublisherLifecycleTestServer(t, instanceCredentialAdapter{adapter})
	ctx, _ := srv.authorizedPublicationJob(t)
	var receipt models.PublicationAuthorization
	require.NoError(t, srv.db.NewSelect().Model(&receipt).Where("rendition_id = ?", "rendition-1").Scan(ctx))
	// An unreadable account token proves the reply never asks for one.
	_, err := srv.db.NewUpdate().Model((*models.OAuthGrant)(nil)).Set("access_token_encrypted = ?", []byte("not-encrypted")).Where("1 = 1").Exec(ctx)
	require.NoError(t, err)

	require.NoError(t, srv.service.publishRenditionReply(ctx, "rendition-1", "Follow-up", "parent-post", map[string]any{}, &receipt, providerreadiness.ExecutionIntentProduction))
	require.Equal(t, 1, adapter.publishCalls)
	require.Equal(t, "parent-post", adapter.lastRequest.ReplyToID)
}

// A follow-up under our own post goes where that post went: to the same channel
// and the same people. An answer to a comment takes its audience from the
// comment, which only the network knows.
func TestReplyGoesWhereThePostWent(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name, parentID string
		asked, want    map[string]any
		answersComment bool
	}{
		{name: "follow-up", want: map[string]any{"channel_id": "channel-1", "visibility": "private"}},
		{name: "follow-up that names the post", parentID: "live-post", want: map[string]any{"channel_id": "channel-1", "visibility": "private"}},
		{name: "follow-up with an audience of its own", asked: map[string]any{"visibility": "direct"}, want: map[string]any{"channel_id": "channel-1", "visibility": "direct"}},
		{name: "answer to a comment", parentID: "comment-1", want: map[string]any{"channel_id": "channel-1"}, answersComment: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			adapter := &fakePublisherAdapter{externalID: "reply-1"}
			srv := newPublisherLifecycleTestServer(t, adapter)
			ctx, _ := srv.authorizedPublicationJob(t)
			_, err := srv.db.NewUpdate().Model((*models.Rendition)(nil)).
				Set("external_id = ?", "live-post").
				Set("settings_json = ?", `{"channel_id":"channel-1","visibility":"private","title":"Launch"}`).
				Where("id = ?", "rendition-1").Exec(ctx)
			require.NoError(t, err)
			var receipt models.PublicationAuthorization
			require.NoError(t, srv.db.NewSelect().Model(&receipt).Where("rendition_id = ?", "rendition-1").Scan(ctx))

			require.NoError(t, srv.service.publishRenditionReply(ctx, "rendition-1", "Follow-up", tc.parentID, tc.asked, &receipt, providerreadiness.ExecutionIntentProduction))
			require.Equal(t, 1, adapter.publishCalls)
			require.Equal(t, cmp.Or(tc.parentID, "live-post"), adapter.lastRequest.ReplyToID)
			require.Equal(t, tc.answersComment, adapter.lastRequest.AnswersComment)
			require.False(t, adapter.lastRequest.ContinuesPost)
			require.Equal(t, tc.want, adapter.lastRequest.Settings)
		})
	}
}

// A chat shows a follow-up as a reply and the parts of one post as plain
// messages, so a part has to say what it is.
func TestLaterPartContinuesThePost(t *testing.T) {
	t.Parallel()
	adapter := &fakePublisherAdapter{externalID: "first-part"}
	srv := newPublisherLifecycleTestServer(t, adapter)
	for position, id := range []string{"first", "second"} {
		for _, row := range []any{
			&models.PublicationSegment{ID: "source-" + id, PublicationID: "publication-1", Position: position, Body: id},
			&models.RenditionSegment{ID: id, RenditionID: "rendition-1", PublicationSegmentID: "source-" + id, Position: position, Body: id, Status: models.RenditionStatusReady},
		} {
			_, err := srv.db.NewInsert().Model(row).Exec(t.Context())
			require.NoError(t, err)
		}
	}
	require.NoError(t, srv.publishPublication(t))
	require.Equal(t, 2, adapter.publishCalls)
	require.Equal(t, "second", adapter.lastRequest.Content)
	require.Equal(t, "first-part", adapter.lastRequest.ReplyToID)
	require.True(t, adapter.lastRequest.ContinuesPost)
}

func TestStaleWorkerCannotOverwriteDeliveryState(t *testing.T) {
	t.Parallel()
	srv := newPublisherLifecycleTestServer(t, &fakePublisherAdapter{})
	ctx, _ := srv.authorizedPublicationJob(t)
	publication := &models.Publication{ID: "publication-1", WorkspaceID: "ws-1"}
	_, err := srv.db.NewUpdate().Model((*models.Rendition)(nil)).Set("status = ?", models.RenditionStatusPublished).Where("id = ?", "rendition-1").Exec(ctx)
	require.NoError(t, err)

	// A late failure from the current worker never replaces a published outcome.
	require.NoError(t, srv.service.persistRenditionOutcome(ctx, "rendition-1", deliveryfailure.Classify(context.DeadlineExceeded)))
	var rendition models.Rendition
	require.NoError(t, srv.db.NewSelect().Model(&rendition).Where("id = ?", "rendition-1").Scan(ctx))
	require.Equal(t, models.RenditionStatusPublished, rendition.Status)

	// Once another worker holds the lease, this worker cannot write at all.
	_, err = srv.db.NewUpdate().Model((*models.Job)(nil)).Set("lease_generation = lease_generation + 1").Where("id = ?", srv.jobID).Exec(ctx)
	require.NoError(t, err)
	require.ErrorIs(t, srv.service.finalizePublication(ctx, publication), providerwrite.ErrWriteInProgress)
	require.ErrorIs(t, srv.service.markDeliveryPublishing(ctx, (*models.Rendition)(nil), "rendition-1"), providerwrite.ErrWriteInProgress)
	var stored models.Publication
	require.NoError(t, srv.db.NewSelect().Model(&stored).Where("id = ?", "publication-1").Scan(ctx))
	require.Equal(t, models.PublicationStatusReady, stored.Status)
	require.NoError(t, srv.db.NewSelect().Model(&rendition).Where("id = ?", "rendition-1").Scan(ctx))
	require.Equal(t, models.RenditionStatusPublished, rendition.Status)
}

func TestRedactResumableMediaErrorPreservesDeadlineRetryability(t *testing.T) {
	t.Parallel()
	secretURL := "https://upload.example.com/session?upload_id=secret-token-123"
	raw := fmt.Errorf("uploading to %s: %w", secretURL, context.DeadlineExceeded)

	redacted := redactResumableMediaStateFromError(raw, secretURL)
	require.NotContains(t, redacted.Error(), "secret-token-123")
	require.ErrorIs(t, redacted, context.DeadlineExceeded)
	classified := deliveryfailure.Classify(redacted)
	require.Equal(t, FailureNetwork, classified.Kind)
	require.True(t, classified.Retryable)
}

// A post whose status cannot be stored must run its job again, at the time the
// provider asked for, and must never look finished because of an unclear send.
func TestJobRunsAgainWhenThePostStatusCannotBeStored(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name       string
		adapter    *fakePublisherAdapter
		retryAfter time.Duration
	}{
		{"rate limited", &fakePublisherAdapter{publishErr: &platform.HTTPError{StatusCode: 429, RetryAfter: 20 * time.Minute}}, 20 * time.Minute},
		{"unclear send", &fakePublisherAdapter{publishErr: errors.New("connection reset")}, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			srv := newPublisherLifecycleTestServer(t, tc.adapter)
			failPublicationStatus(t, srv.db)
			err := srv.publishPublication(t)
			require.ErrorContains(t, err, "finalize unavailable")
			require.False(t, providerwrite.IsAmbiguous(err), "an unclear send must not end a job whose result is not stored")
			var retry *RetryableError
			require.Equal(t, tc.retryAfter > 0, errors.As(err, &retry))
			if retry != nil {
				require.Equal(t, tc.retryAfter, retry.Failure.RetryAfter)
			}
		})
	}
}

// failPublicationStatus refuses to store a failed post, as a database would
// that became unavailable after the destination's own outcome was saved.
func failPublicationStatus(t *testing.T, db *bun.DB) {
	t.Helper()
	_, err := db.ExecContext(t.Context(), `
		CREATE FUNCTION fail_publication_finalize() RETURNS trigger LANGUAGE plpgsql AS $$
		BEGIN RAISE EXCEPTION 'finalize unavailable'; END $$;
		CREATE TRIGGER fail_publication_finalize
		BEFORE UPDATE ON publications FOR EACH ROW
		WHEN (NEW.status = 'failed')
		EXECUTE FUNCTION fail_publication_finalize();
		-- NewNoFK sessions run in replica mode, which skips ordinary triggers.
		ALTER TABLE publications ENABLE ALWAYS TRIGGER fail_publication_finalize;
	`)
	require.NoError(t, err)
}

func TestDestinationFailsTogetherWithThePostWhenItsJobEnds(t *testing.T) {
	t.Parallel()
	srv := newPublisherLifecycleTestServer(t, &fakePublisherAdapter{})
	ctx, payload := srv.authorizedPublicationJob(t)
	for _, model := range []any{(*models.Publication)(nil), (*models.Rendition)(nil)} {
		_, err := srv.db.NewUpdate().Model(model).Set("status = 'scheduled'").Where("1 = 1").Exec(ctx)
		require.NoError(t, err)
	}
	failPublicationStatus(t, srv.db)
	settle := func() error {
		return srv.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
			return srv.service.SettleEndedJob(ctx, tx, srv.jobID, "publish_publication", payload, publicationauth.ErrReceiptMismatch)
		})
	}
	requireStatus := func(want string) {
		t.Helper()
		var rendition models.Rendition
		require.NoError(t, srv.db.NewSelect().Model(&rendition).Where("id = ?", "rendition-1").Scan(ctx))
		require.Equal(t, want, rendition.Status)
		srv.requirePostStatus(t, want)
	}

	// The worker rolls its own job back too, so the job runs again.
	require.ErrorContains(t, settle(), "finalize unavailable")
	requireStatus(models.RenditionStatusScheduled)

	_, err := srv.db.ExecContext(ctx, `DROP TRIGGER fail_publication_finalize ON publications`)
	require.NoError(t, err)
	require.NoError(t, settle())
	requireStatus(models.RenditionStatusFailed)
}
