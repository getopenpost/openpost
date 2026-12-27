package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/apitokens"
	"github.com/openpost/backend/internal/services/auth"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/services/sessions"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

type instanceAdminTestServer struct {
	echo        *echo.Echo
	db          *bun.DB
	authService *auth.Service
	handler     *InstanceAdminHandler
}

func browserSessionTestAuthenticator() middleware.Authenticator {
	return workspaceTestAuthenticator{
		"web-token": {
			UserID: "user-1", Email: "user@example.com", SessionID: "browser-session",
		},
	}
}

func unboundCLIFullTestAuthenticator() middleware.Authenticator {
	return workspaceTestAuthenticator{
		"web-token": {
			UserID: "user-1", Email: "user@example.com", Scope: apitokens.ScopeCLI, TokenID: "cli-token",
		},
	}
}

func newInstanceAdminTestServer(
	t *testing.T,
	isAdmin bool,
	authenticator middleware.Authenticator,
) *instanceAdminTestServer {
	t.Helper()

	db := testdb.New(t)
	now := time.Date(2026, time.July, 28, 12, 0, 0, 0, time.UTC)
	users := []models.User{
		{ID: "user-1", Email: "admin@example.com", DisplayName: "Instance Admin", PasswordHash: "hash", IsAdmin: isAdmin, CreatedAt: now.AddDate(0, 0, -40)},
		{ID: "user-2", Email: "newest@example.com", DisplayName: "Newest User", PasswordHash: "hash", CreatedAt: now.AddDate(0, 0, -1)},
		{ID: "user-3", Email: "second@example.com", PasswordHash: "hash", CreatedAt: now.AddDate(0, 0, -2)},
	}
	_, err := db.NewInsert().Model(&users).Exec(context.Background())
	require.NoError(t, err)

	organization := &models.Organization{
		ID: "organization-1", Name: "Team", CreatedByID: "user-2", CreatedAt: now.AddDate(0, 0, -20),
	}
	_, err = db.NewInsert().Model(organization).Exec(context.Background())
	require.NoError(t, err)
	organizationMembers := []models.OrganizationMember{
		{OrganizationID: organization.ID, UserID: "user-2", Role: models.OrganizationRoleOwner, CreatedAt: now.AddDate(0, 0, -20)},
		{OrganizationID: organization.ID, UserID: "user-3", Role: models.OrganizationRoleMember, CreatedAt: now.AddDate(0, 0, -10)},
	}
	_, err = db.NewInsert().Model(&organizationMembers).Exec(context.Background())
	require.NoError(t, err)

	workspaces := []models.Workspace{
		{ID: "workspace-1", OrganizationID: organization.ID, Name: "First workspace", CreatedAt: now.AddDate(0, 0, -20)},
		{ID: "workspace-2", OrganizationID: organization.ID, Name: "Second workspace", CreatedAt: now.AddDate(0, 0, -10)},
	}
	_, err = db.NewInsert().Model(&workspaces).Exec(context.Background())
	require.NoError(t, err)
	members := []models.WorkspaceMember{
		{WorkspaceID: "workspace-1", UserID: "user-2", Role: models.WorkspaceRoleAdmin},
		{WorkspaceID: "workspace-2", UserID: "user-2", Role: models.WorkspaceRoleEditor},
		{WorkspaceID: "workspace-1", UserID: "user-3", Role: models.WorkspaceRoleViewer},
	}
	_, err = db.NewInsert().Model(&members).Exec(context.Background())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.BillingSubscription{
		OrganizationID:         organization.ID,
		Provider:               "paddle",
		ProviderCustomerID:     "customer-1",
		ProviderSubscriptionID: "subscription-1",
		Status:                 "active",
		PlanID:                 "founder",
		EntitlementSnapshot:    "{}",
		RawPayload:             "{}",
		CreatedAt:              now.AddDate(0, 0, -15),
		UpdatedAt:              now.AddDate(0, 0, -1),
	}).Exec(context.Background())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.SocialAccount{
		ID: "social-account-1", WorkspaceID: "workspace-1", Slug: "openpost", Platform: "x",
		AccountID: "provider-account-1", AccessTokenEnc: []byte("encrypted"), IsActive: true,
		CreatedAt: now.AddDate(0, 0, -10),
	}).Exec(context.Background())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.UserSession{
		ID: "target-session", UserID: "user-2", UserAgent: "Test Browser",
		ExpiresAt: now.AddDate(0, 0, 5), LastUsedAt: now.Add(-2 * time.Hour),
		CreatedAt: now.AddDate(0, 0, -1),
	}).Exec(context.Background())
	require.NoError(t, err)

	publications := []models.Publication{
		{
			ID: "publication-1", WorkspaceID: "workspace-1", CreatedByID: "user-2", Title: "Published",
			SourceContent: "Published", Status: models.PublicationStatusPublished,
			ActualRunAt: now.AddDate(0, 0, -3), CreatedAt: now.AddDate(0, 0, -3), UpdatedAt: now.AddDate(0, 0, -3),
		},
		{
			ID: "publication-2", WorkspaceID: "workspace-1", CreatedByID: "user-2", Title: "Failed",
			SourceContent: "Failed", Status: models.PublicationStatusFailed,
			ActualRunAt: now.AddDate(0, 0, -2), CreatedAt: now.AddDate(0, 0, -2), UpdatedAt: now.AddDate(0, 0, -2),
		},
	}
	_, err = db.NewInsert().Model(&publications).Exec(context.Background())
	require.NoError(t, err)
	renditions := []models.Rendition{
		{
			ID: "rendition-1", PublicationID: "publication-1", SocialAccountID: "social-account-1",
			Platform: "x", Profile: "short_text", Status: models.RenditionStatusPublished,
		},
		{
			ID: "rendition-2", PublicationID: "publication-2", SocialAccountID: "social-account-1",
			Platform: "x", Profile: "short_text", Status: models.RenditionStatusFailed,
		},
	}
	_, err = db.NewInsert().Model(&renditions).Exec(context.Background())
	require.NoError(t, err)

	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	authService := auth.NewService("instance-admin-test-secret")
	handler := NewInstanceAdminHandler(
		db,
		authenticator,
		authService,
		sessions.NewService(db),
		"https://app.openpost.test", "user-1",
	)
	handler.now = func() time.Time { return now }
	handler.RegisterRoutes(api)
	return &instanceAdminTestServer{echo: e, db: db, authService: authService, handler: handler}
}

func (s *instanceAdminTestServer) get(t *testing.T, path, token string) *httptest.ResponseRecorder {
	t.Helper()

	req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, path, nil)
	req.Header.Set("Authorization", "Bearer "+token)
	rec := httptest.NewRecorder()
	s.echo.ServeHTTP(rec, req)
	return rec
}

func (s *instanceAdminTestServer) post(
	t *testing.T,
	path string,
	body any,
	token string,
) *httptest.ResponseRecorder {
	t.Helper()

	var payload bytes.Buffer
	require.NoError(t, json.NewEncoder(&payload).Encode(body))
	req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, path, &payload)
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	s.echo.ServeHTTP(rec, req)
	return rec
}

func (s *instanceAdminTestServer) put(
	t *testing.T,
	path string,
	body any,
	token string,
) *httptest.ResponseRecorder {
	t.Helper()

	var payload bytes.Buffer
	require.NoError(t, json.NewEncoder(&payload).Encode(body))
	req := httptest.NewRequestWithContext(t.Context(), http.MethodPut, path, &payload)
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	s.echo.ServeHTTP(rec, req)
	return rec
}

func TestInstanceAdminCreatesAndConsumesOneUseImpersonationLink(t *testing.T) {
	t.Parallel()

	srv := newInstanceAdminTestServer(t, true, workspaceTestAuthenticator{
		"admin-session-token": {
			UserID: "user-1", Email: "admin@example.com", SessionID: "admin-session",
		},
	})
	now := time.Now().UTC().Truncate(time.Second)
	srv.handler.now = func() time.Time { return now }
	createResp := srv.post(
		t,
		"/api/v1/admin/users/user-2/impersonation-links",
		map[string]string{},
		"admin-session-token",
	)
	require.Equal(t, http.StatusOK, createResp.Code, createResp.Body.String())
	var created struct {
		URL       string `json:"url"`
		ExpiresAt string `json:"expires_at"`
	}
	require.NoError(t, json.Unmarshal(createResp.Body.Bytes(), &created))
	require.True(t, strings.HasPrefix(created.URL, "https://app.openpost.test/impersonate#code="))
	require.NotEmpty(t, created.ExpiresAt)
	code := strings.TrimPrefix(created.URL, "https://app.openpost.test/impersonate#code=")
	require.NotEmpty(t, code)

	var grant models.UserImpersonationGrant
	require.NoError(t, srv.db.NewSelect().Model(&grant).Scan(t.Context()))
	require.NotEqual(t, code, grant.TokenHash)
	require.Equal(t, "user-1", grant.AdminUserID)
	require.Equal(t, "user-2", grant.TargetUserID)
	require.True(t, grant.UsedAt.IsZero())
	var scope models.UserImpersonationGrantOrganization
	require.NoError(t, srv.db.NewSelect().Model(&scope).Scan(t.Context()))
	require.Equal(t, grant.ID, scope.GrantID)
	require.Equal(t, "organization-1", scope.OrganizationID)

	consumeResp := srv.post(
		t,
		"/api/v1/auth/impersonation",
		map[string]string{"code": code},
		"",
	)
	require.Equal(t, http.StatusOK, consumeResp.Code, consumeResp.Body.String())
	require.Contains(t, consumeResp.Header().Get("Set-Cookie"), "openpost_session=")
	require.Contains(t, consumeResp.Header().Get("Set-Cookie"), "HttpOnly")
	cookies := consumeResp.Result().Cookies()
	require.Len(t, cookies, 1)
	claims, err := srv.authService.ValidateToken(cookies[0].Value)
	require.NoError(t, err)
	require.Equal(t, "user-2", claims.UserID)
	require.NotEmpty(t, claims.SessionID)

	require.NoError(t, srv.db.NewSelect().Model(&grant).WherePK().Scan(t.Context()))
	require.False(t, grant.UsedAt.IsZero())

	secondConsume := srv.post(
		t,
		"/api/v1/auth/impersonation",
		map[string]string{"code": code},
		"",
	)
	require.Equal(t, http.StatusBadRequest, secondConsume.Code, secondConsume.Body.String())
}

func TestInstanceAdminAuthorization(t *testing.T) {
	t.Parallel()

	t.Run("unscoped CLI bearer token", func(t *testing.T) {
		t.Parallel()

		srv := newInstanceAdminTestServer(t, true, unboundCLIFullTestAuthenticator())
		for _, path := range []string{"/api/v1/admin/overview", "/api/v1/admin/users"} {
			response := srv.get(t, path, "web-token")
			require.Equal(t, http.StatusForbidden, response.Code, path+": "+response.Body.String())
			require.Contains(t, response.Body.String(), "browser session")
		}
	})

	t.Run("non-admin browser session", func(t *testing.T) {
		t.Parallel()

		nonAdmin := newInstanceAdminTestServer(t, false, browserSessionTestAuthenticator())
		resp := nonAdmin.get(t, "/api/v1/admin/users", "web-token")
		require.Equal(t, http.StatusForbidden, resp.Code, resp.Body.String())
		require.Contains(t, resp.Body.String(), "instance admin role required")
	})

	t.Run("workspace-scoped credential", func(t *testing.T) {
		t.Parallel()

		scoped := newInstanceAdminTestServer(t, true, workspaceTestAuthenticator{
			"scoped-token": {
				UserID: "user-1", Email: "admin@example.com", WorkspaceID: "workspace-1", SessionID: "browser-session",
			},
		})
		resp := scoped.get(t, "/api/v1/admin/overview", "scoped-token")
		require.Equal(t, http.StatusForbidden, resp.Code, resp.Body.String())
		require.Contains(t, resp.Body.String(), "unscoped credentials")
	})
}

func TestInstanceAdminImpersonationGuards(t *testing.T) {
	t.Parallel()

	t.Run("creation requires browser session and non-admin target", func(t *testing.T) {
		t.Parallel()

		srv := newInstanceAdminTestServer(t, true, workspaceTestAuthenticator{
			"api-token": {
				UserID: "user-1", Email: "admin@example.com", Scope: apitokens.ScopeCLI, TokenID: "cli-token",
			},
			"admin-session-token": {
				UserID: "user-1", Email: "admin@example.com", SessionID: "admin-session",
			},
		})
		noSession := srv.post(t, "/api/v1/admin/users/user-2/impersonation-links", map[string]string{}, "api-token")
		require.Equal(t, http.StatusForbidden, noSession.Code, noSession.Body.String())
		require.Contains(t, noSession.Body.String(), "browser session")

		adminTarget := srv.post(t, "/api/v1/admin/users/user-1/impersonation-links", map[string]string{}, "admin-session-token")
		require.Equal(t, http.StatusConflict, adminTarget.Code, adminTarget.Body.String())
	})

	t.Run("consumption rejects signed-in browser", func(t *testing.T) {
		t.Parallel()

		srv := newInstanceAdminTestServer(t, true, testAuthenticator{})
		req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/v1/auth/impersonation", strings.NewReader(`{"code":"unused-code"}`))
		req.Header.Set("Content-Type", "application/json")
		req.AddCookie(&http.Cookie{Name: "openpost_session", Value: "existing-session"})
		rec := httptest.NewRecorder()
		srv.echo.ServeHTTP(rec, req)

		require.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
		require.Contains(t, rec.Body.String(), "private browser window")
	})
}

func TestOnlyOwnerCanAssignPlans(t *testing.T) {
	srv := newInstanceAdminTestServer(t, true, browserSessionTestAuthenticator())
	for _, owner := range []string{"", "user-2"} {
		srv.handler.ownerID = owner
		r := srv.put(t, "/api/v1/admin/users/user-2/plan", map[string]string{"plan_id": "team"}, "web-token")
		require.Equal(t, 403, r.Code)
		r = srv.post(t, "/api/v1/admin/users", map[string]string{"email": "support@example.test", "password": "testing-long-password-42A", "plan_id": "team"}, "web-token")
		require.Equal(t, 403, r.Code)
	}
}

func TestInstanceAdminUserPlanOverride(t *testing.T) {
	t.Parallel()

	srv := newInstanceAdminTestServer(t, true, browserSessionTestAuthenticator())
	protected := srv.put(t, "/api/v1/admin/users/user-2/plan", map[string]any{"plan_id": "team"}, "web-token")
	require.Equal(t, http.StatusConflict, protected.Code, protected.Body.String())
	_, err := srv.db.ExecContext(t.Context(), "DELETE FROM billing_subscriptions WHERE organization_id='organization-1' AND provider='paddle'")
	require.NoError(t, err)
	assignResp := srv.put(t, "/api/v1/admin/users/user-2/plan", map[string]any{"plan_id": "team"}, "web-token")
	require.Equal(t, http.StatusOK, assignResp.Code, assignResp.Body.String())

	var sub models.BillingSubscription
	require.NoError(t, srv.db.NewSelect().Model(&sub).Where("organization_id = ?", "organization-1").Scan(t.Context()))
	require.Equal(t, models.BillingProviderAdmin, sub.Provider)
	require.Equal(t, "team", sub.PlanID)
	require.Equal(t, "active", sub.Status)
	require.Empty(t, sub.WorkspaceID)

	decision, err := entitlements.NewSubscriptionService(srv.db, nil).Check(t.Context(), entitlements.Request{
		OrganizationID: "organization-1",
		WorkspaceID:    "workspace-1",
		Limit:          entitlements.LimitSocialAccounts,
		Amount:         1,
	})
	require.NoError(t, err)
	require.True(t, decision.Allowed)
	require.Equal(t, int64(10), decision.Limit)

	removeResp := srv.put(t, "/api/v1/admin/users/user-2/plan", map[string]any{"plan_id": ""}, "web-token")
	require.Equal(t, http.StatusOK, removeResp.Code, removeResp.Body.String())

	count, err := srv.db.NewSelect().Model((*models.BillingSubscription)(nil)).Where("organization_id = ?", "organization-1").Count(t.Context())
	require.NoError(t, err)
	require.Zero(t, count)

	denied, err := entitlements.NewSubscriptionService(srv.db, nil).Check(t.Context(), entitlements.Request{
		OrganizationID: "organization-1",
		WorkspaceID:    "workspace-1",
		Limit:          entitlements.LimitSocialAccounts,
		Amount:         1,
	})
	require.NoError(t, err)
	require.False(t, denied.Allowed)
}

func TestInstanceAdminCreateUser(t *testing.T) {
	t.Parallel()

	body := map[string]any{"email": "Agency@Example.test", "password": "a-long-enough-password", "plan_id": "agency", "workspace_name": "Agency Co"}

	nonAdmin := newInstanceAdminTestServer(t, false, browserSessionTestAuthenticator())
	denied := nonAdmin.post(t, "/api/v1/admin/users", body, "web-token")
	require.Equal(t, http.StatusForbidden, denied.Code, denied.Body.String())

	srv := newInstanceAdminTestServer(t, true, browserSessionTestAuthenticator())
	created := srv.post(t, "/api/v1/admin/users", body, "web-token")
	require.Equal(t, http.StatusOK, created.Code, created.Body.String())
	var out struct {
		UserID, Email, OrganizationID, WorkspaceID, PlanID string
	}
	require.NoError(t, json.Unmarshal(created.Body.Bytes(), &struct {
		UserID         *string `json:"user_id"`
		Email          *string `json:"email"`
		OrganizationID *string `json:"organization_id"`
		WorkspaceID    *string `json:"workspace_id"`
		PlanID         *string `json:"plan_id"`
	}{&out.UserID, &out.Email, &out.OrganizationID, &out.WorkspaceID, &out.PlanID}))
	require.Equal(t, "agency@example.test", out.Email)
	require.Equal(t, "agency", out.PlanID)
	require.NotEmpty(t, out.WorkspaceID)

	duplicate := srv.post(t, "/api/v1/admin/users", body, "web-token")
	require.Equal(t, http.StatusConflict, duplicate.Code, duplicate.Body.String())

	weak := srv.post(t, "/api/v1/admin/users", map[string]any{"email": "weak@example.test", "password": "short"}, "web-token")
	require.Equal(t, http.StatusBadRequest, weak.Code, weak.Body.String())
}
