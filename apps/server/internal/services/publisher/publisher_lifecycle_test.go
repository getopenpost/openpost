package publisher

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/platformtest"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/services/lifecycle"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/services/publicationauth"
	"github.com/openpost/backend/internal/services/tokenmanager"
	"github.com/openpost/backend/internal/services/transactionalmail"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/telemetry"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func TestPublishMediaFailureStaysInHistoryOnly(t *testing.T) {
	t.Parallel()
	srv := newPublisherLifecycleTestServer(t, &fakePublisherAdapter{publishErr: &platform.MediaItemError{
		Index: 7, Operation: platform.MediaItemCreateContainer, Err: &platform.HTTPError{
			StatusCode: 400, Code: platform.MetaMediaDownloadFailedCode, Subcode: "2207052", TraceID: "fb-7",
		},
	}})
	recorder := &telemetry.MemoryRecorder{}
	srv.service.SetTelemetry(recorder)
	require.NoError(t, srv.publishPublication(t))

	events := srv.lifecycleEvents(t)
	requireLifecycleTypes(t, events, lifecycle.EventProviderProcessing, lifecycle.EventFailed)
	var metadata struct {
		MediaFailure *models.ProviderMediaFailure `json:"media_failure"`
	}
	require.NoError(t, json.Unmarshal([]byte(events[1].MetadataJSON), &metadata))
	require.Equal(t, &models.ProviderMediaFailure{Operation: "create_container", Item: 7, TraceID: "fb-7"}, metadata.MediaFailure)
	require.Len(t, recorder.Events, 1)
	require.Equal(t, telemetry.EventRenditionFailed, recorder.Events[0].Name)
	require.NotContains(t, recorder.Events[0].Properties, "media_failure")
	properties, err := json.Marshal(recorder.Events[0].Properties)
	require.NoError(t, err)
	require.NotContains(t, string(properties), "fb-7")
}

func TestHandlePublishPublicationJobRecordsAmbiguousFailureWithoutRetry(t *testing.T) {
	t.Parallel()

	srv := newPublisherLifecycleTestServer(t, &fakePublisherAdapter{publishErr: &platform.HTTPError{StatusCode: 503, Code: "temporarily_unavailable"}})
	_, err := srv.db.NewUpdate().Model((*models.Rendition)(nil)).
		Set("status = ?", models.RenditionStatusFailed).
		Set("error_retryable = ?", true).
		Where("id = ?", "rendition-1").
		Exec(context.Background())
	require.NoError(t, err)

	err = srv.publishPublication(t)

	require.Error(t, err)
	events := srv.lifecycleEvents(t)
	requireLifecycleTypes(t, events, lifecycle.EventRetried, lifecycle.EventProviderProcessing, lifecycle.EventFailed)
	require.Contains(t, events[len(events)-1].MetadataJSON, string(FailureUnknown))
	require.Contains(t, events[len(events)-1].MetadataJSON, "ambiguous_provider_write")
	require.Contains(t, events[len(events)-1].MetadataJSON, `"retryable": false`)
	require.NotContains(t, events[len(events)-1].MetadataJSON, "provider rejected post")
}

func TestSuccessfulFinalPublicationEnqueuesQueueEmptiedReminder(t *testing.T) {
	t.Parallel()

	srv := newPublisherLifecycleTestServer(t, &fakePublisherAdapter{externalID: "external-1"})
	notificationService := notifications.NewService(srv.db, notifications.Options{
		EmailDelivery: publisherTestEmailSender{},
		PublicURL:     "https://app.openpost.test",
	})
	srv.service.SetNotificationService(notificationService)
	_, err := srv.db.NewInsert().Model(&models.WorkspaceMember{
		WorkspaceID: "ws-1", UserID: "user-1", Role: models.WorkspaceRoleAdmin,
		Status: models.WorkspaceMemberStatusActive,
	}).Exec(t.Context())
	require.NoError(t, err)
	_, err = srv.db.NewInsert().Model(&models.WorkspaceActivation{
		ID: "activation:ws-1", WorkspaceID: "ws-1", PublicationID: "publication-1",
	}).Exec(t.Context())
	require.NoError(t, err)
	_, err = srv.db.NewInsert().Model(&models.UserWorkspaceQueueReminder{
		UserID: "user-1", WorkspaceID: "ws-1", QueueEmptiedEnabled: true, RunwayDays: 7,
	}).Exec(t.Context())
	require.NoError(t, err)

	require.NoError(t, srv.publishPublication(t))

	count, err := srv.db.NewSelect().Model((*models.Job)(nil)).
		Where("type = ?", notifications.JobTypeEmailDelivery).
		Where("payload::text LIKE ?", "%queue_reminder%").Count(t.Context())
	require.NoError(t, err)
	require.EqualValues(t, 1, count)
}

type publisherTestEmailSender struct{}

func (publisherTestEmailSender) DeliverNotificationEmail(context.Context, notifications.EmailMessage) error {
	return nil
}

func (publisherTestEmailSender) DeliverWorkspaceInvitationEmail(context.Context, transactionalmail.WorkspaceInvitationMessage) error {
	return nil
}

func TestPublicationAuthorizationPreflightRejectsChangedContentBeforeProviderCall(t *testing.T) {
	adapter := &fakePublisherAdapter{externalID: "must-not-publish"}
	srv := newPublisherLifecycleTestServer(t, adapter)
	ctx, payload := srv.authorizedPublicationJob(t)
	_, err := srv.db.NewUpdate().Model((*models.Rendition)(nil)).
		Set("body = ?", "changed after confirmation").Where("id = ?", "rendition-1").Exec(t.Context())
	require.NoError(t, err)

	err = srv.service.HandlePublishPublicationJob(ctx, payload)

	require.ErrorContains(t, err, "receipt no longer matches")
	require.Zero(t, adapter.publishCalls)
	var publication models.Publication
	require.NoError(t, srv.db.NewSelect().Model(&publication).Where("id = ?", "publication-1").Scan(t.Context()))
	require.Equal(t, models.PublicationStatusReady, publication.Status, "preflight must run before publishing state changes")
}

func TestPublicationAuthorizationPreflightRejectsAccountMovedToAnotherWorkspace(t *testing.T) {
	adapter := &fakePublisherAdapter{externalID: "must-not-publish"}
	srv := newPublisherLifecycleTestServer(t, adapter)
	ctx, payload := srv.authorizedPublicationJob(t)
	_, err := srv.db.NewUpdate().Model((*models.SocialAccount)(nil)).
		Set("workspace_id = ?", "foreign-workspace").Where("id = ?", "account-1").Exec(t.Context())
	require.NoError(t, err)
	err = srv.service.HandlePublishPublicationJob(ctx, payload)
	require.ErrorIs(t, err, publicationauth.ErrReceiptMismatch)
	require.ErrorContains(t, err, "load authorization account")
	var publication models.Publication
	require.NoError(t, srv.db.NewSelect().Model(&publication).Where("id = ?", "publication-1").Scan(t.Context()))
	require.Equal(t, models.PublicationStatusReady, publication.Status)
	require.Zero(t, adapter.publishCalls)
}

type publisherLifecycleTestServer struct {
	db      *bun.DB
	service *Service
	jobID   string
	batchID string
	runAt   time.Time
}

func newPublisherLifecycleTestServer(t *testing.T, adapter platform.Adapter) *publisherLifecycleTestServer {
	t.Helper()

	// Legacy tests deliberately move an account to a nonexistent workspace.
	return newProviderLifecycleTestServer(t, testdb.NewNoFK(t), adapter, "x", models.ContentProfileShortText, "")
}

func newProviderLifecycleTestServer(t *testing.T, db *bun.DB, adapter platform.Adapter, provider, profile, scopes string) *publisherLifecycleTestServer {
	t.Helper()

	encryptor := crypto.NewTokenEncryptor("test-secret-key")
	encAccess, err := encryptor.Encrypt("access-token")
	require.NoError(t, err)

	ctx := context.Background()
	_, err = db.NewInsert().Model(&models.Organization{ID: "org-1", Name: "Launch"}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Workspace{ID: "ws-1", OrganizationID: "org-1", Name: "Launch"}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.User{
		ID: "user-1", Email: "admin@example.test", Username: "admin", IsAdmin: true,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.OAuthGrant{
		ID: "grant-1", WorkspaceID: "ws-1", Provider: provider, AccessTokenEnc: encAccess, GrantedScopes: scopes,
		ValidationStatus: "valid", ValidatedAt: time.Now().UTC().Add(-time.Minute),
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.SocialAccount{
		ID:             "account-1",
		WorkspaceID:    "ws-1",
		Platform:       provider,
		AccountID:      provider + "-account",
		Slug:           provider + "-account",
		AccessTokenEnc: encAccess,
		OAuthGrantID:   "grant-1",
		IsActive:       true,
		CreatedAt:      time.Now().UTC(),
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Publication{
		ID:             "publication-1",
		WorkspaceID:    "ws-1",
		CreatedByID:    "user-1",
		Title:          "Launch",
		ContentProfile: profile,
		SourceText:     "Launch update",
		SourceContent:  "Launch update",
		Status:         models.PublicationStatusReady,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Rendition{
		ID:              "rendition-1",
		PublicationID:   "publication-1",
		SocialAccountID: "account-1",
		Platform:        provider,
		Profile:         profile,
		Body:            "Launch update",
		Status:          models.RenditionStatusReady,
	}).Exec(ctx)
	require.NoError(t, err)

	manager := tokenmanager.NewTokenManager(db, encryptor)
	platformtest.Add(&manager.Adapters, provider, adapter)
	service := NewService(db, manager)
	service.Adapters = manager.Adapters
	catalog, err := providerreadiness.NewConfigurationCatalog(providerreadiness.RuntimeApps(
		[]platform.AppConfig{{
			Provider: provider, ClientID: provider + "-client",
			RedirectURI: "https://openpost.test/api/v1/accounts/" + provider + "/callback",
		}},
		providerreadiness.ConfigurationSourceEnvironment,
		providerreadiness.ProviderEnvironmentDevelopment,
	))
	require.NoError(t, err)
	service.SetProviderReadiness(providerreadiness.NewService(
		providerreadiness.NewRepository(db),
		providerreadiness.ServiceOptions{
			Configurations: catalog, DefaultControl: providerreadiness.RuntimeControlStateEnabled,
		},
	))

	return &publisherLifecycleTestServer{
		db: db, service: service, jobID: uuid.NewString(), batchID: uuid.NewString(),
		runAt: time.Now().UTC().Add(time.Minute).Truncate(time.Microsecond),
	}
}

func (s *publisherLifecycleTestServer) publishPublication(t *testing.T) error {
	t.Helper()
	ctx, payload := s.authorizedPublicationJob(t)
	return s.service.HandlePublishPublicationJob(ctx, payload)
}

func (s *publisherLifecycleTestServer) authorizedPublicationJob(t *testing.T) (context.Context, string) {
	t.Helper()
	ctx := t.Context()
	count, err := s.db.NewSelect().Model((*models.PublicationAuthorization)(nil)).
		Where("batch_id = ?", s.batchID).Count(ctx)
	require.NoError(t, err)
	if count == 0 {
		_, _, err = publicationauth.CreateBatch(ctx, s.db, publicationauth.BatchInput{
			BatchID: s.batchID, PublicationID: "publication-1",
			Actor:  workspaceaccess.ActorFacts{Origin: publicationauth.OriginLegacy, UserID: "user-1"},
			Action: publicationauth.ActionPublish, PolicyMode: publicationauth.PolicyScheduled,
			ExecutionIntent: string(providerreadiness.ExecutionIntentProduction),
			Targets:         []publicationauth.JobTarget{{JobID: s.jobID, RenditionID: "rendition-1", RunAt: s.runAt}},
		})
		require.NoError(t, err)
	}
	payload, err := json.Marshal(map[string]string{
		"publication_id": "publication-1", "rendition_id": "rendition-1", "authorization_batch_id": s.batchID,
		"authorization_scheduled_at": s.runAt.Format(time.RFC3339Nano),
		"readiness_intent":           string(providerreadiness.ExecutionIntentProduction),
	})
	require.NoError(t, err)
	job := models.Job{ID: s.jobID, Type: "publish_publication", ScopeID: "publication-1", Payload: string(payload), RunAt: s.runAt, Status: "pending"}
	_, err = s.db.NewInsert().Model(&job).On("CONFLICT (id) DO NOTHING").Exec(ctx)
	require.NoError(t, err)
	return s.claimJob(t, s.jobID)
}

// claimJob takes a job the way a worker does.
func (s *publisherLifecycleTestServer) claimJob(t *testing.T, jobID string) (context.Context, string) {
	t.Helper()
	ctx := t.Context()
	job := models.Job{ID: jobID}
	_, err := s.db.NewUpdate().Model(&job).Set("status='processing'").Set("locked_at=?", time.Now().UTC()).Set("lease_generation=lease_generation+1").WherePK().Exec(ctx)
	require.NoError(t, err)
	require.NoError(t, s.db.NewSelect().Model(&job).WherePK().Scan(ctx))
	return WithJobExecution(ctx, job.ID, job.Attempts, job.LockedAt, job.LeaseGeneration), job.Payload
}

func (s *publisherLifecycleTestServer) lifecycleEvents(t *testing.T) []models.PublicationLifecycleEvent {
	t.Helper()
	var events []models.PublicationLifecycleEvent
	require.NoError(t, s.db.NewSelect().Model(&events).
		Where("type != ?", lifecycle.EventAuthorizationConfirmed).
		Order("created_at ASC").Scan(context.Background()))
	return events
}

func requireLifecycleTypes(t *testing.T, events []models.PublicationLifecycleEvent, expected ...string) {
	t.Helper()
	require.Len(t, events, len(expected))
	for i, eventType := range expected {
		require.Equal(t, eventType, events[i].Type)
	}
}

func TestConfirmedPublicationSurvivesQuotaSettlementFailure(t *testing.T) {
	adapter := &fakePublisherAdapter{externalID: "confirmed-remote-post"}
	srv := newPublisherLifecycleTestServer(t, adapter)
	srv.service.SetEntitlement(entitlements.NewStaticService(entitlements.PlanSnapshot{PlanID: "limited", Limits: map[entitlements.LimitKey]int64{entitlements.LimitPublishedPostsMonthly: 1}}))
	_, err := srv.db.ExecContext(t.Context(), `CREATE FUNCTION reject_usage_settlement() RETURNS trigger LANGUAGE plpgsql AS $$
		BEGIN RAISE EXCEPTION 'usage settlement unavailable'; END $$;
		CREATE TRIGGER reject_usage_settlement BEFORE UPDATE OF state ON monthly_usage_reservations FOR EACH ROW
		WHEN (NEW.state = 'committed') EXECUTE FUNCTION reject_usage_settlement();
		-- NewNoFK sessions run in replica mode, which skips ordinary triggers.
		ALTER TABLE monthly_usage_reservations ENABLE ALWAYS TRIGGER reject_usage_settlement`)
	require.NoError(t, err)
	require.NoError(t, srv.publishPublication(t))
	var publication models.Publication
	require.NoError(t, srv.db.NewSelect().Model(&publication).Where("id = ?", "publication-1").Scan(t.Context()))
	require.Equal(t, models.PublicationStatusPublished, publication.Status)
	var rendition models.Rendition
	require.NoError(t, srv.db.NewSelect().Model(&rendition).Where("id = ?", "rendition-1").Scan(t.Context()))
	require.Equal(t, models.RenditionStatusPublished, rendition.Status)
	require.Equal(t, "confirmed-remote-post", rendition.ExternalID)
	require.Equal(t, 1, adapter.publishCalls)
	var receipt models.MonthlyUsageReservation
	require.NoError(t, srv.db.NewSelect().Model(&receipt).Scan(t.Context()))
	require.Equal(t, "held", receipt.State, "failed accounting must retain conservative quota exposure")
}

func TestPublicationSegmentLoadFailureDoesNotFallBackToSingleBodyPublish(t *testing.T) {
	adapter := &fakePublisherAdapter{externalID: "unexpected-post"}
	srv := newPublisherLifecycleTestServer(t, adapter)
	ctx, payload := srv.authorizedPublicationJob(t)
	_, err := srv.db.ExecContext(ctx, "ALTER TABLE rendition_segments RENAME TO rendition_segments_unavailable")
	require.NoError(t, err)

	err = srv.service.HandlePublishPublicationJob(ctx, payload)

	require.ErrorContains(t, err, "rendition_segments")
	require.Zero(t, adapter.publishCalls, "a failed thread read must not publish the flattened body")
}

func TestScheduledThreadsVideoChecksStoredFileBeforePublishing(t *testing.T) {
	t.Parallel()
	for _, state := range []string{"missing", "trashed", "ready", "storage unavailable"} {
		t.Run(state, func(t *testing.T) {
			ctx := t.Context()
			adapter := &fakePublisherAdapter{}
			srv := newProviderLifecycleTestServer(t, testdb.New(t), adapter, "threads", models.ContentProfileShortVideo, "threads_basic threads_content_publish")
			storage := mediastore.NewLocalStorage(t.TempDir(), "https://media.example")
			srv.service.SetStorage(storage)
			srv.service.SetPublicMediaURL("https://media.example")
			video := models.MediaAttachment{
				ID: "video", WorkspaceID: "ws-1", FilePath: "media/clip.mp4", FileHash: "clip",
				MimeType: "video/mp4", Size: 4, ProcessingStatus: "ready", RetentionClass: "temporary",
			}
			if state != "missing" {
				_, err := storage.Save(ctx, "clip.mp4", strings.NewReader("clip"))
				require.NoError(t, err)
			}
			if state == "trashed" {
				video.TrashedAt = time.Now().UTC()
			}
			_, err := srv.db.NewUpdate().Model((*models.Rendition)(nil)).Set("output_profile = ?", "threads.video").Set("target_key = ?", "threads").Where("id = ?", "rendition-1").Exec(ctx)
			require.NoError(t, err)
			for _, row := range []any{
				&video,
				&models.PublicationSegment{ID: "source", PublicationID: "publication-1", Body: "Launch update"},
				&models.RenditionSegment{ID: "output", RenditionID: "rendition-1", PublicationSegmentID: "source", Body: "Launch update", Status: models.RenditionStatusReady},
				&models.RenditionSegmentMedia{RenditionSegmentID: "output", MediaID: video.ID, Role: "attachment"},
			} {
				_, err := srv.db.NewInsert().Model(row).Exec(ctx)
				require.NoError(t, err)
			}
			if state == "ready" {
				// The receipt remains authoritative if the file disappears
				// after the provider has received the post.
				pending := &pendingPublisherAdapter{fakePublisherAdapter: adapter}
				platformtest.Add(&srv.service.Adapters, "threads", pending)
				var continuation *RetryableError
				require.ErrorAs(t, srv.publishPublication(t), &continuation)
				require.Equal(t, "provider_submission_pending", continuation.Failure.Code)
				require.NoError(t, storage.Delete(ctx, "clip.mp4"))
				pending.published = true
				_, err = srv.db.NewUpdate().Model((*models.ProviderWriteAttempt)(nil)).Set("reconcile_after = ?", time.Now().Add(-time.Minute)).Where("rendition_id = ?", "rendition-1").Exec(ctx)
				require.NoError(t, err)
			}
			if state == "storage unavailable" {
				srv.service.SetStorage(&fakePublisherStorage{openErr: context.DeadlineExceeded})
				var unavailable *RetryableError
				require.ErrorAs(t, srv.publishPublication(t), &unavailable)
				require.Equal(t, "media_storage_unavailable", unavailable.Failure.Code)
				require.Zero(t, adapter.publishCalls)
				return
			}
			require.NoError(t, srv.publishPublication(t))
			var result models.Rendition
			require.NoError(t, srv.db.NewSelect().Model(&result).Where("id = ?", "rendition-1").Scan(ctx))
			if state == "ready" {
				require.Equal(t, models.RenditionStatusPublished, result.Status, result.ErrorMessage)
				require.Equal(t, 1, adapter.publishCalls)
				return
			}
			require.Zero(t, adapter.publishCalls)
			require.Equal(t, models.RenditionStatusFailed, result.Status)
			require.Equal(t, FailureActionEdit, result.ErrorAction, result.ErrorMessage)
			require.False(t, result.ErrorRetryable)
			require.Contains(t, result.ErrorMessage, "video")
			require.NotContains(t, result.ErrorMessage, "reconnect")
			if state == "missing" {
				require.Contains(t, result.ErrorMessage, "missing")
				require.Contains(t, result.ErrorMessage, "upload")
			} else {
				require.Contains(t, result.ErrorMessage, "Trash")
			}
		})
	}
}
