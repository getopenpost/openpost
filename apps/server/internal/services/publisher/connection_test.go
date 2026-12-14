package publisher

import (
	"context"
	"fmt"
	"io"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/services/usage"

	"github.com/stretchr/testify/require"
)

type photoConnection struct {
	*pendingPublisherAdapter
	image string
}

func (p *photoConnection) PublishWithMedia(ctx context.Context, token, id string, req *platform.PublishRequest, media []platform.UploadMediaRequest) (platform.PublishResult, error) {
	body, err := io.ReadAll(media[0].Reader)
	if err != nil {
		return platform.PublishResult{}, err
	}
	p.image = string(body)
	return p.Publish(ctx, token, id, req)
}

func (p *photoConnection) ReconcilePublish(ctx context.Context, token, id, ref string) (platform.PublishResult, error) {
	result, err := p.pendingPublisherAdapter.ReconcilePublish(ctx, token, id, ref)
	result.ExternalURL = "https://www.instagram.com/p/confirmed/"
	return result, err
}

func insertWorkspaceConnection(t *testing.T, srv *publisherLifecycleTestServer) {
	t.Helper()
	ctx := t.Context()
	key, err := crypto.NewTokenEncryptor("test-secret-key").Encrypt("test-key")
	require.NoError(t, err)
	_, err = srv.db.ExecContext(ctx, `INSERT INTO publishing_connections (id,workspace_id,backend,backend_user_id,backend_workspace_id,credential_encrypted)
        VALUES ('connection','ws-1','zernio','owner','remote-space',?)`, key)
	require.NoError(t, err)
}

func addPublishingConnection(t *testing.T, srv *publisherLifecycleTestServer) {
	t.Helper()
	ctx := t.Context()
	insertWorkspaceConnection(t, srv)
	_, err := srv.db.NewInsert().Model(&models.SocialAccount{
		ID: "instagram-1", WorkspaceID: "ws-1", AccountID: "ig-1", AccountUsername: "example", Platform: "instagram",
		Slug: "example-ig", PublishingBackend: models.PublishingBackendZernio, PublishingConnectionID: "connection", BackendAccountID: "destination", AccessTokenEnc: []byte{},
		CapabilityCheckedAt: time.Now().UTC().Add(-time.Minute), IsActive: true,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = srv.db.NewInsert().Model(&models.Rendition{
		ID: "feed", PublicationID: "publication-1", SocialAccountID: "instagram-1", Platform: "instagram", Profile: models.ContentProfileImagePost,
		OutputProfile: "instagram.feed", Body: "A photo", Status: models.RenditionStatusReady, Position: 1,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = srv.db.NewInsert().Model(&models.MediaAttachment{
		ID: "photo", WorkspaceID: "ws-1", OriginalFilename: "photo.jpg", FilePath: "media/photo.jpg", MimeType: "image/jpeg", Size: 5, ProcessingStatus: "ready",
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = srv.db.NewInsert().Model(&models.RenditionMedia{RenditionID: "feed", MediaID: "photo", Role: "attachment"}).Exec(ctx)
	require.NoError(t, err)
	srv.service.SetStorage(&fakePublisherStorage{body: "photo"})
}

func TestPublishingConnectionReconcilesAlongsideNative(t *testing.T) {
	t.Parallel()
	native := &fakePublisherAdapter{}
	srv := newPublisherLifecycleTestServer(t, native)
	addPublishingConnection(t, srv)
	external := &photoConnection{pendingPublisherAdapter: &pendingPublisherAdapter{fakePublisherAdapter: &fakePublisherAdapter{}}}
	srv.service.SetConnectionPublisher(func(_ context.Context, a models.SocialAccount) (platform.Publisher, error) {
		require.Equal(t, "destination", a.BackendAccountID)
		return external, nil
	})
	ctx, payload := srv.authorizedPublicationJob(t)
	err := srv.service.HandlePublishPublicationJob(ctx, payload)
	var continuation *RetryableError
	require.ErrorAs(t, err, &continuation)
	require.Equal(t, "provider_submission_pending", continuation.Failure.Code)
	require.Equal(t, "photo", external.image)
	read := func() models.Rendition {
		var row models.Rendition
		require.NoError(t, srv.db.NewSelect().Model(&row).Where("id = ?", "feed").Scan(ctx))
		return row
	}
	require.NotEqual(t, models.RenditionStatusPublished, read().Status)
	_, err = srv.db.NewUpdate().Model((*models.ProviderWriteAttempt)(nil)).Set("reconcile_after = ?", time.Now().Add(-time.Minute)).Where("rendition_id = ?", "feed").Exec(ctx)
	require.NoError(t, err)
	external.published = true
	require.NoError(t, srv.service.HandlePublishPublicationJob(ctx, payload))
	feed := read()
	require.Equal(t, models.RenditionStatusPublished, feed.Status)
	require.Equal(t, "external-1", feed.ExternalID)
	require.Equal(t, "https://www.instagram.com/p/confirmed/", feed.ExternalURL)
	require.Equal(t, 1, external.publishCalls)
	require.Equal(t, 1, external.checks)
	require.Equal(t, 1, native.publishCalls)
}

func TestZernioXUsesWorkspaceQuotaWithoutNativeXCosts(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	native, external := &fakePublisherAdapter{}, &fakePublisherAdapter{}
	srv := newPublisherLifecycleTestServer(t, native)
	insertWorkspaceConnection(t, srv)
	_, err := srv.db.ExecContext(ctx, `UPDATE social_accounts SET oauth_grant_id='', access_token_encrypted='',
		publishing_backend='zernio', publishing_connection_id='connection', backend_account_id='destination', capability_checked_at=now()
		WHERE id='account-1';
		UPDATE renditions SET output_profile='x.post' WHERE id='rendition-1'`)
	require.NoError(t, err)
	srv.service.SetProviderReadiness(providerreadiness.NewService(providerreadiness.NewRepository(srv.db), providerreadiness.ServiceOptions{
		ManagedProduction: true, DefaultControl: providerreadiness.RuntimeControlStateEnabled,
	}))
	srv.service.SetConnectionPublisher(func(context.Context, models.SocialAccount) (platform.Publisher, error) {
		return external, nil
	})
	require.NoError(t, srv.service.usage.SetProviderCostPolicy(usage.NewXProviderCostPolicy(0, 15000, 200000)))
	require.NoError(t, srv.publishPublication(t))
	var rendition models.Rendition
	require.NoError(t, srv.db.NewSelect().Model(&rendition).Where("id = ?", "rendition-1").Scan(ctx))
	require.Equal(t, models.RenditionStatusPublished, rendition.Status, rendition.ErrorMessage)
	require.Equal(t, 1, external.publishCalls)
	require.Zero(t, native.publishCalls)
	calls, err := srv.service.usage.CurrentMonthly(ctx, "ws-1", entitlements.LimitProviderWriteCallsMonthly, time.Now())
	require.NoError(t, err)
	require.EqualValues(t, 1, calls)
}

func TestPublishingConnectionNeverFallsBackToNative(t *testing.T) {
	t.Parallel()
	srv := newPublisherLifecycleTestServer(t, &fakePublisherAdapter{})
	addPublishingConnection(t, srv)
	native := &fakePublisherAdapter{}
	srv.service.SetProvider("instagram", native)
	ctx := t.Context()
	var account models.SocialAccount
	require.NoError(t, srv.db.NewSelect().Model(&account).Where("id = ?", "instagram-1").Scan(ctx))
	_, err := srv.service.tm.GetValidAccessToken(ctx, account.ID)
	require.Error(t, err)
	decision := func(service *providerreadiness.Service) bool {
		capability := publisherRenditionCapability(&account, &models.Rendition{Profile: models.ContentProfileImagePost, OutputProfile: "instagram.feed"})
		return service.DecideAccountPublication(ctx, account, capability, providerreadiness.OperationPublishScheduled, providerreadiness.ExecutionIntentProduction, "").Publishable
	}
	require.True(t, decision(srv.service.readiness))
	cloud := providerreadiness.ServiceOptions{ManagedProduction: true, DefaultControl: providerreadiness.RuntimeControlStateEnabled}
	cloudDecision := func() bool {
		return decision(providerreadiness.NewService(providerreadiness.NewRepository(srv.db), cloud))
	}
	require.True(t, cloudDecision())
	cloud.DisabledProviders = []string{"instagram"}
	require.False(t, cloudDecision())
	cloud.DisabledProviders = nil
	cloud.EnforceCertification = true
	require.False(t, cloudDecision())
	require.NoError(t, srv.publishPublication(t))
	var failed models.Rendition
	require.NoError(t, srv.db.NewSelect().Model(&failed).Where("id = ?", "feed").Scan(ctx))
	require.Equal(t, models.RenditionStatusFailed, failed.Status)
	require.Zero(t, native.publishCalls)
	_, err = srv.db.ExecContext(ctx, "UPDATE publishing_connections SET credential_encrypted=NULL, server_key_fingerprint='verified' WHERE id='connection'")
	require.NoError(t, err)
	require.False(t, decision(srv.service.readiness))
	serverReadiness := func(fingerprint string) *providerreadiness.Service {
		return providerreadiness.NewService(providerreadiness.NewRepository(srv.db), providerreadiness.ServiceOptions{ManagedProduction: true, ZernioKeyFingerprint: fingerprint, DefaultControl: providerreadiness.RuntimeControlStateEnabled})
	}
	require.True(t, decision(serverReadiness("verified")))
	require.False(t, decision(serverReadiness("rotated")))
	_, err = srv.db.ExecContext(ctx, "UPDATE publishing_connections SET revoked_at=now() WHERE id='connection'")
	require.NoError(t, err)
	require.False(t, decision(serverReadiness("verified")))
}

func TestConnectionDropsEmptyAndIrrelevantAttachmentSettings(t *testing.T) {
	plan := &deliveryPlan{deliveryTarget: &deliveryTarget{account: &models.SocialAccount{Platform: "instagram", PublishingConnectionID: "external"}, readiness: &writeReadiness{}}}
	segment := &preparedSegment{mediaSettings: []map[string]any{{"thumbnail_timestamp_ms": 1, "first_comment": nil}}, media: []models.MediaAttachment{{MimeType: "image/jpeg"}}}
	require.NoError(t, (&Service{}).prepareOutputSettings(t.Context(), plan, segment))
	require.Empty(t, segment.mediaSettings)
}

// threadConnection is a Zernio-like publisher that sends a thread in one call.
type threadConnection struct {
	*pendingPublisherAdapter
	threadCalls int
	posts       []string
	files       []string
	altTexts    [][]string
	reference   string
}

func (p *threadConnection) PublishThread(_ context.Context, _, _ string, req *platform.PublishRequest, posts []platform.ThreadPost) (platform.PublishResult, error) {
	if req.ResumeProviderReference != "" {
		p.reference = req.ResumeProviderReference
		return p.ReconcilePublish(context.Background(), "", "", req.ResumeProviderReference)
	}
	p.threadCalls++
	p.posts, p.files, p.altTexts = nil, nil, nil
	for _, post := range posts {
		p.posts = append(p.posts, post.Request.Content)
		p.altTexts = append(p.altTexts, post.Request.MediaAltTexts)
		for _, file := range post.Media {
			body, err := io.ReadAll(file.Reader)
			if err != nil {
				return platform.PublishResult{}, err
			}
			p.files = append(p.files, file.MimeType+":"+string(body))
		}
	}
	result := platform.PublishResult{SubmissionState: platform.PublishSubmissionPending, ProviderState: "processing", ProviderReference: "job_post_thread", RetrySafety: platform.PublishRetryReconcileOnly, ReconcileAfter: time.Minute}
	if err := req.BeginWrite(platform.PublishResult{ProviderState: "submitting", RetrySafety: platform.PublishRetryNever}); err != nil {
		return platform.PublishResult{}, err
	}
	return result, req.Checkpoint(result)
}

func TestZernioThreadPublishesOnceAndReconciles(t *testing.T) {
	t.Parallel()
	for _, network := range []string{"x", "threads", "bluesky"} {
		t.Run(network, func(t *testing.T) {
			t.Parallel()
			ctx := t.Context()
			native := &fakePublisherAdapter{}
			srv := newPublisherLifecycleTestServer(t, native)
			insertWorkspaceConnection(t, srv)
			_, err := srv.db.ExecContext(ctx, `UPDATE social_accounts SET platform=?, oauth_grant_id='', access_token_encrypted='',
				publishing_backend='zernio', publishing_connection_id='connection', backend_account_id='destination', capability_checked_at=now()
				WHERE id='account-1'`, network)
			require.NoError(t, err)
			_, err = srv.db.ExecContext(ctx, `UPDATE publications SET content_profile='thread' WHERE id='publication-1';
				UPDATE renditions SET platform=?, profile='thread', output_profile=? WHERE id='rendition-1'`, network, network+".thread")
			require.NoError(t, err)
			for i, body := range []string{"First", "Second", "Third"} {
				id := fmt.Sprintf("s%d", i)
				for _, row := range []any{
					&models.PublicationSegment{ID: "source-" + id, PublicationID: "publication-1", Position: i, Body: body},
					&models.RenditionSegment{ID: id, RenditionID: "rendition-1", PublicationSegmentID: "source-" + id, Position: i, Body: body, Status: models.RenditionStatusReady},
				} {
					_, err = srv.db.NewInsert().Model(row).Exec(ctx)
					require.NoError(t, err)
				}
				if i == 1 {
					continue
				}
				_, err = srv.db.NewInsert().Model(&models.MediaAttachment{
					ID: "clip-" + id, FileHash: "hash-" + id, WorkspaceID: "ws-1", FilePath: "media/clip-" + id + ".mp4", MimeType: "video/mp4", Size: 5,
					Width: 1080, Height: 1920, DurationMS: 15000, ProcessingStatus: "ready",
				}).Exec(ctx)
				require.NoError(t, err)
				_, err = srv.db.NewInsert().Model(&models.RenditionSegmentMedia{RenditionSegmentID: id, MediaID: "clip-" + id, AltText: "Clip " + id}).Exec(ctx)
				require.NoError(t, err)
			}
			srv.service.SetStorage(&fakePublisherStorage{body: "movie"})
			srv.service.SetProviderReadiness(providerreadiness.NewService(providerreadiness.NewRepository(srv.db), providerreadiness.ServiceOptions{
				ManagedProduction: true, DefaultControl: providerreadiness.RuntimeControlStateEnabled,
			}))
			external := &threadConnection{pendingPublisherAdapter: &pendingPublisherAdapter{fakePublisherAdapter: &fakePublisherAdapter{}}}
			srv.service.SetConnectionPublisher(func(context.Context, models.SocialAccount) (platform.Publisher, error) {
				return external, nil
			})

			ctx, payload := srv.authorizedPublicationJob(t)
			err = srv.service.HandlePublishPublicationJob(ctx, payload)
			var continuation *RetryableError
			require.ErrorAs(t, err, &continuation)
			require.Equal(t, "provider_submission_pending", continuation.Failure.Code)
			require.Equal(t, 1, external.threadCalls)
			require.Zero(t, external.publishCalls, "a thread is never sent as replies")
			require.Equal(t, []string{"First", "Second", "Third"}, external.posts)
			require.Equal(t, []string{"video/mp4:movie", "video/mp4:movie"}, external.files)
			require.Equal(t, [][]string{{"Clip s0"}, nil, {"Clip s2"}}, external.altTexts)

			var attempts []models.ProviderWriteAttempt
			require.NoError(t, srv.db.NewSelect().Model(&attempts).Where("rendition_id = ?", "rendition-1").Scan(ctx))
			require.Len(t, attempts, 1, "the whole thread is one provider write")
			_, err = srv.db.NewUpdate().Model((*models.ProviderWriteAttempt)(nil)).Set("reconcile_after = ?", time.Now().Add(-time.Minute)).Where("rendition_id = ?", "rendition-1").Exec(ctx)
			require.NoError(t, err)

			// A new worker reconciles the stored reference and never resends.
			external.published = true
			require.NoError(t, srv.service.HandlePublishPublicationJob(srv.authorizedPublicationJob(t)))
			require.Equal(t, 1, external.threadCalls)
			require.Equal(t, 1, external.checks)
			var rendition models.Rendition
			require.NoError(t, srv.db.NewSelect().Model(&rendition).Where("id = ?", "rendition-1").Scan(ctx))
			require.Equal(t, models.RenditionStatusPublished, rendition.Status, rendition.ErrorMessage)
			require.Equal(t, "external-1", rendition.ExternalID)
			var segments []models.RenditionSegment
			require.NoError(t, srv.db.NewSelect().Model(&segments).Where("rendition_id = ?", "rendition-1").Order("position ASC").Scan(ctx))
			require.Len(t, segments, 3)
			for _, segment := range segments {
				require.Equal(t, models.RenditionStatusPublished, segment.Status, segment.ID)
				require.Equal(t, "external-1", segment.ExternalID)
				require.Empty(t, segment.ErrorMessage)
			}
			require.NoError(t, srv.service.HandlePublishPublicationJob(srv.authorizedPublicationJob(t)))
			require.Equal(t, 1, external.threadCalls)
			require.Equal(t, 1, external.checks)
			require.Zero(t, native.publishCalls)
		})
	}
}

func TestZernioRejectsSeveralSegmentsOutsideThreads(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	srv := newPublisherLifecycleTestServer(t, &fakePublisherAdapter{})
	insertWorkspaceConnection(t, srv)
	_, err := srv.db.ExecContext(ctx, `UPDATE social_accounts SET oauth_grant_id='', access_token_encrypted='',
		publishing_backend='zernio', publishing_connection_id='connection', backend_account_id='destination', capability_checked_at=now()
		WHERE id='account-1'; UPDATE renditions SET output_profile='x.post' WHERE id='rendition-1'`)
	require.NoError(t, err)
	for i := range 2 {
		id := fmt.Sprintf("s%d", i)
		_, err = srv.db.NewInsert().Model(&models.RenditionSegment{ID: id, RenditionID: "rendition-1", Position: i, Body: "Post " + id, Status: models.RenditionStatusReady}).Exec(ctx)
		require.NoError(t, err)
	}
	external := &threadConnection{pendingPublisherAdapter: &pendingPublisherAdapter{fakePublisherAdapter: &fakePublisherAdapter{}}}
	srv.service.SetConnectionPublisher(func(context.Context, models.SocialAccount) (platform.Publisher, error) { return external, nil })
	require.NoError(t, srv.publishPublication(t))
	var rendition models.Rendition
	require.NoError(t, srv.db.NewSelect().Model(&rendition).Where("id = ?", "rendition-1").Scan(ctx))
	require.Equal(t, models.RenditionStatusFailed, rendition.Status)
	require.Zero(t, external.threadCalls)
	require.Zero(t, external.publishCalls)
}
