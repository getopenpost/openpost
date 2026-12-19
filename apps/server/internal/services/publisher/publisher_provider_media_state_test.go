package publisher

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/providerwrite"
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

type processingMediaAdapter struct{ fakeResumablePublisherAdapter }

func (f *processingMediaAdapter) UploadMediaResumable(_ context.Context, _, _ string, _ platform.UploadMediaRequest, state platform.ResumableMediaUploadState, checkpoint platform.MediaUploadCheckpoint) (string, error) {
	if state.ProviderMediaID != "" && state.Status == platform.MediaUploadUploaded {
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
