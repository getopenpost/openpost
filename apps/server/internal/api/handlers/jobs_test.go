package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/apitokens"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

type jobsTestServer struct {
	echo *echo.Echo
	db   *bun.DB
}

func newJobsTestServer(t *testing.T) *jobsTestServer {
	return newJobsTestServerWithAuthenticator(t, testAuthenticator{})
}

func newJobsTestServerWithAuthenticator(t *testing.T, authenticator middleware.Authenticator) *jobsTestServer {
	t.Helper()

	db := testdb.New(t)
	ctx := context.Background()
	users := []models.User{
		{ID: "user-1", Email: "user@example.com", PasswordHash: "hash"},
		{ID: "user-2", Email: "other@example.com", PasswordHash: "hash"},
		{ID: "admin-1", Email: "admin@example.com", PasswordHash: "hash", IsAdmin: true},
	}
	for index := range users {
		_, err := db.NewInsert().Model(&users[index]).Exec(ctx)
		require.NoError(t, err)
	}
	_, err := db.NewInsert().Model(&models.Workspace{ID: "ws-1", Name: "Launch"}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Workspace{ID: "ws-2", Name: "Other"}).Exec(ctx)
	require.NoError(t, err)
	members := []models.WorkspaceMember{
		{WorkspaceID: "ws-1", UserID: "user-1", Role: models.WorkspaceRoleAdmin},
		{WorkspaceID: "ws-2", UserID: "user-2", Role: models.WorkspaceRoleAdmin},
		{WorkspaceID: "ws-1", UserID: "admin-1", Role: models.WorkspaceRoleAdmin},
	}
	_, err = db.NewInsert().Model(&members).Exec(ctx)
	require.NoError(t, err)

	publications := []models.Publication{
		{ID: "publication-1", WorkspaceID: "ws-1", CreatedByID: "user-1", SourceText: "one", Status: models.PublicationStatusScheduled},
		{ID: "publication-2", WorkspaceID: "ws-1", CreatedByID: "user-1", SourceText: "two", Status: models.PublicationStatusScheduled},
		{ID: "publication-3", WorkspaceID: "ws-1", CreatedByID: "user-1", SourceText: "three", Status: models.PublicationStatusScheduled},
		{ID: "publication-4", WorkspaceID: "ws-1", CreatedByID: "user-1", SourceText: "four", Status: models.PublicationStatusScheduled},
		{ID: "publication-foreign", WorkspaceID: "ws-2", CreatedByID: "user-2", SourceText: "foreign", Status: models.PublicationStatusScheduled},
	}
	_, err = db.NewInsert().Model(&publications).Exec(ctx)
	require.NoError(t, err)

	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	NewJobHandler(db, authenticator).RegisterRoutes(api)
	return &jobsTestServer{echo: e, db: db}
}

type jobsAuthenticator struct{}

func (jobsAuthenticator) AuthenticateBearer(_ context.Context, token string) (*middleware.Principal, error) {
	switch token {
	case "browser-session":
		return &middleware.Principal{UserID: "user-1", Email: "user@example.com", SessionID: "session-1"}, nil
	case "foreign-browser-session":
		return &middleware.Principal{UserID: "user-2", Email: "other@example.com", SessionID: "session-2"}, nil
	case "admin-session":
		return &middleware.Principal{UserID: "admin-1", Email: "admin@example.com", SessionID: "admin-session"}, nil
	case "api-read-ws-1":
		return &middleware.Principal{UserID: "user-1", Email: "user@example.com", Scope: apitokens.ScopeAPIRead, WorkspaceID: "ws-1", TokenID: "api-read-ws-1"}, nil
	case "api-write-ws-1":
		return &middleware.Principal{UserID: "user-1", Email: "user@example.com", Scope: apitokens.ScopeAPIWrite, WorkspaceID: "ws-1", TokenID: "api-write-ws-1"}, nil
	case "api-read-ws-2":
		return &middleware.Principal{UserID: "user-1", Email: "user@example.com", Scope: apitokens.ScopeAPIRead, WorkspaceID: "ws-2", TokenID: "api-read-ws-2"}, nil
	default:
		return nil, apitokens.ErrInvalidToken
	}
}

func TestListJobsCountsFilteredWorkspaceScope(t *testing.T) {
	t.Parallel()

	srv := newJobsTestServer(t)
	srv.seedJobs(t)

	resp := srv.getJSON(t, "/api/v1/jobs?workspace_id=ws-1&status=pending&limit=1")

	require.Equal(t, http.StatusOK, resp.Code, resp.Body.String())
	require.Equal(t, "2", resp.Header().Get("X-Total-Count"))
	require.Equal(t, "1", resp.Header().Get("X-Limit"))
	require.Equal(t, "0", resp.Header().Get("X-Offset"))
	require.Equal(t, "1", resp.Header().Get("X-Next-Offset"))
	require.Equal(t, "true", resp.Header().Get("X-Has-More"))

	var out []JobResponse
	require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &out))
	require.Len(t, out, 1)
	require.Equal(t, "pending", out[0].Status)
	require.Equal(t, "", out[0].Payload)
}

func TestListJobsCursorFeedWalksNewestFirstWithoutRepeats(t *testing.T) {
	t.Parallel()

	srv := newJobsTestServer(t)
	srv.seedJobs(t)

	first := srv.getJSON(t, "/api/v1/jobs?workspace_id=ws-1&limit=3")
	require.Equal(t, http.StatusOK, first.Code, first.Body.String())
	require.Equal(t, "4", first.Header().Get("X-Total-Count"))
	require.Equal(t, "true", first.Header().Get("X-Has-More"))
	var firstPage []JobResponse
	require.NoError(t, json.Unmarshal(first.Body.Bytes(), &firstPage))
	require.Len(t, firstPage, 3)

	next := srv.getJSON(t, "/api/v1/jobs?workspace_id=ws-1&limit=3&cursor="+first.Header().Get("X-Next-Cursor"))
	require.Equal(t, http.StatusOK, next.Code, next.Body.String())
	require.Equal(t, "false", next.Header().Get("X-Has-More"))
	require.Empty(t, next.Header().Get("X-Next-Cursor"))
	var nextPage []JobResponse
	require.NoError(t, json.Unmarshal(next.Body.Bytes(), &nextPage))
	require.Len(t, nextPage, 1)

	ids := make([]string, 0, len(firstPage)+len(nextPage))
	for _, job := range append(firstPage, nextPage...) {
		ids = append(ids, job.ID)
	}
	require.Equal(t, []string{"job-4", "job-3", "job-2", "job-1"}, ids)
}

// A post to several accounts has a delivery job for each, so a job says which
// account's network it serves.
func TestDeliveryJobsNameTheirDestination(t *testing.T) {
	t.Parallel()

	srv := newJobsTestServer(t)
	srv.seedJobs(t)
	seedJobDestination(t, srv, "rendition-tiktok", "tiktok")
	seedJobDestination(t, srv, "rendition-instagram", "instagram")

	list := srv.getJSON(t, "/api/v1/jobs?workspace_id=ws-1&status=failed")
	require.Equal(t, http.StatusOK, list.Code, list.Body.String())
	var jobs []JobResponse
	require.NoError(t, json.Unmarshal(list.Body.Bytes(), &jobs))
	networks := map[string]string{}
	for _, job := range jobs {
		if job.RenditionID != "" {
			networks[job.RenditionID] = job.Platform
		}
	}
	require.Equal(t, map[string]string{"rendition-tiktok": "tiktok", "rendition-instagram": "instagram"}, networks)

	one := srv.getJSON(t, "/api/v1/jobs/job-rendition-tiktok")
	require.Equal(t, http.StatusOK, one.Code, one.Body.String())
	var job JobResponse
	require.NoError(t, json.Unmarshal(one.Body.Bytes(), &job))
	require.Equal(t, "tiktok", job.Platform)
}

func seedJobDestination(t *testing.T, srv *jobsTestServer, renditionID, network string) {
	t.Helper()
	now := time.Date(2026, 7, 1, 12, 0, 0, 0, time.UTC)
	for _, row := range []any{
		&models.SocialAccount{
			ID: "account-" + network, WorkspaceID: "ws-1", Slug: network, Platform: network,
			AccountID: "provider-" + network, AccessTokenEnc: []byte("token"), IsActive: true, CreatedAt: now,
		},
		&models.Rendition{
			ID: renditionID, PublicationID: "publication-1", SocialAccountID: "account-" + network,
			TargetKey: network, Platform: network, Status: models.RenditionStatusFailed, CreatedAt: now, UpdatedAt: now,
		},
		&models.Job{
			ID: "job-" + renditionID, Type: jobTypePublishPublication, ScopeID: "publication-1",
			Payload: `{"publication_id":"publication-1","rendition_id":"` + renditionID + `"}`,
			Status:  "failed", RunAt: now, MaxAttempts: 3,
		},
	} {
		_, err := srv.db.NewInsert().Model(row).Exec(t.Context())
		require.NoError(t, err)
	}
}

func TestGetJobAllowsWorkspaceBoundAPIReadAndWriteTokens(t *testing.T) {
	t.Parallel()

	srv := newJobsTestServerWithAuthenticator(t, jobsAuthenticator{})
	srv.seedJobs(t)

	readResp := srv.getJSONWithToken(t, "/api/v1/jobs/job-1", "api-read-ws-1")
	require.Equal(t, http.StatusOK, readResp.Code, readResp.Body.String())
	writeResp := srv.getJSONWithToken(t, "/api/v1/jobs/job-2", "api-write-ws-1")
	require.Equal(t, http.StatusOK, writeResp.Code, writeResp.Body.String())
	foreignResp := srv.getJSONWithToken(t, "/api/v1/jobs/job-1", "api-read-ws-2")
	require.Equal(t, http.StatusForbidden, foreignResp.Code, foreignResp.Body.String())

	var out JobResponse
	require.NoError(t, json.Unmarshal(readResp.Body.Bytes(), &out))
	require.Empty(t, out.Payload)
}

func TestGetJobIncludesPayloadOnlyForInstanceAdminBrowserSession(t *testing.T) {
	t.Parallel()

	srv := newJobsTestServerWithAuthenticator(t, jobsAuthenticator{})
	srv.seedJobs(t)

	resp := srv.getJSONWithToken(t, "/api/v1/jobs/job-1", "admin-session")

	require.Equal(t, http.StatusOK, resp.Code, resp.Body.String())
	var out JobResponse
	require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &out))
	require.JSONEq(t, `{"publication_id":"publication-1"}`, out.Payload)
}

func TestListJobsUsesCanonicalScopeForMigratedLegacyHistory(t *testing.T) {
	t.Parallel()
	srv := newJobsTestServer(t)
	ctx := t.Context()
	now := time.Date(2026, 7, 1, 12, 0, 0, 0, time.UTC)
	_, err := srv.db.NewInsert().Model(&models.Publication{
		ID: "publication-history", WorkspaceID: "ws-1", CreatedByID: "user-1", Title: "History",
		ContentProfile: models.ContentProfileShortText, SourceText: "History", SourceContent: "History",
		Status: models.PublicationStatusPublished,
	}).Exec(ctx)
	require.NoError(t, err)

	const legacyHistoryCount = 4
	jobs := make([]models.Job, 0, legacyHistoryCount+3)
	for index := range legacyHistoryCount {
		jobs = append(jobs, models.Job{
			ID: fmt.Sprintf("legacy-history-%04d", index), Type: jobTypePublishPost, ScopeID: "publication-history",
			Payload: `{"post_id":"retained-legacy-id"}`, Status: "completed",
			RunAt: now.Add(time.Duration(index) * time.Second), MaxAttempts: 3,
		})
	}
	jobs = append(jobs,
		models.Job{
			ID: "legacy-publication-history", Type: jobTypePublishPublication,
			Payload: `{"publication_id":"publication-history"}`, Status: "completed",
			RunAt: now.Add(legacyHistoryCount * time.Second), MaxAttempts: 3,
		},
		models.Job{
			ID: "legacy-foreign-history", Type: jobTypePublishPost, ScopeID: "publication-foreign",
			Payload: `{"post_id":"retained-foreign-id"}`, Status: "completed",
			RunAt: now.Add((legacyHistoryCount + 1) * time.Second), MaxAttempts: 3,
		},
		models.Job{
			ID: "legacy-nested-history", Type: jobTypePublishPost,
			Payload: `{"nested":{"post_id":"post-1"}}`, Status: "completed",
			RunAt: now.Add((legacyHistoryCount + 2) * time.Second), MaxAttempts: 3,
		},
	)
	_, err = srv.db.NewInsert().Model(&jobs).Exec(ctx)
	require.NoError(t, err)

	response := srv.getJSON(t, "/api/v1/jobs?workspace_id=ws-1&status=completed&limit=1")
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	require.Equal(t, fmt.Sprintf("%d", legacyHistoryCount+1), response.Header().Get("X-Total-Count"))
	var page []JobResponse
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &page))
	require.Len(t, page, 1)
	require.Equal(t, "legacy-publication-history", page[0].ID)
	require.Equal(t, "publication-history", page[0].PublicationID)
}

func (s *jobsTestServer) seedJobs(t *testing.T) {
	t.Helper()

	now := time.Date(2026, 7, 1, 12, 0, 0, 0, time.UTC)
	jobs := []models.Job{
		{ID: "job-1", Type: jobTypePublishPublication, ScopeID: "publication-1", Payload: `{"publication_id":"publication-1"}`, Status: "pending", RunAt: now.Add(time.Minute), MaxAttempts: 3},
		{ID: "job-2", Type: jobTypePublishPublication, ScopeID: "publication-2", Payload: `{"publication_id":"publication-2"}`, Status: "completed", RunAt: now.Add(2 * time.Minute), MaxAttempts: 3},
		{ID: "job-3", Type: jobTypePublishPublication, ScopeID: "publication-3", Payload: `{"publication_id":"publication-3"}`, Status: "pending", RunAt: now.Add(3 * time.Minute), MaxAttempts: 3},
		{ID: "job-4", Type: jobTypePublishPublication, ScopeID: "publication-4", Payload: `{"publication_id":"publication-4"}`, Status: "failed", RunAt: now.Add(4 * time.Minute), MaxAttempts: 3},
		{ID: "job-foreign", Type: jobTypePublishPublication, ScopeID: "publication-foreign", Payload: `{"publication_id":"publication-foreign"}`, Status: "pending", RunAt: now.Add(5 * time.Minute), MaxAttempts: 3},
	}
	_, err := s.db.NewInsert().Model(&jobs).Exec(context.Background())
	require.NoError(t, err)
}

func (s *jobsTestServer) getJSON(t *testing.T, path string) *httptest.ResponseRecorder {
	t.Helper()
	return s.getJSONWithToken(t, path, "web-token")
}

func (s *jobsTestServer) getJSONWithToken(t *testing.T, path, token string) *httptest.ResponseRecorder {
	t.Helper()

	req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, path, nil)
	req.Header.Set("Authorization", "Bearer "+token)
	rec := httptest.NewRecorder()
	s.echo.ServeHTTP(rec, req)
	return rec
}

func TestInboxCollectionAndReplyJobReceiptsStayWorkspaceScoped(t *testing.T) {
	t.Parallel()
	srv := newJobsTestServerWithAuthenticator(t, jobsAuthenticator{})
	for _, kind := range []string{"messages_sync", "message_send", "engagement_sync", "engagement_action", "engagement_review_action"} {
		job := models.Job{ID: "inbox-" + kind, Type: kind, ScopeID: "ws-1", Status: "pending", Payload: `{"body":"private reply"}`, RunAt: time.Now().UTC()}
		_, err := srv.db.NewInsert().Model(&job).Exec(t.Context())
		require.NoError(t, err)
		response := srv.getJSONWithToken(t, "/api/v1/jobs/"+job.ID, "browser-session")
		require.Equal(t, http.StatusOK, response.Code, response.Body.String())
		var receipt JobResponse
		require.NoError(t, json.Unmarshal(response.Body.Bytes(), &receipt))
		require.Equal(t, "pending", receipt.Status)
		require.Empty(t, receipt.Payload)
		foreign := srv.getJSONWithToken(t, "/api/v1/jobs/"+job.ID, "api-read-ws-2")
		require.Equal(t, http.StatusForbidden, foreign.Code, foreign.Body.String())
	}
	response := srv.getJSONWithToken(t, "/api/v1/jobs?workspace_id=ws-1", "browser-session")
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	var receipts []JobResponse
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &receipts))
	require.Len(t, receipts, 5)
}

func TestListJobsMatchesCoalesceScopeAcrossFiltersAndMutations(t *testing.T) {
	t.Parallel()
	srv := newJobsTestServerWithAuthenticator(t, jobsAuthenticator{})
	ctx := t.Context()

	accounts := []models.SocialAccount{
		{ID: "acct-ws-1", WorkspaceID: "ws-1", Platform: "x", AccountID: "x-1", Slug: "x-1", AccessTokenEnc: []byte{}, IsActive: true},
		{ID: "acct-ws-2", WorkspaceID: "ws-2", Platform: "x", AccountID: "x-2", Slug: "x-2", AccessTokenEnc: []byte{}, IsActive: true},
	}
	_, err := srv.db.NewInsert().Model(&accounts).Exec(ctx)
	require.NoError(t, err)

	base := time.Date(2026, 8, 1, 10, 0, 0, 0, time.UTC)
	jobs := []models.Job{
		// Inbox job with scope_id=ws-2 and account_id in ws-1: inbox_workspace (ws-2) must win.
		{ID: "j-inbox-ws2-acct1", Type: "engagement_sync", ScopeID: "ws-2", Payload: `{"account_id":"acct-ws-1"}`, Status: "completed", RunAt: base.Add(1 * time.Minute)},
		// Inbox job with missing workspace in scope_id and account_id in ws-1: falls back to acct-ws-1 (ws-1).
		{ID: "j-inbox-missing-acct1", Type: "engagement_sync", ScopeID: "ws-deleted", Payload: `{"account_id":"acct-ws-1"}`, Status: "failed", RunAt: base.Add(2 * time.Minute)},
		// Publish job with publication in ws-2 and account_id in ws-1: publication (ws-2) must win.
		{ID: "j-pub-ws2-acct1", Type: jobTypePublishPublication, ScopeID: "publication-foreign", Payload: `{"publication_id":"publication-foreign","account_id":"acct-ws-1"}`, Status: "completed", RunAt: base.Add(3 * time.Minute)},
		// Publish job with publication in ws-1 via payload only.
		{ID: "j-pub-ws1-payload", Type: jobTypePublishPublication, ScopeID: "", Payload: `{"publication_id":"publication-1"}`, Status: "completed", RunAt: base.Add(4 * time.Minute)},
		// Account-scoped job in ws-1.
		{ID: "j-acct-ws1", Type: "analytics_sync", ScopeID: "", Payload: `{"account_id":"acct-ws-1"}`, Status: "pending", RunAt: base.Add(5 * time.Minute)},
		// Unscoped job visible only to instance admin global view.
		{ID: "j-global-only", Type: "analytics_sweep", ScopeID: "", Payload: `{}`, Status: "completed", RunAt: base.Add(6 * time.Minute)},
	}
	_, err = srv.db.NewInsert().Model(&jobs).Exec(ctx)
	require.NoError(t, err)

	// Workspace 1 sees only j-acct-ws1, j-pub-ws1-payload, j-inbox-missing-acct1.
	resp := srv.getJSONWithToken(t, "/api/v1/jobs?workspace_id=ws-1", "browser-session")
	require.Equal(t, http.StatusOK, resp.Code, resp.Body.String())
	require.Equal(t, "3", resp.Header().Get("X-Total-Count"))
	var ws1Jobs []JobResponse
	require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &ws1Jobs))
	require.Equal(t, []string{"j-acct-ws1", "j-pub-ws1-payload", "j-inbox-missing-acct1"}, jobResponseIDs(ws1Jobs))

	// Status, category=publishing, run_from/run_before filters.
	pubResp := srv.getJSONWithToken(t, "/api/v1/jobs?workspace_id=ws-1&category=publishing", "browser-session")
	require.Equal(t, http.StatusOK, pubResp.Code, pubResp.Body.String())
	require.Equal(t, "1", pubResp.Header().Get("X-Total-Count"))
	var pubJobs []JobResponse
	require.NoError(t, json.Unmarshal(pubResp.Body.Bytes(), &pubJobs))
	require.Equal(t, []string{"j-pub-ws1-payload"}, jobResponseIDs(pubJobs))

	rangeURL := fmt.Sprintf("/api/v1/jobs?workspace_id=ws-1&run_from=%s&run_before=%s",
		base.Add(2*time.Minute).Format(time.RFC3339),
		base.Add(5*time.Minute).Format(time.RFC3339),
	)
	rangeResp := srv.getJSONWithToken(t, rangeURL, "browser-session")
	require.Equal(t, http.StatusOK, rangeResp.Code, rangeResp.Body.String())
	require.Equal(t, "2", rangeResp.Header().Get("X-Total-Count"))
	var rangeJobs []JobResponse
	require.NoError(t, json.Unmarshal(rangeResp.Body.Bytes(), &rangeJobs))
	require.Equal(t, []string{"j-pub-ws1-payload", "j-inbox-missing-acct1"}, jobResponseIDs(rangeJobs))

	// Global admin view sees all 6 jobs including unscoped j-global-only.
	adminResp := srv.getJSONWithToken(t, "/api/v1/jobs?limit=2", "admin-session")
	require.Equal(t, http.StatusOK, adminResp.Code, adminResp.Body.String())
	require.Equal(t, "6", adminResp.Header().Get("X-Total-Count"))
	var adminPage1 []JobResponse
	require.NoError(t, json.Unmarshal(adminResp.Body.Bytes(), &adminPage1))
	require.Equal(t, []string{"j-global-only", "j-acct-ws1"}, jobResponseIDs(adminPage1))

	adminNext := srv.getJSONWithToken(t, "/api/v1/jobs?limit=2&cursor="+adminResp.Header().Get("X-Next-Cursor"), "admin-session")
	require.Equal(t, http.StatusOK, adminNext.Code, adminNext.Body.String())
	var adminPage2 []JobResponse
	require.NoError(t, json.Unmarshal(adminNext.Body.Bytes(), &adminPage2))
	require.Equal(t, []string{"j-pub-ws1-payload", "j-pub-ws2-acct1"}, jobResponseIDs(adminPage2))

	// Deleting publication-foreign makes j-pub-ws2-acct1 fall back to acct-ws-1 (ws-1).
	_, err = srv.db.NewDelete().Model((*models.Publication)(nil)).Where("id = ?", "publication-foreign").Exec(ctx)
	require.NoError(t, err)
	afterDelete := srv.getJSONWithToken(t, "/api/v1/jobs?workspace_id=ws-1", "browser-session")
	require.Equal(t, http.StatusOK, afterDelete.Code, afterDelete.Body.String())
	require.Equal(t, "4", afterDelete.Header().Get("X-Total-Count"))
	var afterJobs []JobResponse
	require.NoError(t, json.Unmarshal(afterDelete.Body.Bytes(), &afterJobs))
	require.Equal(t, []string{"j-acct-ws1", "j-pub-ws1-payload", "j-pub-ws2-acct1", "j-inbox-missing-acct1"}, jobResponseIDs(afterJobs))
}

func jobResponseIDs(items []JobResponse) []string {
	ids := make([]string, len(items))
	for i, item := range items {
		ids[i] = item.ID
	}
	return ids
}
