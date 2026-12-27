package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

const pipelinePublicationID = "pipeline-publication"

func seedPipelinePublication(t *testing.T, db *bun.DB, status string) {
	t.Helper()
	_, err := db.NewInsert().Model(&models.Publication{
		ID: pipelinePublicationID, WorkspaceID: "ws-1", CreatedByID: "user-1", Title: "Pipeline",
		SourceText: "Pipeline body", SourceContent: "Pipeline body", ContentProfile: models.ContentProfileShortText,
		Status: status, Revision: 1, MetadataJSON: "{}", ReleasePlanJSON: "{}",
	}).Exec(t.Context())
	require.NoError(t, err)
}

func seedPipelineRendition(t *testing.T, db *bun.DB, id, targetKey, status string, position int) {
	t.Helper()
	_, err := db.NewInsert().Model(&models.Rendition{
		ID: id, PublicationID: pipelinePublicationID, SocialAccountID: "account-1", TargetKey: targetKey,
		Platform: "x", Profile: models.ContentProfileShortText, Body: "Destination " + id, SettingsJSON: "{}",
		Status: status, Position: position,
	}).Exec(t.Context())
	require.NoError(t, err)
}

func seedPipelineJob(t *testing.T, db *bun.DB, id, renditionID, status string, runAt time.Time) {
	t.Helper()
	payload := map[string]string{"publication_id": pipelinePublicationID}
	if renditionID != "" {
		payload["rendition_id"] = renditionID
	}
	job, err := jobregistry.NewJob(jobTypePublishPublication, mustJSON(payload), runAt)
	require.NoError(t, err)
	job.ID = id
	job.ScopeID = pipelinePublicationID
	job.Status = status
	_, err = db.NewInsert().Model(job).Exec(t.Context())
	require.NoError(t, err)
}

func seedPipelineAttempt(t *testing.T, db *bun.DB, id, jobID, renditionID, status string) {
	t.Helper()
	seedFKAuthorization(t, db, "auth-"+id, "ws-1", pipelinePublicationID, renditionID, "account-1", "x")
	_, err := db.NewInsert().Model(&models.ProviderWriteAttempt{
		ID: id, OperationID: "authorization:auth-" + id + ":" + renditionID + ":publish", AttemptNumber: 1,
		JobID: jobID, AuthorizationID: "auth-" + id, WorkspaceID: "ws-1", PublicationID: pipelinePublicationID,
		RenditionID: renditionID, SocialAccountID: "account-1", TargetKey: "x", Provider: "x", Operation: "publish",
		PayloadFingerprint: "sha256:fingerprint", Status: status, SubmissionState: "accepted", RetrySafety: "never",
	}).Exec(t.Context())
	require.NoError(t, err)
}

func pipelineJobExists(t *testing.T, db *bun.DB, id string) bool {
	t.Helper()
	exists, err := db.NewSelect().Model((*models.Job)(nil)).Where("id = ?", id).Exists(t.Context())
	require.NoError(t, err)
	return exists
}

// A failed destination can be sent again whatever the others are doing, and
// the others keep their jobs (#643).
func TestRetryLeavesSiblingDestinationsAlone(t *testing.T) {
	t.Parallel()
	retryAll := func(ctx context.Context, app publicationApplication) (string, error) {
		return app.RetryFailedRenditions(ctx, "user-1", pipelinePublicationID)
	}
	retryOne := func(ctx context.Context, app publicationApplication) (string, error) {
		return app.RetryRendition(ctx, "user-1", pipelinePublicationID, "account-1", "x:failed")
	}
	for _, tc := range []struct {
		name          string
		retry         func(context.Context, publicationApplication) (string, error)
		sibling       string
		post, wantNow string
	}{
		{"all, sibling scheduled for later", retryAll, models.RenditionStatusScheduled, models.PublicationStatusFailed, models.PublicationStatusScheduled},
		{"one, sibling scheduled for later", retryOne, models.RenditionStatusScheduled, models.PublicationStatusFailed, models.PublicationStatusScheduled},
		{"all, sibling still processing", retryAll, models.RenditionStatusPublishing, models.PublicationStatusPublishing, models.PublicationStatusPublishing},
		{"one, sibling still processing", retryOne, models.RenditionStatusPublishing, models.PublicationStatusPublishing, models.PublicationStatusPublishing},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			srv := newMCPTestServer(t)
			ctx := t.Context()
			seedPipelinePublication(t, srv.db, tc.post)
			later := time.Now().UTC().Add(2 * time.Hour)
			seedPipelineRendition(t, srv.db, "rendition-failed", "x:failed", models.RenditionStatusFailed, 0)
			seedPipelineRendition(t, srv.db, "rendition-later", "x:later", tc.sibling, 1)
			seedPipelineAttempt(t, srv.db, "rejected-attempt", "", "rendition-failed", providerwrite.StatusDefiniteFailure)
			_, err := srv.db.NewInsert().Model(&models.ProviderDelivery{
				ID: "delivery-failed", WorkspaceID: "ws-1", PublicationID: pipelinePublicationID, RenditionID: "rendition-failed",
				SocialAccountID: "account-1", TargetKey: "x:failed", Provider: "x", State: providerwrite.DeliveryRejected,
				CurrentAttemptID: "rejected-attempt", CurrentAttemptNumber: 1, CurrentAttemptCreatedAt: time.Now().UTC(),
				RetrySafety: string(platform.PublishRetrySafe),
			}).Exec(ctx)
			require.NoError(t, err)
			seedPipelineJob(t, srv.db, "job-later", "rendition-later", jobStatusPending, later)
			if tc.sibling == models.RenditionStatusPublishing {
				seedPipelineAttempt(t, srv.db, "processing-attempt", "job-later", "rendition-later", providerwrite.StatusSending)
			}
			seedPipelineJob(t, srv.db, "job-stale-retry", "rendition-failed", jobStatusPending, time.Now().UTC().Add(time.Hour))

			jobID, err := tc.retry(ctx, srv.handler.publicationHandler().publicationApplication())
			require.NoError(t, err)

			require.True(t, pipelineJobExists(t, srv.db, "job-later"), "a sibling destination keeps its own job")
			require.False(t, pipelineJobExists(t, srv.db, "job-stale-retry"), "the retry replaces the automatic one")
			var job models.Job
			require.NoError(t, srv.db.NewSelect().Model(&job).Where("id = ?", jobID).Scan(ctx))
			require.Equal(t, "rendition-failed", jobRenditionID(job))
			var retried models.Rendition
			require.NoError(t, srv.db.NewSelect().Model(&retried).Where("id = ?", "rendition-failed").Scan(ctx))
			require.Equal(t, models.RenditionStatusScheduled, retried.Status)
			var post models.Publication
			require.NoError(t, srv.db.NewSelect().Model(&post).Where("id = ?", pipelinePublicationID).Scan(ctx))
			require.Equal(t, tc.wantNow, post.Status)
		})
	}
}

func TestDeletePartiallyPublishedFailedPublication(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name             string
		acceptedSubject  string
		wantDeleted      bool
		wantErrorMessage string
	}{
		{name: "accepted subject already published", acceptedSubject: "rendition-published", wantDeleted: true},
		{name: "accepted subject still unpublished", acceptedSubject: "rendition-failed", wantErrorMessage: errPublicationAlreadyProcessing.Error()},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			srv := newMCPTestServer(t)
			ctx := t.Context()
			seedPipelinePublication(t, srv.db, models.PublicationStatusFailed)
			seedPipelineRendition(t, srv.db, "rendition-published", "x:published", models.RenditionStatusPublished, 0)
			seedPipelineRendition(t, srv.db, "rendition-failed", "x:failed", models.RenditionStatusFailed, 1)
			seedPipelineJob(t, srv.db, "job-failed", "", "failed", time.Now().UTC())
			seedPipelineAttempt(t, srv.db, "accepted", "job-failed", tc.acceptedSubject, providerwrite.StatusAccepted)

			err := srv.handler.publicationHandler().publicationApplication().Delete(ctx, "user-1", pipelinePublicationID, 1)
			exists, existsErr := srv.db.NewSelect().Model((*models.Publication)(nil)).Where("id = ?", pipelinePublicationID).Exists(ctx)
			require.NoError(t, existsErr)
			if tc.wantDeleted {
				require.NoError(t, err)
				require.False(t, exists)
				return
			}
			require.ErrorContains(t, err, tc.wantErrorMessage)
			require.True(t, exists)
		})
	}
}

// installationScopedAuthenticator carries an installation identity past the
// REST scope map, which today refuses these operations to external-app tokens
// outright. The handler guard must still hold if that map later admits them.
type installationScopedAuthenticator struct{}

func (installationScopedAuthenticator) AuthenticateBearer(context.Context, string) (*middleware.Principal, error) {
	return &middleware.Principal{UserID: "user-1", WorkspaceID: "workspace-1", TokenID: "installation-token", InstallationID: "installation-1"}, nil
}

func TestExternalApplicationLifecycleActionsRequireEveryDestinationGrant(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	ctx := t.Context()
	seedFKWorkspace(t, db, "workspace-1", "", "user-1")
	seedFKInstallation(t, db)
	seedHandlerAccount(t, db, "account-1", "x")
	seedHandlerAccount(t, db, "account-2", "x")
	for _, model := range []any{
		&models.ExternalAppWorkspaceGrant{InstallationID: "installation-1", WorkspaceID: "workspace-1"},
		&models.WorkspaceMember{WorkspaceID: "workspace-1", UserID: "user-1", Role: models.WorkspaceRoleAdmin},
		&models.Publication{
			ID: "publication-1", WorkspaceID: "workspace-1", CreatedByID: "user-1", Title: "Failed", SourceText: "Body",
			SourceContent: "Body", ContentProfile: models.ContentProfileShortText, Status: models.PublicationStatusFailed,
			Revision: 1, MetadataJSON: "{}", ReleasePlanJSON: "{}",
		},
		&models.ExternalAppAccountGrant{InstallationID: "installation-1", WorkspaceID: "workspace-1", SocialAccountID: "account-2"},
	} {
		_, err := db.NewInsert().Model(model).Exec(ctx)
		require.NoError(t, err)
	}
	seedHandlerRendition(t, db, "rendition-1", "publication-1", "account-1", "x", "Ungranted destination", models.RenditionStatusFailed)
	seedHandlerRendition(t, db, "rendition-2", "publication-1", "account-2", "x", "Granted destination", models.RenditionStatusPublished)

	server := echo.New()
	api := humaecho.NewV4WithGroup(server, server.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	NewPublicationHandler(db, installationScopedAuthenticator{}, nil).RegisterRoutes(api)
	invoke := func(method, path, body string) *httptest.ResponseRecorder {
		request := httptest.NewRequestWithContext(ctx, method, "/api/v1"+path, bytes.NewBufferString(body))
		request.Header.Set("Authorization", "Bearer external-token")
		request.Header.Set("Content-Type", "application/json")
		response := httptest.NewRecorder()
		server.ServeHTTP(response, request)
		return response
	}
	for _, action := range []struct{ name, method, path, body string }{
		{"retry destination", http.MethodPost, "/publications/publication-1/renditions/account-1/retry", ""},
		{"retry failed destinations", http.MethodPost, "/publications/publication-1/retry-failed", ""},
		{"reply through granted destination", http.MethodPost, "/renditions/rendition-2/reply", `{"body":"Thanks","parent_id":"external-1"}`},
		{"delete publication", http.MethodDelete, "/publications/publication-1?confirm=true&expected_revision=1", ""},
		{"delete percent-encoded publication", http.MethodDelete, "/publications/publication%2D1?confirm=true&expected_revision=1", ""},
		{"delete destination", http.MethodDelete, "/publications/publication-1/renditions/account-2?confirm=true&expected_revision=1", ""},
		{"dismiss failure", http.MethodPost, "/publications/publication-1/failure-dismissal", ""},
		{"restore failure", http.MethodDelete, "/publications/publication-1/failure-dismissal", ""},
	} {
		response := invoke(action.method, action.path, action.body)
		require.Equal(t, http.StatusForbidden, response.Code, "%s: %s", action.name, response.Body.String())
		require.Contains(t, response.Body.String(), "not granted every social account", action.name)
	}
	batch := invoke(http.MethodPost, "/publications/batch-delete", `{"workspace_id":"workspace-1","confirm":true,"publications":[{"id":"publication-1","expected_revision":1}]}`)
	require.Equal(t, http.StatusOK, batch.Code, batch.Body.String())
	var result BatchDeletePublicationsResult
	require.NoError(t, json.Unmarshal(batch.Body.Bytes(), &result))
	require.Equal(t, []string{}, result.DeletedIDs)
	require.Len(t, result.Failed, 1)
	require.Equal(t, 403, result.Failed[0].Status)
	require.Equal(t, problemAccountNotGranted, result.Failed[0].Code)
	count, err := db.NewSelect().Model((*models.Job)(nil)).Count(ctx)
	require.NoError(t, err)
	require.Zero(t, count, "denied actions must not queue work")
	var unchanged models.Publication
	require.NoError(t, db.NewSelect().Model(&unchanged).Where("id = ?", "publication-1").Scan(ctx))
	require.True(t, unchanged.FailureDismissedAt.IsZero())

	_, err = db.NewInsert().Model(&models.ExternalAppAccountGrant{InstallationID: "installation-1", WorkspaceID: "workspace-1", SocialAccountID: "account-1"}).Exec(ctx)
	require.NoError(t, err)
	response := invoke(http.MethodPost, "/publications/publication-1/failure-dismissal", "")
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
}

type statusFlipHook struct {
	db    *bun.DB
	fired atomic.Bool
}

func (hook *statusFlipHook) BeforeQuery(ctx context.Context, event *bun.QueryEvent) context.Context {
	if strings.HasPrefix(event.Query, "UPDATE") && strings.Contains(event.Query, "failure_dismissed_at") &&
		hook.fired.CompareAndSwap(false, true) {
		// A retry commits between the dismissal read and its write.
		_, _ = hook.db.NewUpdate().Model((*models.Publication)(nil)).
			Set("status = ?", models.PublicationStatusScheduled).
			Where("id = ?", pipelinePublicationID).Exec(ctx)
	}
	return ctx
}

func (*statusFlipHook) AfterQuery(context.Context, *bun.QueryEvent) {}

func TestFailureDismissalDoesNotOverwriteConcurrentRetry(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServer(t)
	seedPipelinePublication(t, srv.db, models.PublicationStatusFailed)
	srv.db.AddQueryHook(&statusFlipHook{db: srv.db})
	handler := srv.handler.publicationHandler()
	handler.auth = testAuthenticator{}
	server := echo.New()
	handler.RegisterRoutes(humaecho.NewV4WithGroup(server, server.Group("/api/v1"), huma.DefaultConfig("Test", "1")))

	response := publicationApplicationRequest(t.Context(), t, server, http.MethodPost, "/api/v1/publications/"+pipelinePublicationID+"/failure-dismissal", map[string]any{})
	require.Equal(t, http.StatusConflict, response.Code, response.Body.String())
	var stored models.Publication
	require.NoError(t, srv.db.NewSelect().Model(&stored).Where("id = ?", pipelinePublicationID).Scan(t.Context()))
	require.Equal(t, models.PublicationStatusScheduled, stored.Status)
	require.True(t, stored.FailureDismissedAt.IsZero(), "a retried Publication must not become a dismissed failure")
}

func TestReschedulingQueuedPublicationChargesMonthlyUsageOnceAndCancelReportsRevision(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServer(t)
	ctx := t.Context()
	handler := srv.handler.publicationHandler()
	handler.entitlement = entitlements.NewStaticService(entitlements.PlanSnapshot{Limits: map[entitlements.LimitKey]int64{entitlements.LimitScheduledPostsMonthly: 1}})
	scheduledAt := time.Now().UTC().Add(time.Hour)
	publication, err := handler.publicationApplication().Create(ctx, "user-1", CreatePublicationBody{
		WorkspaceID: "ws-1", ContentProfile: models.ContentProfileShortText, SourceText: "Only scheduled post this month",
		ScheduledAt: &scheduledAt, SocialAccountIDs: []string{"account-1"},
	})
	require.NoError(t, err)
	for range 2 {
		current, err := handler.publicationApplication().Get(ctx, "user-1", publication.ID)
		require.NoError(t, err)
		_, err = handler.publicationApplication().Schedule(ctx, "user-1", publication.ID, current.Revision, providerreadiness.ExecutionIntentProduction)
		require.NoError(t, err, "re-queuing an already scheduled post uses its existing reservation")
	}
	usage, err := handler.usage.CurrentMonthly(ctx, "ws-1", entitlements.LimitScheduledPostsMonthly, scheduledAt)
	require.NoError(t, err)
	require.Equal(t, int64(1), usage)

	handler.auth = testAuthenticator{}
	server := echo.New()
	handler.RegisterRoutes(humaecho.NewV4WithGroup(server, server.Group("/api/v1"), huma.DefaultConfig("Test", "1")))
	current, err := handler.publicationApplication().Get(ctx, "user-1", publication.ID)
	require.NoError(t, err)
	response := publicationApplicationRequest(ctx, t, server, http.MethodPost, "/api/v1/publications/"+publication.ID+"/cancel", map[string]any{"expected_revision": current.Revision})
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	var output struct {
		Revision int `json:"revision"`
	}
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &output))
	var stored models.Publication
	require.NoError(t, srv.db.NewSelect().Model(&stored).Where("id = ?", publication.ID).Scan(ctx))
	require.Equal(t, stored.Revision, output.Revision)
	require.Equal(t, models.PublicationStatusDraft, stored.Status)
}

func TestScheduleWithoutTimeFailsBeforeQuotaRead(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServer(t)
	handler := srv.handler.publicationHandler()
	handler.usage = nil // Any usage read would report temporary unavailability.
	publication, err := handler.publicationApplication().Create(t.Context(), "user-1", CreatePublicationBody{
		WorkspaceID: "ws-1", ContentProfile: models.ContentProfileShortText, SourceText: "Unscheduled draft",
		SocialAccountIDs: []string{"account-1"},
	})
	require.NoError(t, err)
	_, err = handler.publicationApplication().Schedule(t.Context(), "user-1", publication.ID, publication.Revision, providerreadiness.ExecutionIntentProduction)
	require.ErrorIs(t, err, errPublicationScheduleRequired)
}

func TestReplyRejectsDroppedMediaAndMissingParent(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServer(t)
	seedPipelinePublication(t, srv.db, models.PublicationStatusPublished)
	seedPipelineRendition(t, srv.db, "rendition-unpublished", "x", models.RenditionStatusDraft, 0)
	handler := srv.handler.publicationHandler()
	handler.auth = testAuthenticator{}
	server := echo.New()
	handler.RegisterRoutes(humaecho.NewV4WithGroup(server, server.Group("/api/v1"), huma.DefaultConfig("Test", "1")))

	response := publicationApplicationRequest(t.Context(), t, server, http.MethodPost, "/api/v1/renditions/rendition-unpublished/reply",
		map[string]any{"body": "With media", "parent_id": "external-1", "media": []map[string]any{{"media_id": "media-1"}}})
	require.Equal(t, http.StatusBadRequest, response.Code, response.Body.String())
	require.Contains(t, response.Body.String(), "replies can't include media here")

	response = publicationApplicationRequest(t.Context(), t, server, http.MethodPost, "/api/v1/renditions/rendition-unpublished/reply",
		map[string]any{"body": "No parent"})
	require.Equal(t, http.StatusConflict, response.Code, response.Body.String())
	count, err := srv.db.NewSelect().Model((*models.Job)(nil)).Where("scope_id = ?", pipelinePublicationID).Count(t.Context())
	require.NoError(t, err)
	require.Zero(t, count)
}

func TestAcceptedPublishedAttemptBlocksEditButAllowsDelete(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServer(t)
	ctx := t.Context()
	seedPipelinePublication(t, srv.db, models.PublicationStatusScheduled)
	seedPipelineRendition(t, srv.db, "rendition-published", "x", models.RenditionStatusPublished, 0)
	seedPipelineRendition(t, srv.db, "rendition-pending", "x:pending", models.RenditionStatusScheduled, 1)
	_, err := srv.db.NewInsert().Model(&models.Job{
		ID: "job-partial", Type: jobTypePublishPublication, ScopeID: pipelinePublicationID,
		Payload: `{"publication_id":"` + pipelinePublicationID + `"}`, Status: jobStatusPending, RunAt: time.Now().UTC().Add(time.Hour),
	}).Exec(ctx)
	require.NoError(t, err)
	seedFKAuthorization(t, srv.db, "auth-1", "ws-1", pipelinePublicationID, "rendition-published", "account-1", "x:account-1")
	_, err = srv.db.NewInsert().Model(&models.ProviderWriteAttempt{
		ID: "attempt-accepted", OperationID: "authorization:auth-1:rendition-published:publish",
		AuthorizationID: "auth-1", JobID: "job-partial", WorkspaceID: "ws-1",
		PublicationID: pipelinePublicationID, RenditionID: "rendition-published",
		SocialAccountID: "account-1", TargetKey: "x:account-1", Provider: "x", Operation: "publish",
		AttemptNumber: 1, Status: providerwrite.StatusAccepted, SubmissionState: "accepted", RetrySafety: "never", PayloadFingerprint: "sha256:fp",
		ExternalID: "ext-1", CreatedAt: time.Now().UTC(), UpdatedAt: time.Now().UTC(),
	}).Exec(ctx)
	require.NoError(t, err)

	handler := srv.handler.publicationHandler()
	// Editing a scheduled publication with an accepted write must stay blocked
	// so replaceAllPublicationRenditions cannot wipe the published rendition.
	err = srv.db.RunInTx(ctx, nil, func(txCtx context.Context, tx bun.Tx) error {
		_, loadErr := handler.loadPublicationForMutationTx(txCtx, tx, pipelinePublicationID)
		return loadErr
	})
	require.ErrorIs(t, err, errPublicationAlreadyProcessing)

	// Deleting a partially published publication remains allowed once the
	// accepted rendition is persisted as published.
	err = srv.db.RunInTx(ctx, nil, func(txCtx context.Context, tx bun.Tx) error {
		_, loadErr := handler.loadPublicationForDeleteTx(txCtx, tx, pipelinePublicationID, models.PublicationStatusFailed)
		return loadErr
	})
	require.NoError(t, err)
}
