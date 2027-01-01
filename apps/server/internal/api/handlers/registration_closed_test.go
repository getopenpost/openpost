package handlers

import (
	"crypto/sha256"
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
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/auth"
	"github.com/openpost/backend/internal/services/billing"
	"github.com/openpost/backend/internal/services/sessions"
	"github.com/openpost/backend/internal/services/waitlist"
	"github.com/openpost/backend/internal/services/workspaceteam"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func TestClosedRegistrationAdmitsTheFirstAccountAndInvitees(t *testing.T) {
	t.Parallel()

	db := testdb.New(t)
	authService := auth.NewService("closed-registration-handler-secret")
	handler := NewAuthHandler(db, authService, nil, nil, nil, true)
	handler.SetSessionService(sessions.NewService(db))
	e := echo.New()
	middleware.UseTrustedProxies(e, nil)
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	handler.Configuration(api)
	handler.Register(api)

	registrationEnabled := func() bool {
		t.Helper()
		response := jsonRequest(t, e, http.MethodGet, "/api/v1/auth/config", nil, "")
		require.Equal(t, http.StatusOK, response.Code, response.Body.String())
		var body struct {
			RegistrationEnabled bool `json:"registration_enabled"`
		}
		require.NoError(t, json.Unmarshal(response.Body.Bytes(), &body))
		return body.RegistrationEnabled
	}
	register := func(email, invitationToken string) int {
		t.Helper()
		body := map[string]any{"email": email, "password": "password-1234"}
		if invitationToken != "" {
			body["invitation_token"] = invitationToken
		}
		return jsonRequest(t, e, http.MethodPost, "/api/v1/auth/register", body, "").Code
	}

	require.True(t, registrationEnabled(), "a fresh instance offers sign-up to its first administrator")
	require.Equal(t, http.StatusOK, register("owner@example.com", ""))
	var owner models.User
	require.NoError(t, db.NewSelect().Model(&owner).Where("email = ?", "owner@example.com").Scan(t.Context()))
	require.True(t, owner.IsAdmin)

	require.False(t, registrationEnabled())
	require.Equal(t, http.StatusForbidden, register("stranger@example.com", ""))

	const token = "invitation-token-for-the-invitee"
	seedFKWorkspace(t, db, "workspace-1", "", owner.ID)
	_, err := db.NewInsert().Model(&models.WorkspaceInvitation{
		ID: "invitation-1", WorkspaceID: "workspace-1", Email: "invitee@example.com", Role: "editor",
		InvitedByUserID: owner.ID, TokenHash: workspaceteam.HashInvitationToken(token), ExpiresAt: time.Now().Add(time.Hour),
	}).Exec(t.Context())
	require.NoError(t, err)

	require.Equal(t, http.StatusForbidden, register("stranger@example.com", token), "the token admits only its invited address")
	require.Equal(t, http.StatusForbidden, register("invitee@example.com", "not-the-invitation-token"))
	require.Equal(t, http.StatusOK, register("invitee@example.com", token))

	users, err := db.NewSelect().Model((*models.User)(nil)).Count(t.Context())
	require.NoError(t, err)
	require.EqualValues(t, 2, users)
}

func TestHostedWaitlistAdmitsInviteesWithoutAPurchaseChoice(t *testing.T) {
	t.Parallel()

	db := testdb.New(t)
	handler := NewAuthHandler(db, auth.NewService("hosted-invitee-handler-secret"), nil, nil, nil, false)
	handler.SetSessionService(sessions.NewService(db))
	handler.SetWaitlist(waitlist.NewService(db, ""))
	handler.SetPurchaseChoices(nil, true)
	e := echo.New()
	middleware.UseTrustedProxies(e, nil)
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	handler.Register(api)

	const owner = "owner-1"
	seedFKWorkspace(t, db, "workspace-1", "", owner)
	const token = "hosted-invitation-token"
	_, err := db.NewInsert().Model(&models.WorkspaceInvitation{
		ID: "invitation-1", WorkspaceID: "workspace-1", Email: "invitee@example.com", Role: "editor",
		InvitedByUserID: owner, TokenHash: workspaceteam.HashInvitationToken(token), ExpiresAt: time.Now().Add(time.Hour),
	}).Exec(t.Context())
	require.NoError(t, err)

	register := func(email, invitationToken string) int {
		t.Helper()
		body := map[string]any{"email": email, "password": "password-1234"}
		if invitationToken != "" {
			body["invitation_token"] = invitationToken
		}
		return jsonRequest(t, e, http.MethodPost, "/api/v1/auth/register", body, "").Code
	}

	require.Equal(t, http.StatusForbidden, register("invitee@example.com", ""))
	require.Equal(t, http.StatusForbidden, register("stranger@example.com", token))
	require.Equal(t, http.StatusOK, register("invitee@example.com", token))
}

func TestPrivateHostedSignupKeepsPublicWaitlistAndRequiresPlan(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	handler := NewAuthHandler(db, auth.NewService("signup-handler-secret"), nil, nil, nil, false)
	handler.SetSessionService(sessions.NewService(db))
	gate := waitlist.NewService(db, "")
	code := strings.Repeat("a", 64)
	gate.SetSignupLinkHash(fmt.Sprintf("%x", sha256.Sum256([]byte(code))))
	handler.SetWaitlist(gate)
	plans := billing.NewService(nil, "", billing.PaddleConfig{
		Plans:                billing.DefaultPlanCatalog(billing.PaddlePriceIDs{}, billing.PaddlePriceIDs{}, billing.PaddlePriceIDs{}),
		PurchaseChoiceSecret: strings.Repeat("p", 32),
	})
	handler.SetPurchaseChoices(plans, true)
	e := echo.New()
	middleware.UseTrustedProxies(e, nil)
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	handler.Configuration(api)
	handler.Register(api)
	NewOIDCHandler(nil, handler, nil).registerPublicRoutes(api)
	request := func(path, key, body string) *httptest.ResponseRecorder {
		t.Helper()
		method := http.MethodGet
		if body != "" {
			method = http.MethodPost
		}
		req := httptest.NewRequestWithContext(t.Context(), method, "/api/v1/auth/"+path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		if key != "" {
			req.AddCookie(&http.Cookie{Name: "__Secure-openpost_signup", Value: key})
		}
		rec := httptest.NewRecorder()
		e.ServeHTTP(rec, req)
		return rec
	}
	choice, err := plans.CreatePurchaseChoice("founder", "monthly")
	require.NoError(t, err)
	payload := `{"email":"new@example.com","password":"password-1234","purchase_choice_token":"` + choice.Token + `"}`
	for _, invalid := range []string{"", strings.Repeat("b", 64)} {
		require.Contains(t, request("config", invalid, "").Body.String(), `"waitlist_enabled":true`)
		require.Equal(t, http.StatusForbidden, request("register", invalid, payload).Code)
		require.Equal(t, http.StatusForbidden, request("oidc/google/start?signup=true", invalid, "").Code)
	}
	cfg := request("config", code, "")
	require.Contains(t, cfg.Body.String(), `"registration_enabled":true`)
	require.Contains(t, cfg.Body.String(), `"waitlist_enabled":false`)
	require.Contains(t, request("oidc/google/start?signup=true", code, "").Body.String(), "purchase choice is required")
	require.Equal(t, http.StatusBadRequest, request("register", code, `{"email":"new@example.com","password":"password-1234"}`).Code)
	created := request("register", code, payload)
	require.Equal(t, http.StatusOK, created.Code, created.Body.String())
	gate.SetSignupLinkHash("")
	require.Contains(t, request("config", code, "").Body.String(), `"waitlist_enabled":true`)
}
