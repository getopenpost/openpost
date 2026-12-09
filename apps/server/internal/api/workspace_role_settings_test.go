package api

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/apitokens"
	cliauth "github.com/openpost/backend/internal/services/cli_auth"
	"github.com/openpost/backend/internal/services/externalapps"
	"github.com/openpost/backend/internal/services/mcpoauth"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/sessions"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

// roleSettingsAuthenticator signs a request in as the user named by its bearer
// token, through a browser session, so each role is tested with the widest
// credential a person can hold.
type roleSettingsAuthenticator struct{}

func (roleSettingsAuthenticator) AuthenticateBearer(_ context.Context, token string) (*middleware.Principal, error) {
	switch token {
	case "admin-1", "editor-1", "client-1", "viewer-1", "confined-1":
		return &middleware.Principal{UserID: token, Email: token + "@example.test", SessionID: "session-" + token}, nil
	}
	return nil, apitokens.ErrInvalidToken
}

// TestWorkspaceSettingsEndpointsFollowTheRoleMatrix drives every settings-type
// endpoint through the real router as each workspace role. The expectations
// come from docs/development/roles-and-permissions.md, not from the handlers:
// only an admin changes how the workspace is set up and who is in it, an
// editor additionally keeps the brand kit and account disconnects because
// they serve content work, and a client or viewer changes none of it.
func TestWorkspaceSettingsEndpointsFollowTheRoleMatrix(t *testing.T) {
	db := testdb.New(t)
	ctx := t.Context()
	insert := func(model any) {
		t.Helper()
		_, err := db.NewInsert().Model(model).Exec(ctx)
		require.NoError(t, err)
	}
	insert(&[]models.User{
		{ID: "admin-1", Email: "admin-1@example.test"},
		{ID: "editor-1", Email: "editor-1@example.test"},
		{ID: "client-1", Email: "client-1@example.test"},
		{ID: "viewer-1", Email: "viewer-1@example.test"},
		{ID: "confined-1", Email: "confined-1@example.test"},
		{ID: "target-1", Email: "target-1@example.test"},
	})
	insert(&models.Organization{ID: "organization-1", Name: "Agency", CreatedByID: "admin-1"})
	insert(&[]models.Workspace{
		{ID: "ws-1", OrganizationID: "organization-1", Name: "Brand"},
		{ID: "ws-2", OrganizationID: "organization-1", Name: "Confined", ClientReviewOnly: true},
	})
	member := func(workspaceID, userID, role string) models.WorkspaceMember {
		return models.WorkspaceMember{WorkspaceID: workspaceID, UserID: userID, Role: role, Status: models.WorkspaceMemberStatusActive}
	}
	insert(&[]models.WorkspaceMember{
		member("ws-1", "admin-1", models.WorkspaceRoleAdmin),
		member("ws-1", "editor-1", models.WorkspaceRoleEditor),
		member("ws-1", "client-1", models.WorkspaceRoleClient),
		member("ws-1", "viewer-1", models.WorkspaceRoleViewer),
		member("ws-1", "target-1", models.WorkspaceRoleEditor),
		member("ws-2", "admin-1", models.WorkspaceRoleAdmin),
		member("ws-2", "confined-1", models.WorkspaceRoleClient),
		member("ws-2", "target-1", models.WorkspaceRoleEditor),
	})
	insert(&models.PostingSchedule{ID: "schedule-1", WorkspaceID: "ws-1", UTCHour: 9, DayOfWeek: 1})
	insert(&models.PostingSchedule{ID: "schedule-2", WorkspaceID: "ws-2", UTCHour: 9, DayOfWeek: 1})

	tokens := apitokens.NewService(db)
	notificationService := notifications.NewService(db)
	server := echo.New()
	humaAPI := humaecho.NewV4WithGroup(server, server.Group("/api/v1"), OpenAPIConfig("1.0.0"))
	RegisterHumaRoutes(humaAPI, RouteDeps{
		DB:                  db,
		Authenticator:       roleSettingsAuthenticator{},
		APITokenService:     tokens,
		SessionService:      sessions.NewService(db),
		CLIAuthService:      cliauth.NewService(db, tokens),
		MCPOAuthService:     mcpoauth.NewService(db, tokens),
		ExternalApps:        externalapps.NewService(db, tokens, "https://app.example.test"),
		NotificationService: notificationService,
	})

	call := func(user, method, path string, body any) int {
		t.Helper()
		raw := bytes.NewBuffer(nil)
		if body != nil {
			require.NoError(t, json.NewEncoder(raw).Encode(body))
		}
		request := httptest.NewRequestWithContext(ctx, method, "/api/v1"+path, raw)
		request.Header.Set("Authorization", "Bearer "+user)
		request.Header.Set("Content-Type", "application/json")
		response := httptest.NewRecorder()
		server.ServeHTTP(response, request)
		return response.Code
	}

	type endpoint struct {
		name, method, path string
		body               any
		// editorAllowed marks the settings an editor keeps because they serve
		// content work: the brand kit and disconnecting an account.
		editorAllowed bool
	}
	endpoints := func(workspaceID, scheduleID string) []endpoint {
		return []endpoint{
			{name: "workspace settings", method: http.MethodPatch, path: "/workspaces/" + workspaceID + "/settings", body: map[string]any{"name": "Renamed", "timezone": "Europe/Lisbon"}},
			{name: "client review setting", method: http.MethodPatch, path: "/workspaces/" + workspaceID + "/settings", body: map[string]any{"client_review_only": true}},
			{name: "create posting slot", method: http.MethodPost, path: "/posting-schedules", body: map[string]any{"workspace_id": workspaceID, "day_of_week": 2, "utc_hour": 10, "utc_minute": 0}},
			{name: "update posting slot", method: http.MethodPatch, path: "/posting-schedules/" + scheduleID, body: map[string]any{"day_of_week": 3, "utc_hour": 11}},
			{name: "delete posting slots", method: http.MethodPost, path: "/posting-schedules/batch-delete", body: map[string]any{"workspace_id": workspaceID, "ids": []string{scheduleID}}},
			{name: "brand kit", method: http.MethodPut, path: "/image-editor/brand-kit", body: map[string]any{"workspace_id": workspaceID, "name": "Brand", "colors": []any{}, "text_styles": []any{}, "backgrounds": []any{}, "fonts": []any{}}, editorAllowed: true},
			{name: "theme assignment", method: http.MethodPut, path: "/theme-assignments/" + workspaceID, body: map[string]any{}},
			{name: "workspace app branding", method: http.MethodPut, path: "/app-branding/" + workspaceID + "/workspace", body: map[string]any{"expected_revision": 0}},
			{name: "organization app branding", method: http.MethodPut, path: "/app-branding/" + workspaceID + "/organization", body: map[string]any{"expected_revision": 0}},
			{name: "invite member", method: http.MethodPost, path: "/workspaces/" + workspaceID + "/invitations", body: map[string]any{"email": "new@example.test", "role": "client"}},
			{name: "change member role", method: http.MethodPatch, path: "/workspaces/" + workspaceID + "/members/target-1", body: map[string]any{"role": "viewer"}},
			{name: "remove member", method: http.MethodDelete, path: "/workspaces/" + workspaceID + "/members/target-1"},
		}
	}
	refused := func(status int) bool { return status == http.StatusForbidden || status == http.StatusNotFound }

	for _, role := range []string{"editor-1", "client-1", "viewer-1"} {
		for _, ep := range endpoints("ws-1", "schedule-1") {
			status := call(role, ep.method, ep.path, ep.body)
			if role == "editor-1" && ep.editorAllowed {
				require.Less(t, status, 300, "%s should reach %s, got %d", role, ep.name, status)
				continue
			}
			require.True(t, refused(status), "%s must be refused %s, got %d", role, ep.name, status)
		}
	}
	// A client confined to review is refused everything a client is, in its
	// own workspace, even the brand kit an editor keeps.
	for _, ep := range endpoints("ws-2", "schedule-2") {
		status := call("confined-1", ep.method, ep.path, ep.body)
		require.True(t, refused(status), "a review-only client must be refused %s, got %d", ep.name, status)
	}

	// Disconnecting an account is content work for an editor, never for a
	// client or viewer. The client may connect and reconnect, not disconnect.
	insert(&models.SocialAccount{ID: "account-1", WorkspaceID: "ws-1", Platform: "x", AccountID: "x-1", AccountUsername: "agency", Slug: "x-agency", AccessTokenEnc: []byte("token"), IsActive: true})
	for _, role := range []string{"client-1", "viewer-1"} {
		status := call(role, http.MethodDelete, "/accounts/account-1", nil)
		require.True(t, refused(status), "%s must be refused account disconnect, got %d", role, status)
		status = call(role, http.MethodDelete, "/accounts/account-1/grant", nil)
		require.True(t, refused(status), "%s must be refused grant revocation, got %d", role, status)
	}
	// The editor is authorized: the account has no grant, so the request
	// reaches the grant rule and stops there instead of at authorization.
	require.Equal(t, http.StatusConflict, call("editor-1", http.MethodDelete, "/accounts/account-1", nil))

	// The workspace admin passes every workspace check. Organization branding
	// belongs to the organization's owners and admins, so a workspace admin
	// who holds no organization role is refused it. A lock that applies after
	// authorization (workspace branding needs the organization to allow
	// overrides) answers with its own status.
	admin := map[string]int{
		"workspace app branding":    http.StatusConflict,
		"organization app branding": http.StatusForbidden,
	}
	for _, ep := range endpoints("ws-1", "schedule-1") {
		status := call("admin-1", ep.method, ep.path, ep.body)
		if want, ok := admin[ep.name]; ok {
			require.Equal(t, want, status, "admin %s", ep.name)
			continue
		}
		require.Less(t, status, 300, "admin should reach %s, got %d", ep.name, status)
	}

	// Once the admin also owns the organization, organization branding opens,
	// and with overrides allowed so does the workspace branding override.
	insert(&models.OrganizationMember{OrganizationID: "organization-1", UserID: "admin-1", Role: models.OrganizationRoleOwner})
	require.Less(t, call("admin-1", http.MethodPut, "/app-branding/ws-1/organization", map[string]any{"expected_revision": 0, "allow_workspace_override": true}), 300)
	require.Less(t, call("admin-1", http.MethodPut, "/app-branding/ws-1/workspace", map[string]any{"expected_revision": 0}), 300)
	// The editor still cannot set the workspace override once it is allowed.
	require.True(t, refused(call("editor-1", http.MethodPut, "/app-branding/ws-1/workspace", map[string]any{"expected_revision": 1})))
}
