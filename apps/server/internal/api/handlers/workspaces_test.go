package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/apitokens"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/services/voiceprofiles"
	"github.com/openpost/backend/internal/services/workspaceteam"
	"github.com/openpost/backend/internal/telemetry"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

type workspaceTestServer struct {
	echo     *echo.Echo
	db       *bun.DB
	api      huma.API
	handler  *WorkspaceHandler
	recorder *telemetry.MemoryRecorder
}

func TestWorkspaceSettingsRejectInvertedComposerRangeWithoutSaving(t *testing.T) {
	for _, body := range []map[string]any{
		{"slot_start_hour": 23, "slot_end_hour": 22},
		{"slot_start_hour": 23},
		{"slot_end_hour": 4},
	} {
		t.Run(fmt.Sprint(body), func(t *testing.T) {
			srv := newWorkspaceTestServer(t, entitlements.NewSelfHostedService())
			srv.handler.UpdateWorkspaceSettings(srv.api)
			seedWorkspaceUserAndMember(t, srv.db, "user-1", "user@example.com", models.WorkspaceRoleAdmin)
			_, err := srv.db.NewUpdate().Model((*models.Workspace)(nil)).Set("slot_start_hour = 5").Set("slot_end_hour = 22").Where("id = ?", "ws-1").Exec(context.Background())
			require.NoError(t, err)
			response := srv.patchJSON(t, "/api/v1/workspaces/ws-1/settings", body, "web-token")
			require.Equal(t, http.StatusBadRequest, response.Code, response.Body.String())
			var saved models.Workspace
			require.NoError(t, srv.db.NewSelect().Model(&saved).Where("id = ?", "ws-1").Scan(context.Background()))
			require.Equal(t, 5, saved.SlotStartHour)
			require.Equal(t, 22, saved.SlotEndHour)
			valid := srv.patchJSON(t, "/api/v1/workspaces/ws-1/settings", map[string]any{"slot_start_hour": 23, "slot_end_hour": 23}, "web-token")
			require.Equal(t, http.StatusOK, valid.Code, valid.Body.String())
		})
	}
}

func newWorkspaceTestServer(t *testing.T, entitlement entitlements.Service) *workspaceTestServer {
	return newWorkspaceTestServerWithAuthenticator(t, entitlement, testAuthenticator{})
}

func newWorkspaceTestServerWithAuthenticator(t *testing.T, entitlement entitlements.Service, authenticator middleware.Authenticator) *workspaceTestServer {
	t.Helper()

	db := testdb.New(t)
	e := echo.New()
	middleware.UseTrustedProxies(e, nil)
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	handler := NewWorkspaceHandler(db, authenticator, entitlement)
	handler.SetFrontendURL("https://app.openpost.test")
	recorder := &telemetry.MemoryRecorder{}
	handler.SetTelemetry(recorder)
	handler.CreateWorkspace(api)
	handler.ListWorkspaceTeam(api)
	handler.CreateWorkspaceInvitation(api)
	handler.ResendWorkspaceInvitation(api)
	handler.RevokeWorkspaceInvitation(api)
	handler.UpdateWorkspaceMember(api)
	handler.RemoveWorkspaceMember(api)
	handler.ListWorkspaceAccessAudit(api)
	handler.ListOrganizationTeam(api)
	handler.ListOrganizationAudit(api)
	handler.ExportOrganizationAudit(api)
	handler.ListInstanceAudit(api)
	handler.ExportInstanceAudit(api)
	handler.AcceptWorkspaceInvitation(api)
	handler.GetWorkspaceSetup(api)
	handler.StartWorkspaceComposition(api)

	return &workspaceTestServer{echo: e, db: db, api: api, handler: handler, recorder: recorder}
}

func TestWorkspaceCompositionTelemetryStaysWorkspaceScoped(t *testing.T) {
	t.Parallel()

	srv := newWorkspaceTestServer(t, entitlements.NewSelfHostedService())
	seedWorkspaceUserAndMember(t, srv.db, "user-1", "user@example.com", models.WorkspaceRoleAdmin)
	ctx := context.Background()
	_, err := srv.db.NewInsert().Model(&models.Workspace{ID: "ws-2", OrganizationID: "org-1", Name: "Second"}).Exec(ctx)
	require.NoError(t, err)
	_, err = srv.db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "ws-2", UserID: "user-1", Role: models.WorkspaceRoleAdmin}).Exec(ctx)
	require.NoError(t, err)

	first := srv.postJSON(t, "/api/v1/workspaces/ws-1/setup/composition", map[string]any{"signal": "text", "origin_key": "origin-signal-0001"}, "web-token")
	require.Equal(t, http.StatusOK, first.Code, first.Body.String())
	second := srv.postJSON(t, "/api/v1/workspaces/ws-2/setup/composition", map[string]any{"signal": "media", "origin_key": "origin-signal-0002"}, "web-token")
	require.Equal(t, http.StatusOK, second.Code, second.Body.String())
	require.Len(t, srv.recorder.Events, 2)
	require.Equal(t, "ws-1", srv.recorder.Events[0].WorkspaceID)
	require.Equal(t, "composition:ws-1", srv.recorder.Events[0].UUID)
	require.Equal(t, "ws-2", srv.recorder.Events[1].WorkspaceID)
	require.Equal(t, "composition:ws-2", srv.recorder.Events[1].UUID)

	denied := srv.postJSON(t, "/api/v1/workspaces/ws-1/setup/composition", map[string]any{"signal": "text", "origin_key": "origin-signal-0001"}, "other-workspace-token")
	require.Equal(t, http.StatusForbidden, denied.Code, denied.Body.String())
	require.Len(t, srv.recorder.Events, 2)
}

func TestWorkspaceSetupHidesActionsFromViewersAndRejectsScopedTokens(t *testing.T) {
	t.Parallel()

	authenticator := workspaceTestAuthenticator{
		"viewer-token": {UserID: "viewer-1", Email: "viewer@example.com"},
		"scoped-token": {UserID: "viewer-1", Email: "viewer@example.com", WorkspaceID: "other-workspace"},
	}
	srv := newWorkspaceTestServerWithAuthenticator(t, entitlements.NewSelfHostedService(), authenticator)
	seedWorkspaceUserAndMember(t, srv.db, "viewer-1", "viewer@example.com", models.WorkspaceRoleViewer)

	viewer := srv.getJSON(t, "/api/v1/workspaces/ws-1/setup", "viewer-token")
	require.Equal(t, http.StatusOK, viewer.Code, viewer.Body.String())
	var projection WorkspaceSetupResponse
	require.NoError(t, json.Unmarshal(viewer.Body.Bytes(), &projection))
	require.False(t, projection.Visible)
	require.Empty(t, projection.NextAction)

	scoped := srv.getJSON(t, "/api/v1/workspaces/ws-1/setup", "scoped-token")
	require.Equal(t, http.StatusForbidden, scoped.Code, scoped.Body.String())
}

func (s *workspaceTestServer) createWorkspace(t *testing.T, name string) *httptest.ResponseRecorder {
	t.Helper()
	// The authenticated principal must have a stored User for creation locking.
	_, err := s.db.NewInsert().Model(&models.User{ID: "user-1", Email: "user@example.com", PasswordHash: "hash", CreatedAt: time.Now().UTC()}).On("CONFLICT DO NOTHING").Exec(t.Context())
	require.NoError(t, err)

	var payload bytes.Buffer
	require.NoError(t, json.NewEncoder(&payload).Encode(map[string]string{"name": name}))
	return s.createWithKey(t.Context(), "web-token", "", payload.String())
}

func (s *workspaceTestServer) postJSON(t *testing.T, path string, body any, token string) *httptest.ResponseRecorder {
	t.Helper()

	var payload bytes.Buffer
	require.NoError(t, json.NewEncoder(&payload).Encode(body))
	req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, path, &payload)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	rec := httptest.NewRecorder()
	s.echo.ServeHTTP(rec, req)
	return rec
}

func (s *workspaceTestServer) patchJSON(t *testing.T, path string, body any, token string) *httptest.ResponseRecorder {
	t.Helper()
	var payload bytes.Buffer
	require.NoError(t, json.NewEncoder(&payload).Encode(body))
	req := httptest.NewRequestWithContext(t.Context(), http.MethodPatch, path, &payload)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	rec := httptest.NewRecorder()
	s.echo.ServeHTTP(rec, req)
	return rec
}

func (s *workspaceTestServer) deleteJSON(t *testing.T, path string, token string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequestWithContext(t.Context(), http.MethodDelete, path, nil)
	req.Header.Set("Authorization", "Bearer "+token)
	rec := httptest.NewRecorder()
	s.echo.ServeHTTP(rec, req)
	return rec
}

func (s *workspaceTestServer) getJSON(t *testing.T, path string, token string) *httptest.ResponseRecorder {
	t.Helper()

	req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, path, nil)
	req.Header.Set("Authorization", "Bearer "+token)
	rec := httptest.NewRecorder()
	s.echo.ServeHTTP(rec, req)
	return rec
}

type workspaceTestAuthenticator map[string]middleware.Principal

func (a workspaceTestAuthenticator) AuthenticateBearer(_ context.Context, token string) (*middleware.Principal, error) {
	principal, ok := a[token]
	if !ok {
		return nil, apitokens.ErrInvalidToken
	}
	return &principal, nil
}

func seedWorkspaceUserAndMember(t *testing.T, db *bun.DB, userID, email, role string) {
	t.Helper()
	ctx := context.Background()
	workspaceID := "ws-1"
	_, err := db.NewInsert().Model(&models.User{
		ID:           userID,
		Email:        email,
		PasswordHash: "hash",
		CreatedAt:    time.Now().UTC(),
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Organization{
		ID: "org-1", Name: "Launch", CreatedByID: userID, CreatedAt: time.Now().UTC(),
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.OrganizationMember{
		OrganizationID: "org-1", UserID: userID, Role: models.OrganizationRoleOwner, CreatedAt: time.Now().UTC(),
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Workspace{
		ID: workspaceID, OrganizationID: "org-1", Name: "Launch",
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.WorkspaceMember{
		WorkspaceID: workspaceID,
		UserID:      userID,
		Role:        role,
	}).Exec(ctx)
	require.NoError(t, err)
}

func (s *workspaceTestServer) createWithKey(ctx context.Context, token, key, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequestWithContext(ctx, http.MethodPost, "/api/v1/workspaces", bytes.NewBufferString(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	if key != "" {
		req.Header.Set("Idempotency-Key", key)
	}
	rec := httptest.NewRecorder()
	s.echo.ServeHTTP(rec, req)
	return rec
}

func TestCreateWorkspaceRejectsBlankName(t *testing.T) {
	t.Parallel()
	srv := newWorkspaceTestServer(t, entitlements.NewSelfHostedService())
	resp := srv.createWorkspace(t, " \t\u00a0 ")
	require.Equal(t, http.StatusBadRequest, resp.Code, resp.Body.String())
}

func TestCreateWorkspaceWithLongName(t *testing.T) {
	t.Parallel()
	srv := newWorkspaceTestServer(t, entitlements.NewSelfHostedService())
	voices := voiceprofiles.New(srv.db)
	for _, tc := range []struct{ label, name, voice string }{
		{"multilingual", "InternationalDocumentaryPhotographyCollective · استوديو بيروت للتصوير الوثائقي · 東京スタジオ 📷", "Default voice"},
		{"workspace limit", strings.Repeat("x", 100), "Default voice"},
		{"above voice limit", strings.Repeat("東", 81), "Default voice"},
		{"voice limit", strings.Repeat("東", 80), strings.Repeat("東", 80)},
		{"internal tab at voice limit", strings.Repeat("a", 78) + "\tb", "Default voice"},
	} {
		t.Run(tc.label, func(t *testing.T) {
			resp := srv.createWorkspace(t, tc.name)
			require.Equal(t, http.StatusOK, resp.Code, resp.Body.String())
			var created CreateWorkspaceOutput
			require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &created.Body))
			require.Equal(t, tc.name, created.Body.WorkspaceName)

			var workspace models.Workspace
			require.NoError(t, srv.db.NewSelect().Model(&workspace).Where("id = ?", created.Body.WorkspaceID).Scan(t.Context()))
			require.Equal(t, tc.name, workspace.Name)
			var org models.Organization
			require.NoError(t, srv.db.NewSelect().Model(&org).Where("id = ?", workspace.OrganizationID).Scan(t.Context()))
			require.Equal(t, tc.name, org.Name)
			voice, err := voices.Default(t.Context(), workspace.ID)
			require.NoError(t, err)
			require.Equal(t, tc.voice, voice.Name)
		})
	}
}

func TestCreateWorkspaceIdempotency(t *testing.T) {
	t.Parallel()
	srv := newWorkspaceTestServerWithAuthenticator(t, entitlements.NewSelfHostedService(), workspaceTestAuthenticator{
		"first":  {UserID: "user-1", SessionID: "session-1"},
		"second": {UserID: "user-2", SessionID: "session-2"},
		"scoped": {UserID: "user-1", WorkspaceID: "other"},
	})
	seedHandlerUsers(t, srv.db, "user-1", "user-2")
	ctx := t.Context()
	const body = `{"name":" Launch "}`
	responses := make(chan *httptest.ResponseRecorder, 2)
	for range 2 {
		go func() { responses <- srv.createWithKey(ctx, "first", "retry", body) }()
	}
	first, second := <-responses, <-responses
	require.Equal(t, http.StatusOK, first.Code, first.Body.String())
	require.Equal(t, http.StatusOK, second.Code, second.Body.String())
	require.JSONEq(t, first.Body.String(), second.Body.String())
	require.Equal(t, http.StatusConflict, srv.createWithKey(ctx, "first", "retry", `{"name":"Launch"}`).Code)
	require.Equal(t, http.StatusConflict, srv.createWithKey(ctx, "first", "retry", `{"name":"Other"}`).Code)
	require.Equal(t, http.StatusConflict, srv.createWithKey(ctx, "first", "retry", `{"name":" Launch ","organization_id":"other"}`).Code)
	require.Equal(t, http.StatusForbidden, srv.createWithKey(ctx, "scoped", "retry", body).Code)

	var created CreateWorkspaceOutput
	require.NoError(t, json.Unmarshal(first.Body.Bytes(), &created.Body))
	require.Equal(t, "Launch", created.Body.WorkspaceName)
	ids := make([]string, 1, 5)
	ids[0] = created.Body.WorkspaceID
	for _, request := range []struct{ token, key string }{
		{"second", "retry"},
		{"first", "new"},
		{"first", ""},
		{"first", ""},
	} {
		resp := srv.createWithKey(ctx, request.token, request.key, body)
		require.Equal(t, http.StatusOK, resp.Code, resp.Body.String())
		require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &created.Body))
		require.NotContains(t, ids, created.Body.WorkspaceID)
		ids = append(ids, created.Body.WorkspaceID)
	}
	for _, model := range []any{(*models.Workspace)(nil), (*models.Organization)(nil)} {
		count, err := srv.db.NewSelect().Model(model).Count(ctx)
		require.NoError(t, err)
		require.EqualValues(t, len(ids), count)
	}
}

func TestCreateWorkspaceRetryAfterLastSlot(t *testing.T) {
	t.Parallel()
	srv := newWorkspaceTestServerWithAuthenticator(t, entitlements.NewCloudBootstrapService(), workspaceTestAuthenticator{
		"first":   {UserID: "user-1", SessionID: "session-1"},
		"renewed": {UserID: "user-1", SessionID: "session-2"},
	})
	seedHandlerUsers(t, srv.db, "user-1")
	ctx := t.Context()
	const body = `{"name":"Launch"}`
	first := srv.createWithKey(ctx, "first", "retry", body)
	require.Equal(t, http.StatusOK, first.Code, first.Body.String())
	require.Equal(t, http.StatusPaymentRequired, srv.createWithKey(ctx, "renewed", "new", body).Code)
	retry := srv.createWithKey(ctx, "renewed", "retry", body)
	require.Equal(t, http.StatusOK, retry.Code, retry.Body.String())
	require.JSONEq(t, first.Body.String(), retry.Body.String())

	_, err := srv.db.NewDelete().Model((*models.WorkspaceMember)(nil)).Where("user_id = ?", "user-1").Exec(ctx)
	require.NoError(t, err)
	require.Equal(t, http.StatusForbidden, srv.createWithKey(ctx, "renewed", "retry", body).Code)
}

func TestCreateWorkspaceReusesOwnersActiveSubscribedOrganization(t *testing.T) {
	t.Parallel()

	srv := newWorkspaceTestServer(t, entitlements.NewSelfHostedService())
	ctx := t.Context()
	seedHandlerUsers(t, srv.db, "user-1")
	_, err := srv.db.NewInsert().Model(&models.Organization{
		ID: "org-agency", Name: "Agency", CreatedByID: "user-1", CreatedAt: time.Now().UTC(),
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = srv.db.NewInsert().Model(&models.OrganizationMember{
		OrganizationID: "org-agency", UserID: "user-1", Role: models.OrganizationRoleOwner,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = srv.db.NewInsert().Model(&models.BillingSubscription{
		OrganizationID:         "org-agency",
		Provider:               models.BillingProviderPaddle,
		ProviderCustomerID:     "customer-1",
		ProviderSubscriptionID: "subscription-1",
		Status:                 "active",
		PlanID:                 "agency",
		EntitlementSnapshot:    `{}`,
		UpdatedAt:              time.Now().UTC(),
	}).Exec(ctx)
	require.NoError(t, err)

	resp := srv.createWorkspace(t, "Client workspace")
	require.Equal(t, http.StatusOK, resp.Code, resp.Body.String())

	var workspace models.Workspace
	require.NoError(t, srv.db.NewSelect().Model(&workspace).Where("name = ?", "Client workspace").Scan(ctx))
	require.Equal(t, "org-agency", workspace.OrganizationID)
}

func TestCreateWorkspaceInvitationRequiresAdmin(t *testing.T) {
	t.Parallel()

	srv := newWorkspaceTestServer(t, entitlements.NewSelfHostedService())
	seedWorkspaceUserAndMember(t, srv.db, "user-1", "user@example.com", models.WorkspaceRoleEditor)

	resp := srv.postJSON(t, "/api/v1/workspaces/ws-1/invitations", map[string]string{
		"email": "teammate@example.com",
		"role":  models.WorkspaceRoleEditor,
	}, "web-token")

	require.Equal(t, http.StatusForbidden, resp.Code)
	require.Contains(t, resp.Body.String(), `"code":"workspace_role_required"`)
}

func TestWorkspaceMemberLifecycleEndpointsEnforceRolesAndLastAdmin(t *testing.T) {
	t.Parallel()
	authenticator := workspaceTestAuthenticator{
		"admin-token":        {UserID: "admin-1", Email: "admin@example.com"},
		"editor-token":       {UserID: "editor-1", Email: "editor@example.com"},
		"scoped-admin-token": {UserID: "admin-1", Email: "admin@example.com", WorkspaceID: "ws-2"},
	}
	srv := newWorkspaceTestServerWithAuthenticator(t, nil, authenticator)
	seedWorkspaceUserAndMember(t, srv.db, "admin-1", "admin@example.com", models.WorkspaceRoleAdmin)
	_, err := srv.db.NewInsert().Model(&models.User{ID: "editor-1", Email: "editor@example.com"}).Exec(t.Context())
	require.NoError(t, err)
	_, err = srv.db.NewInsert().Model(&models.WorkspaceMember{
		WorkspaceID: "ws-1", UserID: "editor-1", Role: models.WorkspaceRoleEditor,
		Status: models.WorkspaceMemberStatusActive,
	}).Exec(t.Context())
	require.NoError(t, err)

	scopeChecks := []*httptest.ResponseRecorder{
		srv.getJSON(t, "/api/v1/workspaces/ws-1/team", "scoped-admin-token"),
		srv.postJSON(t, "/api/v1/workspaces/ws-1/invitations", map[string]string{
			"email": "other@example.com", "role": "viewer",
		}, "scoped-admin-token"),
		srv.postJSON(t, "/api/v1/workspaces/ws-1/invitations/invite-1/resend", map[string]string{}, "scoped-admin-token"),
		srv.deleteJSON(t, "/api/v1/workspaces/ws-1/invitations/invite-1", "scoped-admin-token"),
		srv.patchJSON(t, "/api/v1/workspaces/ws-1/members/editor-1", map[string]string{"role": "viewer"}, "scoped-admin-token"),
		srv.deleteJSON(t, "/api/v1/workspaces/ws-1/members/editor-1", "scoped-admin-token"),
		srv.getJSON(t, "/api/v1/workspaces/ws-1/access-audit", "scoped-admin-token"),
	}
	for _, response := range scopeChecks {
		require.Equal(t, http.StatusForbidden, response.Code, response.Body.String())
	}

	teamResponse := srv.getJSON(t, "/api/v1/workspaces/ws-1/team", "editor-token")
	require.Equal(t, http.StatusOK, teamResponse.Code, teamResponse.Body.String())
	var team WorkspaceTeamOutput
	require.NoError(t, json.Unmarshal(teamResponse.Body.Bytes(), &team.Body))
	require.False(t, team.Body.CanManage)

	unauthorized := srv.patchJSON(t, "/api/v1/workspaces/ws-1/members/admin-1", map[string]string{"role": "viewer"}, "editor-token")
	require.Equal(t, http.StatusForbidden, unauthorized.Code)

	roleChanged := srv.patchJSON(t, "/api/v1/workspaces/ws-1/members/editor-1", map[string]string{"role": "viewer"}, "admin-token")
	require.Equal(t, http.StatusOK, roleChanged.Code, roleChanged.Body.String())
	deactivated := srv.patchJSON(t, "/api/v1/workspaces/ws-1/members/editor-1", map[string]string{"status": "inactive"}, "admin-token")
	require.Equal(t, http.StatusOK, deactivated.Code, deactivated.Body.String())

	filtered := srv.getJSON(t, "/api/v1/workspaces/ws-1/team?status=inactive&q=EDITOR", "admin-token")
	require.Equal(t, http.StatusOK, filtered.Code, filtered.Body.String())
	var filteredTeam WorkspaceTeamOutput
	require.NoError(t, json.Unmarshal(filtered.Body.Bytes(), &filteredTeam.Body))
	require.Len(t, filteredTeam.Body.Members, 1)
	require.Equal(t, models.WorkspaceMemberStatusInactive, filteredTeam.Body.Members[0].Status)
	require.Equal(t, int64(1), filteredTeam.Body.CurrentSeats)

	audit := srv.getJSON(t, "/api/v1/workspaces/ws-1/access-audit?limit=10", "admin-token")
	require.Equal(t, http.StatusOK, audit.Code, audit.Body.String())
	var auditEvents []WorkspaceAccessAuditResponse
	require.NoError(t, json.Unmarshal(audit.Body.Bytes(), &auditEvents))
	require.Len(t, auditEvents, 2)

	lastAdminRemoval := srv.deleteJSON(t, "/api/v1/workspaces/ws-1/members/admin-1", "admin-token")
	require.Equal(t, http.StatusConflict, lastAdminRemoval.Code)
	require.Contains(t, lastAdminRemoval.Body.String(), "at least one active administrator")
}

func TestResendInvitationRotatesLinkAndRevokedInviteCannotBeAccepted(t *testing.T) {
	t.Parallel()
	authenticator := workspaceTestAuthenticator{
		"admin-token":   {UserID: "admin-1", Email: "admin@example.com"},
		"invitee-token": {UserID: "invitee-1", Email: "invitee@example.com"},
	}
	srv := newWorkspaceTestServerWithAuthenticator(t, nil, authenticator)
	seedWorkspaceUserAndMember(t, srv.db, "admin-1", "admin@example.com", models.WorkspaceRoleAdmin)
	_, err := srv.db.NewInsert().Model(&models.User{ID: "invitee-1", Email: "invitee@example.com"}).Exec(t.Context())
	require.NoError(t, err)

	created := srv.postJSON(t, "/api/v1/workspaces/ws-1/invitations", map[string]string{
		"email": "invitee@example.com", "role": "viewer",
	}, "admin-token")
	require.Equal(t, http.StatusOK, created.Code, created.Body.String())
	var first WorkspaceInvitationResponse
	require.NoError(t, json.Unmarshal(created.Body.Bytes(), &first))
	_, err = srv.db.NewUpdate().Model((*models.WorkspaceInvitation)(nil)).
		Set("last_sent_at = ?", time.Now().UTC().Add(-workspaceteam.InvitationResendDelay)).
		Where("id = ?", first.ID).Exec(t.Context())
	require.NoError(t, err)

	resent := srv.postJSON(t, "/api/v1/workspaces/ws-1/invitations/"+first.ID+"/resend", map[string]string{}, "admin-token")
	require.Equal(t, http.StatusOK, resent.Code, resent.Body.String())
	var second WorkspaceInvitationResponse
	require.NoError(t, json.Unmarshal(resent.Body.Bytes(), &second))
	require.NotEqual(t, first.AcceptURL, second.AcceptURL)
	secondAcceptURL, err := url.Parse(second.AcceptURL)
	require.NoError(t, err)
	secondToken := secondAcceptURL.Query().Get("token")
	require.NotEmpty(t, secondToken)

	revoked := srv.deleteJSON(t, "/api/v1/workspaces/ws-1/invitations/"+first.ID, "admin-token")
	require.Equal(t, http.StatusOK, revoked.Code, revoked.Body.String())
	accepted := srv.postJSON(t, "/api/v1/workspace-invitations/accept", map[string]string{"token": secondToken}, "invitee-token")
	require.Equal(t, http.StatusConflict, accepted.Code)
	require.Contains(t, accepted.Body.String(), "cannot be accepted")
}

type workspaceInterleavedEntitlement struct {
	entitlements.Service
	beforeCheck func()
}

func (s *workspaceInterleavedEntitlement) Check(ctx context.Context, req entitlements.Request) (entitlements.Decision, error) {
	if s.beforeCheck != nil {
		fn := s.beforeCheck
		s.beforeCheck = nil
		fn()
	}
	return s.Service.Check(ctx, req)
}
func TestCreateWorkspaceRechecksLimitAfterCompetingCreation(t *testing.T) {
	policy := &workspaceInterleavedEntitlement{Service: entitlements.NewStaticService(entitlements.PlanSnapshot{PlanID: "limited", Limits: map[entitlements.LimitKey]int64{entitlements.LimitWorkspaces: 1}})}
	srv := newWorkspaceTestServer(t, policy)
	policy.beforeCheck = func() {
		resp := srv.createWorkspace(t, "Competing")
		require.Equal(t, http.StatusOK, resp.Code, resp.Body.String())
	}
	resp := srv.createWorkspace(t, "Late")
	require.Equal(t, http.StatusPaymentRequired, resp.Code, resp.Body.String())
	count, err := srv.db.NewSelect().Model((*models.Workspace)(nil)).Count(t.Context())
	require.NoError(t, err)
	require.EqualValues(t, 1, count)
}

func TestOrganizationTeamIsHiddenFromWorkspaceClients(t *testing.T) {
	t.Parallel()
	authenticator := workspaceTestAuthenticator{
		"owner-token":  {UserID: "owner-1", Email: "owner@example.com"},
		"client-token": {UserID: "client-1", Email: "client@example.com"},
	}
	srv := newWorkspaceTestServerWithAuthenticator(t, nil, authenticator)
	seedWorkspaceUserAndMember(t, srv.db, "owner-1", "owner@example.com", models.WorkspaceRoleAdmin)
	_, err := srv.db.NewInsert().Model(&models.User{ID: "client-1", Email: "client@example.com"}).Exec(t.Context())
	require.NoError(t, err)

	created := srv.postJSON(t, "/api/v1/workspaces/ws-1/invitations", map[string]string{
		"email": "client@example.com", "role": models.WorkspaceRoleApprover,
	}, "owner-token")
	require.Equal(t, http.StatusOK, created.Code, created.Body.String())
	var invitation WorkspaceInvitationResponse
	require.NoError(t, json.Unmarshal(created.Body.Bytes(), &invitation))
	acceptURL, err := url.Parse(invitation.AcceptURL)
	require.NoError(t, err)
	accepted := srv.postJSON(t, "/api/v1/workspace-invitations/accept", map[string]string{"token": acceptURL.Query().Get("token")}, "client-token")
	require.Equal(t, http.StatusOK, accepted.Code, accepted.Body.String())

	clientTeam := srv.getJSON(t, "/api/v1/organizations/org-1/team", "client-token")
	require.Equal(t, http.StatusForbidden, clientTeam.Code, clientTeam.Body.String())
	require.NotContains(t, clientTeam.Body.String(), "owner@example.com")

	ownerTeam := srv.getJSON(t, "/api/v1/organizations/org-1/team", "owner-token")
	require.Equal(t, http.StatusOK, ownerTeam.Code, ownerTeam.Body.String())
	require.Contains(t, ownerTeam.Body.String(), "client@example.com")
}
