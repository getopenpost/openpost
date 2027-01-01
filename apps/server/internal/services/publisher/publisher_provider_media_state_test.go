package publisher

import (
	"context"
	"fmt"
	"io"
	"testing"
	"time"

	"github.com/openpost/backend/internal/deliveryfailure"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/lifecycle"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/telemetry"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

type mediaFixture struct {
	db          *bun.DB
	service     *Service
	storage     *fakePublisherStorage
	account     models.SocialAccount
	publication models.Publication
	rendition   models.Rendition
	media       models.MediaAttachment
}

func newMediaFixture(t *testing.T, provider, profile, settings string, media models.MediaAttachment) *mediaFixture {
	t.Helper()
	// These upload tests use stand-alone accounts without OAuth grants or creators.
	db := testdb.NewNoFK(t)
	storage := &fakePublisherStorage{body: "stored-media"}
	service := NewService(db, nil)
	service.SetStorage(storage)
	service.SetMediaStateEncryptor(crypto.NewTokenEncryptor("test-secret-key"))
	service.SetPublicMediaURL("https://media.example/media")

	media.WorkspaceID = "ws-1"
	media.FileHash = "hash-" + media.ID
	media.Size = int64(len(storage.body))
	media.ProcessingStatus = "ready"
	fixture := &mediaFixture{
		db: db, service: service, storage: storage, media: media,
		account: models.SocialAccount{
			ID: "account-1", WorkspaceID: "ws-1", Platform: provider, AccountID: provider + "-account",
			Slug: provider + "-account", AccessTokenEnc: []byte("test-token"), IsActive: true,
		},
		publication: models.Publication{
			ID: "publication-1", WorkspaceID: "ws-1", CreatedByID: "user-1", Title: "Launch",
			SourceContent: "Launch", Status: models.PublicationStatusScheduled,
		},
		rendition: models.Rendition{
			ID: "rendition-1", PublicationID: "publication-1", SocialAccountID: "account-1",
			Platform: provider, Profile: profile, Title: "Launch", Body: "Launch",
			SettingsJSON: settings, Status: models.RenditionStatusScheduled,
		},
	}
	for _, row := range []any{
		&models.Workspace{ID: "ws-1", Name: "Launch"}, &fixture.account, &fixture.media, &fixture.publication, &fixture.rendition,
		&models.RenditionMedia{RenditionID: fixture.rendition.ID, MediaID: media.ID},
	} {
		_, err := db.NewInsert().Model(row).Exec(t.Context())
		require.NoError(t, err)
	}
	return fixture
}

func (f *mediaFixture) upload(t *testing.T, adapter platform.Publisher) (string, error) {
	t.Helper()
	// Each attempt starts with a fresh target so only persisted state can survive a retry.
	return f.service.platformMediaID(t.Context(), &mediaUploadTarget{
		publication: &f.publication, rendition: &f.rendition, account: &f.account, provider: adapter, token: "access-token",
	}, f.media)
}

type fakeResumablePublisherAdapter struct {
	fakePublisherAdapter
	uploadCalls      int
	states           []platform.ResumableMediaUploadState
	thumbnailReaders []bool
}

func (f *fakeResumablePublisherAdapter) UploadMediaWithMetadata(context.Context, string, string, platform.UploadMediaRequest) (string, error) {
	return "", fmt.Errorf("blocking metadata upload must not be used")
}

func (f *fakeResumablePublisherAdapter) UploadMediaResumable(_ context.Context, _, _ string, req platform.UploadMediaRequest, state platform.ResumableMediaUploadState, checkpoint platform.MediaUploadCheckpoint) (string, error) {
	f.uploadCalls++
	f.states = append(f.states, state)
	f.thumbnailReaders = append(f.thumbnailReaders, req.ThumbnailReader != nil)
	if state.ProviderMediaID != "" {
		state.Status = platform.MediaUploadUploaded
		state.RetryClassification = platform.MediaRetryReconcile
		if err := checkpoint(state); err != nil {
			return "", err
		}
		return state.ProviderMediaID, nil
	}
	if f.uploadCalls == 1 {
		state.OpaqueState = `{"session_url":"https://upload.example/session-secret"}`
		state.UploadedBytes = 5
		state.TotalBytes = req.Size
		state.Status = platform.MediaUploadUploading
		state.RetryClassification = platform.MediaRetrySafeResume
		if err := checkpoint(state); err != nil {
			return "", err
		}
		return "", fmt.Errorf("simulated worker interruption")
	}
	if state.OpaqueState == "" || state.UploadedBytes != 5 {
		return "", fmt.Errorf("resume state was not restored: %#v", state)
	}
	state.ProviderMediaID = "resumed-provider-media"
	state.UploadedBytes = req.Size
	state.Status = platform.MediaUploadUploaded
	state.RetryClassification = platform.MediaRetryReconcile
	if err := checkpoint(state); err != nil {
		return "", err
	}
	return state.ProviderMediaID, nil
}

func TestPublisherPersistsEncryptedRenditionUploadStateAndResumesAfterInterruption(t *testing.T) {
	t.Parallel()

	adapter := &fakeResumablePublisherAdapter{}
	srv := newMediaFixture(t, "youtube", "video", `{"privacy":"private","category_id":"22"}`,
		models.MediaAttachment{ID: "video-resume", FilePath: "uploads/video-resume.mp4", MimeType: "video/mp4"})
	rendition, media := &srv.rendition, srv.media

	_, err := srv.upload(t, adapter)
	require.ErrorContains(t, err, "simulated worker interruption")
	require.Equal(t, 1, adapter.uploadCalls)

	var interrupted models.RenditionMediaDelivery
	require.NoError(t, srv.db.NewSelect().Model(&interrupted).
		Where("rendition_id = ? AND media_id = ?", rendition.ID, media.ID).
		Scan(t.Context()))
	require.Equal(t, int64(5), interrupted.UploadedBytes)
	require.Equal(t, platform.MediaRetrySafeResume, platform.MediaRetryClassification(interrupted.RetryClassification))
	require.NotEmpty(t, interrupted.SessionStateEnc)
	require.NotContains(t, string(interrupted.SessionStateEnc), "session-secret")
	decrypted, err := srv.service.mediaStateEncryptor.Decrypt(interrupted.SessionStateEnc)
	require.NoError(t, err)
	require.Contains(t, decrypted, "session-secret")

	providerMediaID, err := srv.upload(t, adapter)
	require.NoError(t, err)
	require.Equal(t, "resumed-provider-media", providerMediaID)
	require.Equal(t, 2, adapter.uploadCalls)
	require.Len(t, adapter.states, 2)
	require.Equal(t, int64(5), adapter.states[1].UploadedBytes)
	require.NotEmpty(t, adapter.states[1].OpaqueState)

	var completed models.RenditionMediaDelivery
	require.NoError(t, srv.db.NewSelect().Model(&completed).
		Where("rendition_id = ? AND media_id = ?", rendition.ID, media.ID).
		Scan(t.Context()))
	require.Equal(t, "resumed-provider-media", completed.ProviderMediaID)
	require.Equal(t, string(platform.MediaUploadReady), completed.Status)
	require.Equal(t, string(platform.MediaRetryNone), completed.RetryClassification)
	require.Empty(t, completed.SessionStateEnc, "completed sessions must not retain bearer-style URLs")

	thumbnail := models.MediaAttachment{ID: "thumbnail-new", WorkspaceID: "ws-1", FileHash: "hash-thumbnail-new", FilePath: "uploads/thumbnail-new.jpg", MimeType: "image/jpeg", Size: int64(len(srv.storage.body)), ProcessingStatus: "ready"}
	_, err = srv.db.NewInsert().Model(&thumbnail).Exec(t.Context())
	require.NoError(t, err)
	rendition.SettingsJSON = `{"privacy":"private","category_id":"22","thumbnail_media_id":"thumbnail-new"}`
	_, err = srv.db.NewUpdate().Model((*models.Rendition)(nil)).
		Set("settings_json = ?", rendition.SettingsJSON).
		Where("id = ?", rendition.ID).
		Exec(t.Context())
	require.NoError(t, err)

	providerMediaID, err = srv.upload(t, adapter)
	require.NoError(t, err)
	require.Equal(t, "resumed-provider-media", providerMediaID)
	require.Equal(t, 3, adapter.uploadCalls, "changed related media must invalidate the ready cache")
	require.True(t, adapter.thumbnailReaders[2])
	var relation models.RenditionMediaDeliveryRelation
	require.NoError(t, srv.db.NewSelect().Model(&relation).
		Where("rendition_id = ? AND delivery_media_id = ? AND role = ?", rendition.ID, media.ID, "thumbnail").
		Scan(t.Context()))
	require.Equal(t, thumbnail.ID, relation.RelatedMediaID)
}

type expiringXMediaAdapter struct {
	fakePublisherAdapter
	uploads int
}

func (f *expiringXMediaAdapter) UploadMediaResumable(_ context.Context, _, _ string, req platform.UploadMediaRequest, _ platform.ResumableMediaUploadState, checkpoint platform.MediaUploadCheckpoint) (string, error) {
	f.uploads++
	id := fmt.Sprintf("x-media-%d", f.uploads)
	state := platform.ResumableMediaUploadState{ProviderMediaID: id, TotalBytes: req.Size, UploadedBytes: req.Size, Status: platform.MediaUploadReady, RetryClassification: platform.MediaRetryNone, SessionExpiresAt: time.Now().UTC().Add(time.Hour)}
	return id, checkpoint(state)
}

type readingResumableAdapter struct {
	fakePublisherAdapter
	uploads int
}

// UploadMediaResumable fails the way a real adapter does: a saved position,
// then a wrapper that would allow another attempt from there.
func (f *readingResumableAdapter) UploadMediaResumable(_ context.Context, _, _ string, req platform.UploadMediaRequest, state platform.ResumableMediaUploadState, checkpoint platform.MediaUploadCheckpoint) (string, error) {
	f.uploads++
	const session = "https://upload.example/session-secret"
	state.OpaqueState, state.UploadedBytes, state.Status = `{"session_url":"`+session+`"}`, 5, platform.MediaUploadUploading
	if err := checkpoint(state); err != nil {
		return "", err
	}
	reader, err := req.OpenReaderAt(0)
	if err != nil {
		return "", err
	}
	defer reader.Close()
	if _, err := io.ReadAll(reader); err != nil {
		return "", &platform.MediaUploadError{RetryClassification: platform.MediaRetrySafeResume, Err: fmt.Errorf("sending to %s: %w", session, err)}
	}
	return "media-id", nil
}

func TestAChangedFileEndsItsDelivery(t *testing.T) {
	t.Parallel()
	for name, adapter := range map[string]platform.Publisher{"resumable": &readingResumableAdapter{}, "single request": &fakePublisherAdapter{}} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			// The fixture records a hash that its stored bytes do not have.
			srv := newMediaFixture(t, "linkedin", "short_video", "{}", models.MediaAttachment{
				ID: "video", FilePath: mediastore.NewSealedKey("clip.mp4").String(), MimeType: "video/mp4",
			})
			_, err := srv.upload(t, adapter)
			failure := deliveryfailure.Classify(err)
			require.Equal(t, "media_file_changed", failure.Code, "%v", err)
			require.False(t, failure.Retryable)
			require.NotContains(t, err.Error(), "session-secret")
			var delivery models.RenditionMediaDelivery
			require.NoError(t, srv.db.NewSelect().Model(&delivery).Where("media_id = 'video'").Scan(t.Context()))
			require.Equal(t, string(platform.MediaRetryTerminal), delivery.RetryClassification)
			require.Empty(t, delivery.SessionStateEnc)
			require.Zero(t, delivery.UploadedBytes)
			opened := len(srv.storage.opened)
			_, err = srv.upload(t, adapter)
			require.Error(t, err)
			require.Len(t, srv.storage.opened, opened, "the file is not read or sent again")
		})
	}
}

func TestPublisherRefreshesExpiredReadyXMedia(t *testing.T) {
	adapter := &expiringXMediaAdapter{}
	srv := newMediaFixture(t, "x", "image", "{}", models.MediaAttachment{
		ID: "x-expiring", FilePath: "uploads/x-expiring.png", MimeType: "image/png",
	})
	rendition, media := srv.rendition, srv.media
	upload := func() string {
		id, err := srv.upload(t, adapter)
		require.NoError(t, err)
		return id
	}
	require.Equal(t, "x-media-1", upload())
	var delivery models.RenditionMediaDelivery
	require.NoError(t, srv.db.NewSelect().Model(&delivery).Where("rendition_id = ? AND media_id = ?", rendition.ID, media.ID).Scan(t.Context()))
	require.False(t, delivery.SessionExpiresAt.IsZero(), "X media expiry must survive readiness")
	require.Equal(t, "x-media-1", upload())
	require.Equal(t, 1, adapter.uploads)
	_, err := srv.db.NewUpdate().Model((*models.RenditionMediaDelivery)(nil)).Set("session_expires_at = ?", time.Now().UTC().Add(-time.Second)).Where("rendition_id = ? AND media_id = ?", rendition.ID, media.ID).Exec(t.Context())
	require.NoError(t, err)
	require.Equal(t, "x-media-2", upload())
	require.Equal(t, 2, adapter.uploads)
}

type processingMediaAdapter struct {
	fakeResumablePublisherAdapter
	onPoll     func() error
	pollTokens []string
	refreshes  int
}

func (f *processingMediaAdapter) UploadMediaResumable(_ context.Context, token, _ string, _ platform.UploadMediaRequest, state platform.ResumableMediaUploadState, checkpoint platform.MediaUploadCheckpoint) (string, error) {
	if state.ProviderMediaID != "" && state.RetryClassification == platform.MediaRetryReconcile {
		f.pollTokens = append(f.pollTokens, token)
		if poll := f.onPoll; poll != nil {
			f.onPoll = nil
			if err := poll(); err != nil {
				return "", err
			}
		}
		return state.ProviderMediaID, nil
	}
	f.uploadCalls++
	state.ProviderMediaID = "accepted-video"
	state.Status = platform.MediaUploadUploaded
	state.RetryClassification = platform.MediaRetryReconcile
	if err := checkpoint(state); err != nil {
		return "", err
	}
	return "", platform.ErrMediaProcessingPending
}

func (f *processingMediaAdapter) RefreshCapability() platform.RefreshCapability {
	return platform.RefreshCapability{Supported: true, CredentialSource: platform.RefreshCredentialRefreshToken}
}

func (f *processingMediaAdapter) RefreshToken(context.Context, platform.RefreshTokenInput) (*platform.TokenResult, error) {
	f.refreshes++
	return &platform.TokenResult{AccessToken: "renewed", ExpiresIn: 3600}, nil
}

func TestPublisherWaitsForAcceptedUploadWithoutRecordingFailure(t *testing.T) {
	srv := newMediaFixture(t, "linkedin", "short_video", "{}", models.MediaAttachment{ID: "video", FilePath: "clip.mp4", MimeType: "video/mp4"})
	adapter := &processingMediaAdapter{}
	_, err := srv.upload(t, adapter)
	delay, pending := providerwrite.IsPending(err)
	require.True(t, pending, "%v", err)
	require.Positive(t, delay)
	id, err := srv.upload(t, adapter)
	require.NoError(t, err)
	require.Equal(t, "accepted-video", id)
	require.Equal(t, 1, adapter.uploadCalls)
}

func TestPublisherRecoversDuringAcceptedMediaProcessing(t *testing.T) {
	for _, scenario := range []string{"lease reclaimed", "token expired"} {
		t.Run(scenario, func(t *testing.T) {
			ctx := t.Context()
			adapter := &processingMediaAdapter{}
			srv := newProviderLifecycleTestServer(t, testdb.New(t), adapter, "x", models.ContentProfileShortVideo, "")
			srv.service.SetStorage(&fakePublisherStorage{body: "clip"})
			recorder := &telemetry.MemoryRecorder{}
			srv.service.SetTelemetry(recorder)
			for _, row := range []any{
				&models.MediaAttachment{ID: "video", WorkspaceID: "ws-1", FileHash: "clip", FilePath: "clip.mp4", MimeType: "video/mp4", Size: 4, ProcessingStatus: "ready"},
				&models.RenditionMedia{RenditionID: "rendition-1", MediaID: "video"},
			} {
				_, err := srv.db.NewInsert().Model(row).Exec(ctx)
				require.NoError(t, err)
			}
			_, err := srv.db.NewUpdate().Model((*models.Rendition)(nil)).Set("output_profile = 'x.post'").Set("target_key = 'x'").Where("id = 'rendition-1'").Exec(ctx)
			require.NoError(t, err)
			encrypted, err := crypto.NewTokenEncryptor("test-secret-key").Encrypt("refresh-token")
			require.NoError(t, err)
			_, err = srv.db.NewUpdate().Model((*models.OAuthGrant)(nil)).Set("refresh_token_encrypted = ?", encrypted).Where("id = ?", "grant-1").Exec(ctx)
			require.NoError(t, err)

			var continuation *RetryableError
			require.ErrorAs(t, srv.publishPublication(t), &continuation)
			require.Equal(t, "provider_submission_pending", continuation.Failure.Code)
			require.Zero(t, adapter.publishCalls)
			if scenario == "lease reclaimed" {
				var next context.Context
				var payload string
				adapter.onPoll = func() error {
					next, payload = srv.authorizedPublicationJob(t)
					return nil
				}
				require.ErrorIs(t, srv.publishPublication(t), providerwrite.ErrWriteInProgress)
				require.Zero(t, adapter.publishCalls)
				var media models.RenditionMediaDelivery
				require.NoError(t, srv.db.NewSelect().Model(&media).Scan(ctx))
				require.Equal(t, string(platform.MediaUploadUploaded), media.Status)
				require.Equal(t, "accepted-video", media.ProviderMediaID)
				require.NoError(t, srv.service.HandlePublishPublicationJob(next, payload))
				require.Zero(t, adapter.refreshes)
			} else {
				adapter.onPoll = func() error {
					return &platform.MediaUploadError{RetryClassification: platform.MediaRetryReconcile, Err: &platform.HTTPError{StatusCode: 401, Code: "ExpiredToken"}}
				}
				require.NoError(t, srv.publishPublication(t))
				require.Equal(t, 1, adapter.refreshes)
				require.Equal(t, []string{"access-token", "renewed"}, adapter.pollTokens)
			}
			var outcomes []string
			require.NoError(t, srv.db.NewSelect().Model((*models.PublicationLifecycleEvent)(nil)).Column("type").
				Where("type IN (?, ?)", lifecycle.EventPublished, lifecycle.EventFailed).Scan(ctx, &outcomes))
			require.Equal(t, []string{lifecycle.EventPublished}, outcomes, "a superseded poll must not report a publication failure")
			require.Len(t, recorder.Events, 1)
			require.Equal(t, telemetry.EventRenditionPublished, recorder.Events[0].Name)
			require.Equal(t, 1, adapter.uploadCalls)
			var rendition models.Rendition
			require.NoError(t, srv.db.NewSelect().Model(&rendition).Scan(ctx))
			require.Equal(t, models.RenditionStatusPublished, rendition.Status, rendition.ErrorMessage)
			require.Empty(t, rendition.ErrorCode)
			require.Equal(t, 1, adapter.publishCalls)
			require.Equal(t, []string{"accepted-video"}, adapter.lastRequest.PlatformMediaIDs)
		})
	}
}
