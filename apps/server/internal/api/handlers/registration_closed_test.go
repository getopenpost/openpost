package handlers

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/auth"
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
