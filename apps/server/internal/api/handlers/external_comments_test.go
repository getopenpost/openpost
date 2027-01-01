package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/platformtest"
	"github.com/openpost/backend/internal/services/apitokens"
	engagementservice "github.com/openpost/backend/internal/services/engagement"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

type externalCommentsTestAuth struct{}

func (externalCommentsTestAuth) AuthenticateBearer(_ context.Context, token string) (*middleware.Principal, error) {
	switch token {
	case "admin-1", "editor-1", "approver-1", "viewer-1", "other-1":
		return &middleware.Principal{
			UserID:    token,
			Email:     token + "@example.test",
			SessionID: "session-" + token,
		}, nil
	case "ext-app-restricted":
		return &middleware.Principal{
			UserID:         "admin-1",
			Email:          "admin-1@example.test",
			WorkspaceID:    "ws-1",
			InstallationID: "inst-restricted",
			TokenID:        "tok-restricted",
		}, nil
	default:
		return nil, apitokens.ErrInvalidToken
	}
}

type externalCommentsTestServer struct {
	echo *echo.Echo
	db   *bun.DB
	svc  *engagementservice.Service
}

func newExternalCommentsTestServer(t *testing.T) *externalCommentsTestServer {
	t.Helper()

	db := testdb.New(t)
	ctx := t.Context()

	users := []models.User{
		{ID: "admin-1", Email: "admin-1@example.test"},
		{ID: "editor-1", Email: "editor-1@example.test"},
		{ID: "approver-1", Email: "approver-1@example.test"},
		{ID: "viewer-1", Email: "viewer-1@example.test"},
		{ID: "other-1", Email: "other-1@example.test"},
	}
	_, err := db.NewInsert().Model(&users).Exec(ctx)
	require.NoError(t, err)

	seedFKWorkspace(t, db, "ws-1", "org-1", "admin-1")
	seedFKWorkspace(t, db, "ws-2", "org-2", "other-1")

	members := []models.WorkspaceMember{
		{WorkspaceID: "ws-1", UserID: "admin-1", Role: models.WorkspaceRoleAdmin, Status: models.WorkspaceMemberStatusActive},
		{WorkspaceID: "ws-1", UserID: "editor-1", Role: models.WorkspaceRoleEditor, Status: models.WorkspaceMemberStatusActive},
		{WorkspaceID: "ws-1", UserID: "approver-1", Role: models.WorkspaceRoleApprover, Status: models.WorkspaceMemberStatusActive},
		{WorkspaceID: "ws-1", UserID: "viewer-1", Role: models.WorkspaceRoleViewer, Status: models.WorkspaceMemberStatusActive},
		{WorkspaceID: "ws-2", UserID: "other-1", Role: models.WorkspaceRoleAdmin, Status: models.WorkspaceMemberStatusActive},
	}
	_, err = db.NewInsert().Model(&members).Exec(ctx)
	require.NoError(t, err)

	accounts := []models.SocialAccount{
		{
			ID: "acc-threads", WorkspaceID: "ws-1", Slug: "threads-1", Platform: "threads",
			AccountID: "remote-threads", AccessTokenEnc: []byte("tok"),
			GrantedScopes: "threads_basic threads_content_publish threads_manage_replies threads_read_replies",
			IsActive:      true,
		},
		{
			ID: "acc-yt", WorkspaceID: "ws-1", Slug: "yt-1", Platform: "youtube",
			AccountID: "remote-yt", AccessTokenEnc: []byte("tok"),
			GrantedScopes: "https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/youtube.force-ssl",
			IsActive:      true,
		},
		{
			ID: "acc-x", WorkspaceID: "ws-1", Slug: "x-1", Platform: "x",
			AccountID: "remote-x", AccessTokenEnc: []byte("tok"),
			IsActive: true,
		},
		{
			ID: "acc-inactive", WorkspaceID: "ws-1", Slug: "threads-inactive", Platform: "threads",
			AccountID: "remote-inactive", AccessTokenEnc: []byte("tok"),
			IsActive: false,
		},
		{
			ID: "acc-ws2", WorkspaceID: "ws-2", Slug: "threads-ws2", Platform: "threads",
			AccountID: "remote-ws2", AccessTokenEnc: []byte("tok"),
			IsActive: true,
		},
	}
	_, err = db.NewInsert().Model(&accounts).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewUpdate().Model((*models.SocialAccount)(nil)).
		Set("is_active = ?", false).
		Where("id = ?", "acc-inactive").
		Exec(ctx)
	require.NoError(t, err)

	svc := engagementservice.NewService(db, commentsTokenSource{}, nil)
	svc.SetFeatureGate(alwaysEnabledCommentsGate{})
	threadsAdapter := platform.NewThreadsAdapter("client", "secret", "https://app.example/callback")
	platformtest.Add(&svc.Adapters, "threads", threadsAdapter)
	platformtest.Add(&svc.Adapters, "youtube", platform.NewYouTubeAdapter("client", "secret", "https://app.example/callback"))

	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	NewExternalCommentsHandler(db, externalCommentsTestAuth{}, svc).RegisterRoutes(api)
	return &externalCommentsTestServer{echo: e, db: db, svc: svc}
}

func (s *externalCommentsTestServer) request(t *testing.T, token, method, path string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		require.NoError(t, json.NewEncoder(&buf).Encode(body))
	}
	req := httptest.NewRequestWithContext(t.Context(), method, path, &buf)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	rec := httptest.NewRecorder()
	s.echo.ServeHTTP(rec, req)
	return rec
}

func TestReadExternalCommentSettingsAuthAndIsolation(t *testing.T) {
	t.Parallel()
	srv := newExternalCommentsTestServer(t)

	// Viewer in ws-1 can read; foreign and inactive accounts are excluded and requested order is preserved.
	resp := srv.request(t, "viewer-1", http.MethodGet, "/api/v1/external-comment-settings?workspace_id=ws-1&account_ids=acc-yt,acc-inactive,acc-x,acc-threads,acc-ws2,acc-yt", nil)
	require.Equal(t, http.StatusOK, resp.Code, resp.Body.String())

	var payload struct {
		Settings []ExternalCommentSettingResponse `json:"settings"`
	}
	require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &payload))
	require.Len(t, payload.Settings, 3)

	require.Equal(t, "acc-yt", payload.Settings[0].SocialAccountID)
	require.True(t, payload.Settings[0].Supported)
	require.False(t, payload.Settings[0].DefaultEnabledForNew)
	require.Empty(t, payload.Settings[0].Reason)
	require.False(t, payload.Settings[0].StoredExists)
	require.False(t, payload.Settings[0].Enabled)
	require.Nil(t, payload.Settings[0].EnabledAt)
	require.False(t, payload.Settings[0].EffectiveEnabled)

	require.Equal(t, "acc-x", payload.Settings[1].SocialAccountID)
	require.False(t, payload.Settings[1].Supported)
	require.Equal(t, "x_external_unsupported", payload.Settings[1].Reason)
	require.False(t, payload.Settings[1].EffectiveEnabled)

	require.Equal(t, "acc-threads", payload.Settings[2].SocialAccountID)
	require.True(t, payload.Settings[2].Supported)
	require.True(t, payload.Settings[2].DefaultEnabledForNew)
	require.False(t, payload.Settings[2].Enabled)
	require.False(t, payload.Settings[2].EffectiveEnabled)

	// Requesting only inactive accounts returns an empty list rather than falling back to all workspace accounts.
	inactiveOnly := srv.request(t, "viewer-1", http.MethodGet, "/api/v1/external-comment-settings?workspace_id=ws-1&account_ids=acc-inactive", nil)
	require.Equal(t, http.StatusOK, inactiveOnly.Code, inactiveOnly.Body.String())
	var inactivePayload struct {
		Settings []ExternalCommentSettingResponse `json:"settings"`
	}
	require.NoError(t, json.Unmarshal(inactiveOnly.Body.Bytes(), &inactivePayload))
	require.Empty(t, inactivePayload.Settings)

	// Non-member of ws-1 is refused with 403.
	forbidden := srv.request(t, "other-1", http.MethodGet, "/api/v1/external-comment-settings?workspace_id=ws-1&account_ids=acc-threads", nil)
	require.Equal(t, http.StatusForbidden, forbidden.Code, forbidden.Body.String())

	// Blank account_ids list returns 400.
	badReq := srv.request(t, "viewer-1", http.MethodGet, "/api/v1/external-comment-settings?workspace_id=ws-1&account_ids=%20,%20", nil)
	require.Equal(t, http.StatusBadRequest, badReq.Code, badReq.Body.String())

	// Exactly maxExternalCommentSettingAccountIDs (100) IDs is allowed.
	exactIDs := make([]string, maxExternalCommentSettingAccountIDs)
	exactIDs[0] = "acc-threads"
	for i := 1; i < maxExternalCommentSettingAccountIDs; i++ {
		exactIDs[i] = fmt.Sprintf("acc-missing-%d", i)
	}
	maxOK := srv.request(t, "viewer-1", http.MethodGet, "/api/v1/external-comment-settings?workspace_id=ws-1&account_ids="+strings.Join(exactIDs, ","), nil)
	require.Equal(t, http.StatusOK, maxOK.Code, maxOK.Body.String())
	var maxOKPayload struct {
		Settings []ExternalCommentSettingResponse `json:"settings"`
	}
	require.NoError(t, json.Unmarshal(maxOK.Body.Bytes(), &maxOKPayload))
	require.Len(t, maxOKPayload.Settings, 1)
	require.Equal(t, "acc-threads", maxOKPayload.Settings[0].SocialAccountID)

	// More than maxExternalCommentSettingAccountIDs (101) IDs is rejected with 400.
	tooManyIDs := make([]string, len(exactIDs)+1)
	copy(tooManyIDs, exactIDs)
	tooManyIDs[len(exactIDs)] = "acc-missing-101"
	tooManyResp := srv.request(t, "viewer-1", http.MethodGet, "/api/v1/external-comment-settings?workspace_id=ws-1&account_ids="+strings.Join(tooManyIDs, ","), nil)
	require.Equal(t, http.StatusBadRequest, tooManyResp.Code, tooManyResp.Body.String())
	require.Contains(t, tooManyResp.Body.String(), "At most 100 account_ids may be requested at once.")

	// Oversized comma-only raw input is rejected with 400.
	oversizedCommas := srv.request(t, "viewer-1", http.MethodGet, "/api/v1/external-comment-settings?workspace_id=ws-1&account_ids="+strings.Repeat(",", maxExternalCommentSettingAccountIDs*4+5), nil)
	require.Equal(t, http.StatusBadRequest, oversizedCommas.Code, oversizedCommas.Body.String())
	require.Contains(t, oversizedCommas.Body.String(), "At most 100 account_ids may be requested at once.")

	// External app installation with zero granted accounts among requested IDs receives empty settings immediately.
	extApp := models.ExternalApplication{
		ID:               "app-restricted",
		ClientID:         "client-restricted",
		Name:             "Restricted App",
		ClientType:       "public",
		RedirectURIsJSON: `["https://app.example/cb"]`,
		AllowedScopes:    apitokens.ScopeAPIRead,
		CreatedByUserID:  "admin-1",
	}
	_, err := srv.db.NewInsert().Model(&extApp).Exec(t.Context())
	require.NoError(t, err)
	inst := models.ExternalAppInstallation{
		ID:            "inst-restricted",
		ApplicationID: extApp.ID,
		SponsorUserID: "admin-1",
		Scopes:        apitokens.ScopeAPIRead,
		TokenFamilyID: "fam-restricted",
	}
	_, err = srv.db.NewInsert().Model(&inst).Exec(t.Context())
	require.NoError(t, err)
	wsGrant := models.ExternalAppWorkspaceGrant{
		InstallationID:     inst.ID,
		WorkspaceID:        "ws-1",
		AllCurrentAccounts: false,
	}
	_, err = srv.db.NewInsert().Model(&wsGrant).Exec(t.Context())
	require.NoError(t, err)
	ungrantedResp := srv.request(t, "ext-app-restricted", http.MethodGet, "/api/v1/external-comment-settings?workspace_id=ws-1&account_ids=acc-threads,acc-yt", nil)
	require.Equal(t, http.StatusOK, ungrantedResp.Code, ungrantedResp.Body.String())
	var ungrantedPayload struct {
		Settings []ExternalCommentSettingResponse `json:"settings"`
	}
	require.NoError(t, json.Unmarshal(ungrantedResp.Body.Bytes(), &ungrantedPayload))
	require.Empty(t, ungrantedPayload.Settings)

	// Granting only acc-yt limits the response to acc-yt.
	accGrant := models.ExternalAppAccountGrant{
		InstallationID:  inst.ID,
		WorkspaceID:     "ws-1",
		SocialAccountID: "acc-yt",
	}
	_, err = srv.db.NewInsert().Model(&accGrant).Exec(t.Context())
	require.NoError(t, err)
	partialGrantResp := srv.request(t, "ext-app-restricted", http.MethodGet, "/api/v1/external-comment-settings?workspace_id=ws-1&account_ids=acc-threads,acc-yt", nil)
	require.Equal(t, http.StatusOK, partialGrantResp.Code, partialGrantResp.Body.String())
	var partialGrantPayload struct {
		Settings []ExternalCommentSettingResponse `json:"settings"`
	}
	require.NoError(t, json.Unmarshal(partialGrantResp.Body.Bytes(), &partialGrantPayload))
	require.Len(t, partialGrantPayload.Settings, 1)
	require.Equal(t, "acc-yt", partialGrantPayload.Settings[0].SocialAccountID)
}

func TestSetAccountExternalCommentsAuthToggleAndErrors(t *testing.T) {
	t.Parallel()
	srv := newExternalCommentsTestServer(t)

	// Viewer cannot toggle external comments (requires LevelEdit).
	viewerResp := srv.request(t, "viewer-1", http.MethodPut, "/api/v1/accounts/acc-threads/external-comments", map[string]bool{"enabled": true})
	require.Equal(t, http.StatusForbidden, viewerResp.Code, viewerResp.Body.String())

	// Approver cannot toggle external comments (requires LevelEdit).
	approverResp := srv.request(t, "approver-1", http.MethodPut, "/api/v1/accounts/acc-threads/external-comments", map[string]bool{"enabled": true})
	require.Equal(t, http.StatusForbidden, approverResp.Code, approverResp.Body.String())

	// Non-member receives 404 for active, inactive, and missing foreign accounts to prevent existence disclosure.
	otherActiveResp := srv.request(t, "other-1", http.MethodPut, "/api/v1/accounts/acc-threads/external-comments", map[string]bool{"enabled": true})
	require.Equal(t, http.StatusNotFound, otherActiveResp.Code, otherActiveResp.Body.String())
	otherInactiveResp := srv.request(t, "other-1", http.MethodPut, "/api/v1/accounts/acc-inactive/external-comments", map[string]bool{"enabled": true})
	require.Equal(t, http.StatusNotFound, otherInactiveResp.Code, otherInactiveResp.Body.String())
	otherMissingResp := srv.request(t, "other-1", http.MethodPut, "/api/v1/accounts/does-not-exist/external-comments", map[string]bool{"enabled": true})
	require.Equal(t, http.StatusNotFound, otherMissingResp.Code, otherMissingResp.Body.String())
	require.Equal(t, otherMissingResp.Body.String(), otherActiveResp.Body.String())
	require.Equal(t, otherMissingResp.Body.String(), otherInactiveResp.Body.String())

	// Missing account returns 404.
	missingResp := srv.request(t, "admin-1", http.MethodPut, "/api/v1/accounts/does-not-exist/external-comments", map[string]bool{"enabled": true})
	require.Equal(t, http.StatusNotFound, missingResp.Code, missingResp.Body.String())

	// Inactive account returns 404.
	inactiveResp := srv.request(t, "admin-1", http.MethodPut, "/api/v1/accounts/acc-inactive/external-comments", map[string]bool{"enabled": true})
	require.Equal(t, http.StatusNotFound, inactiveResp.Code, inactiveResp.Body.String())

	// Unsupported account returns 400 with a clear message.
	unsupportedResp := srv.request(t, "admin-1", http.MethodPut, "/api/v1/accounts/acc-x/external-comments", map[string]bool{"enabled": true})
	require.Equal(t, http.StatusBadRequest, unsupportedResp.Code, unsupportedResp.Body.String())
	require.Contains(t, unsupportedResp.Body.String(), "not supported")

	// Admin toggles supported account ON.
	enableResp := srv.request(t, "admin-1", http.MethodPut, "/api/v1/accounts/acc-threads/external-comments", map[string]bool{"enabled": true})
	require.Equal(t, http.StatusOK, enableResp.Code, enableResp.Body.String())
	var enabledOut struct {
		Setting ExternalCommentSettingResponse `json:"setting"`
	}
	require.NoError(t, json.Unmarshal(enableResp.Body.Bytes(), &enabledOut))
	require.Equal(t, "acc-threads", enabledOut.Setting.SocialAccountID)
	require.True(t, enabledOut.Setting.Supported)
	require.True(t, enabledOut.Setting.DefaultEnabledForNew)
	require.True(t, enabledOut.Setting.StoredExists)
	require.True(t, enabledOut.Setting.Enabled)
	require.NotNil(t, enabledOut.Setting.EnabledAt)
	require.True(t, enabledOut.Setting.EffectiveEnabled)

	// GET reflects updated state.
	readResp := srv.request(t, "viewer-1", http.MethodGet, "/api/v1/external-comment-settings?workspace_id=ws-1&account_ids=acc-threads", nil)
	require.Equal(t, http.StatusOK, readResp.Code, readResp.Body.String())
	var readOut struct {
		Settings []ExternalCommentSettingResponse `json:"settings"`
	}
	require.NoError(t, json.Unmarshal(readResp.Body.Bytes(), &readOut))
	require.Len(t, readOut.Settings, 1)
	require.True(t, readOut.Settings[0].StoredExists)
	require.True(t, readOut.Settings[0].Enabled)
	require.NotNil(t, readOut.Settings[0].EnabledAt)
	require.True(t, readOut.Settings[0].EffectiveEnabled)

	// Admin toggles supported account OFF.
	disableResp := srv.request(t, "admin-1", http.MethodPut, "/api/v1/accounts/acc-threads/external-comments", map[string]bool{"enabled": false})
	require.Equal(t, http.StatusOK, disableResp.Code, disableResp.Body.String())
	var disabledOut struct {
		Setting ExternalCommentSettingResponse `json:"setting"`
	}
	require.NoError(t, json.Unmarshal(disableResp.Body.Bytes(), &disabledOut))
	require.True(t, disabledOut.Setting.StoredExists)
	require.False(t, disabledOut.Setting.Enabled)
	require.False(t, disabledOut.Setting.EffectiveEnabled)

	// Editor can also toggle ON.
	editorResp := srv.request(t, "editor-1", http.MethodPut, "/api/v1/accounts/acc-threads/external-comments", map[string]bool{"enabled": true})
	require.Equal(t, http.StatusOK, editorResp.Code, editorResp.Body.String())
}

func TestJobGetAllowsWorkspaceScopedExternalSyncJob(t *testing.T) {
	t.Parallel()

	srv := newJobsTestServerWithAuthenticator(t, jobsAuthenticator{})
	job := models.Job{
		ID:      "inbox-external-sync",
		Type:    jobregistry.TypeEngagementExternalSync,
		ScopeID: "ws-1",
		Status:  "pending",
		Payload: `{"id":"ext-state-1","generation":1}`,
		RunAt:   time.Now().UTC(),
	}
	_, err := srv.db.NewInsert().Model(&job).Exec(t.Context())
	require.NoError(t, err)

	own := srv.getJSONWithToken(t, "/api/v1/jobs/"+job.ID, "browser-session")
	require.Equal(t, http.StatusOK, own.Code, own.Body.String())
	var receipt JobResponse
	require.NoError(t, json.Unmarshal(own.Body.Bytes(), &receipt))
	require.Equal(t, jobregistry.TypeEngagementExternalSync, receipt.Type)
	require.Empty(t, receipt.Payload)

	foreign := srv.getJSONWithToken(t, "/api/v1/jobs/"+job.ID, "api-read-ws-2")
	require.Equal(t, http.StatusForbidden, foreign.Code, foreign.Body.String())

	// Listing jobs for ws-1 includes engagement_external_sync via openpost_job_workspace trigger.
	listResp := srv.getJSONWithToken(t, "/api/v1/jobs?workspace_id=ws-1", "browser-session")
	require.Equal(t, http.StatusOK, listResp.Code, listResp.Body.String())
	var listed []JobResponse
	require.NoError(t, json.Unmarshal(listResp.Body.Bytes(), &listed))
	foundExternal := false
	for _, item := range listed {
		if item.ID == job.ID && item.Type == jobregistry.TypeEngagementExternalSync {
			foundExternal = true
			break
		}
	}
	require.True(t, foundExternal, "expected engagement_external_sync job in GET /api/v1/jobs?workspace_id=ws-1")

	// Foreign workspace listing must not include ws-1's engagement_external_sync job.
	foreignList := srv.getJSONWithToken(t, "/api/v1/jobs?workspace_id=ws-2", "foreign-browser-session")
	require.Equal(t, http.StatusOK, foreignList.Code, foreignList.Body.String())
	var foreignListed []JobResponse
	require.NoError(t, json.Unmarshal(foreignList.Body.Bytes(), &foreignListed))
	for _, item := range foreignListed {
		require.NotEqual(t, job.ID, item.ID)
	}
}
