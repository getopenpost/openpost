package publisher

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/openpost/backend/internal/deliveryfailure"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/medialifecycle"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/settingx"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func TestImageStoryDeliveryDoesNotCopyTheInternalPostName(t *testing.T) {
	service := &Service{}
	plan := &deliveryPlan{deliveryTarget: &deliveryTarget{
		account:     &models.SocialAccount{ID: "profile", Platform: "snapchat"},
		publication: &models.Publication{Title: "Launch day"},
		rendition:   &models.Rendition{Platform: "snapchat", Profile: "story", OutputProfile: "snapchat.story"},
	}}
	source := models.PublicationSegment{ID: "source"}
	segment := preparedSegment{row: &models.RenditionSegment{PublicationSegmentID: source.ID}}
	resolve := func() error {
		return service.resolveSegmentText(plan, &segment, nil, []models.PublicationSegment{source},
			map[string]canonicalSource{source.ID: {PublicationSegment: source}}, nil, false, false)
	}
	require.NoError(t, resolve())
	require.Empty(t, segment.title)
	segment.row.Title = "Explicit title"
	require.NoError(t, resolve())
	require.Equal(t, "Explicit title", segment.title, "validation must see an explicit unsupported title")
}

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

func TestSegmentCaptionDoesNotLeakIntoLaterSegments(t *testing.T) {
	t.Parallel()
	caption := `{"caption_mentions":{"field":"description","body":"First caption","mentions":{"version":1,"spans":[]}}}`
	canonical := []models.PublicationSegment{
		{ID: "source-first", Body: "First", SettingsJSON: "{}"},
		{ID: "source-second", Body: "Second", SettingsJSON: "{}"},
	}
	sources := map[string]canonicalSource{}
	for _, source := range canonical {
		sources[source.ID] = canonicalSource{PublicationSegment: source}
	}
	rows := []models.RenditionSegment{
		{ID: "output-first", PublicationSegmentID: "source-first", Body: "First", SettingsJSON: caption, SourceOverridesJSON: "[]"},
		{ID: "output-second", PublicationSegmentID: "source-second", Body: "Second", SettingsJSON: "{}", SourceOverridesJSON: "[]"},
	}
	plan := &deliveryPlan{
		deliveryTarget: &deliveryTarget{
			publication:  &models.Publication{ID: "publication-1"},
			rendition:    &models.Rendition{ID: "rendition-1", Platform: "peertube"},
			account:      &models.SocialAccount{ID: "account-1", Platform: "peertube", InstanceURL: "https://video.example"},
			baseSettings: map[string]any{},
		},
	}
	service := &Service{}
	prepared := make([]preparedSegment, len(rows))
	for i := range rows {
		prepared[i] = preparedSegment{id: rows[i].ID, row: &rows[i]}
		settings, err := settingx.DecodePersisted[any](rows[i].SettingsJSON, "settings")
		require.NoError(t, err)
		require.NoError(t, service.resolveSegmentText(plan, &prepared[i], settings, canonical, sources, nil, false, false))
	}

	require.Equal(t, "First caption", prepared[0].description)
	require.Equal(t, "First caption", prepared[0].settings["description"])
	require.Empty(t, prepared[1].description, "a caption belongs to its own segment")
	require.NotContains(t, prepared[1].settings, "description")
	require.Empty(t, plan.baseSettings, "segment resolution must not change shared destination settings")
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

func TestTerminalPublishFailureStopsAdvertisingRetries(t *testing.T) {
	t.Parallel()
	srv := newPublisherLifecycleTestServer(t, &fakePublisherAdapter{})
	ctx := t.Context()
	seedFailedRetryableRenditions(t, srv)
	for _, model := range []any{(*models.Rendition)(nil), (*models.RenditionSegment)(nil)} {
		_, err := srv.db.NewUpdate().Model(model).Set("error_retry_at = ?", time.Now().UTC()).Where("1 = 1").Exec(ctx)
		require.NoError(t, err)
	}

	require.NoError(t, srv.service.MarkTerminalPublishFailure(ctx, srv.db, "job-1", "publish_publication", `{"publication_id":"publication-1","rendition_id":"rendition-1"}`))

	var renditions []models.Rendition
	require.NoError(t, srv.db.NewSelect().Model(&renditions).Order("id ASC").Scan(ctx))
	require.Len(t, renditions, 2)
	require.False(t, renditions[0].ErrorRetryable)
	require.True(t, renditions[0].ErrorRetryAt.IsZero())
	require.True(t, renditions[1].ErrorRetryable, "another job's rendition keeps its retry")
	require.False(t, renditions[1].ErrorRetryAt.IsZero())
	for _, segment := range loadSegments(t, srv) {
		require.Equal(t, segment.RenditionID != "rendition-1", segment.ErrorRetryable, segment.ID)
		require.Equal(t, segment.RenditionID == "rendition-1", segment.ErrorRetryAt.IsZero(), segment.ID)
	}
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

func TestBulkRetryTerminalFailureScopesToAuthorizedBatch(t *testing.T) {
	t.Parallel()
	srv := newPublisherLifecycleTestServer(t, &fakePublisherAdapter{})
	ctx := t.Context()
	seedFailedRetryableRenditions(t, srv)
	// Authorize only rendition-1 in batch-1; rendition-2 belongs to another job.
	_, err := srv.db.NewInsert().Model(&models.PublicationAuthorization{
		ID: "auth-batch-1", BatchID: "batch-1", WorkspaceID: "ws-1",
		PublicationID: "publication-1", RenditionID: "rendition-1",
		SocialAccountID: "account-1", TargetKey: "x:account-1",
		JobID: "job-batch-1", Action: "publish", PolicyMode: "immediate",
		ActorOrigin: "worker", ActorUserID: "user-1", PublicationRevision: 1,
		ContentHash: "sha256:content", MediaHash: "sha256:media", SettingsHash: "sha256:settings",
		ScheduledAt: time.Now().UTC(), ConfirmedAt: time.Now().UTC(),
	}).Exec(ctx)
	require.NoError(t, err)

	payload := `{"publication_id":"publication-1","authorization_batch_id":"batch-1"}`
	require.NoError(t, srv.service.MarkTerminalPublishFailure(ctx, srv.db, "job-batch-1", "publish_publication", payload))

	var renditions []models.Rendition
	require.NoError(t, srv.db.NewSelect().Model(&renditions).Order("id ASC").Scan(ctx))
	require.False(t, renditions[0].ErrorRetryable, "batch-owned rendition stops advertising retries")
	require.True(t, renditions[1].ErrorRetryable, "sibling rendition outside the batch keeps its retry state")
}

func TestFinalizationErrPreservesTypedRetryDelay(t *testing.T) {
	t.Parallel()
	outcome := publishOutcome{
		retry: &RetryableError{
			Provider:    "x",
			RenditionID: "rendition-1",
			Failure: Failure{
				Kind:       FailureRateLimited,
				Retryable:  true,
				RetryAfter: 20 * time.Minute,
				Message:    "rate limited",
			},
		},
	}
	err := outcome.finalizationErr(errors.New("finalize db error"))
	var retryErr *RetryableError
	require.ErrorAs(t, err, &retryErr)
	require.Equal(t, 20*time.Minute, retryErr.Failure.RetryAfter)
}

func TestPersistTerminalPreflightFailureCommitsAtomically(t *testing.T) {
	t.Parallel()
	srv := newPublisherLifecycleTestServer(t, &fakePublisherAdapter{})
	ctx, _ := srv.authorizedPublicationJob(t)

	_, err := srv.db.NewUpdate().Model((*models.Publication)(nil)).
		Set("status = ?", models.PublicationStatusScheduled).
		Set("created_by = ?", "creator-1").
		Where("id = ?", "publication-1").Exec(ctx)
	require.NoError(t, err)
	_, err = srv.db.NewUpdate().Model((*models.Rendition)(nil)).
		Set("status = ?", models.RenditionStatusScheduled).
		Where("id = ?", "rendition-1").Exec(ctx)
	require.NoError(t, err)

	// Fail finalization after the rendition update runs to prove both roll back together.
	_, err = srv.db.ExecContext(ctx, `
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

	preflightErr := errors.New("authorization expired")
	err = srv.service.handlePreflightError(ctx, "publication-1", "rendition-1", preflightErr)
	require.ErrorIs(t, err, preflightErr)
	var retryErr *RetryableError
	require.ErrorAs(t, err, &retryErr, "failed persistence stays retryable so the post is not stranded")

	// The rollback must leave both the rendition and publication scheduled so
	// the retry can finalize both together.
	var rendition models.Rendition
	require.NoError(t, srv.db.NewSelect().Model(&rendition).Where("id = ?", "rendition-1").Scan(ctx))
	require.Equal(t, models.RenditionStatusScheduled, rendition.Status)
	var publication models.Publication
	require.NoError(t, srv.db.NewSelect().Model(&publication).Where("id = ?", "publication-1").Scan(ctx))
	require.Equal(t, models.PublicationStatusScheduled, publication.Status)

	// Once finalization succeeds, both rendition and publication commit as failed.
	_, err = srv.db.ExecContext(ctx, `DROP TRIGGER fail_publication_finalize ON publications`)
	require.NoError(t, err)
	err = srv.service.handlePreflightError(ctx, "publication-1", "rendition-1", preflightErr)
	require.ErrorIs(t, err, preflightErr)
	require.False(t, errors.As(err, &retryErr))

	require.NoError(t, srv.db.NewSelect().Model(&rendition).Where("id = ?", "rendition-1").Scan(ctx))
	require.Equal(t, models.RenditionStatusFailed, rendition.Status)
	require.NoError(t, srv.db.NewSelect().Model(&publication).Where("id = ?", "publication-1").Scan(ctx))
	require.Equal(t, models.PublicationStatusFailed, publication.Status)
}

func TestZernioEmptyMentionProjection(t *testing.T) {
	canonical := []models.PublicationSegment{{ID: "source", Body: "Field", SettingsJSON: `{"mentions":{"version":1,"spans":[]}}`}}
	sources := map[string]canonicalSource{"source": {PublicationSegment: canonical[0]}}
	plan := &deliveryPlan{deliveryTarget: &deliveryTarget{publication: &models.Publication{ID: "pub"}, rendition: &models.Rendition{ID: "output", Platform: "instagram"}, account: &models.SocialAccount{ID: "account", Platform: "instagram", PublishingConnectionID: "connection"}, baseSettings: map[string]any{}}}
	segment := &preparedSegment{id: "out", row: &models.RenditionSegment{ID: "out", PublicationSegmentID: "source", Body: "Field", SettingsJSON: "{}", SourceOverridesJSON: "[]"}}
	service := &Service{}
	require.NoError(t, service.resolveSegmentText(plan, segment, map[string]any{}, canonical, sources, nil, false, false))
	require.NotContains(t, segment.settings, "authored_mentions")
}
