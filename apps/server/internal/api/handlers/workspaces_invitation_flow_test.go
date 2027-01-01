package handlers

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

func createTestInvitation(t *testing.T, srv *workspaceTestServer, email, role string) string {
	t.Helper()
	created := srv.postJSON(t, "/api/v1/workspaces/ws-1/invitations", map[string]string{
		"email": email, "role": role,
	}, "admin-token")
	require.Equal(t, http.StatusOK, created.Code, created.Body.String())
	var invitation WorkspaceInvitationResponse
	require.NoError(t, json.Unmarshal(created.Body.Bytes(), &invitation))
	acceptURL, err := url.Parse(invitation.AcceptURL)
	require.NoError(t, err)
	token := acceptURL.Query().Get("token")
	require.NotEmpty(t, token)
	return token
}

// The invite page can send accept twice (a remount, a retry after a lost
// response). The second call for the same person must report the same success.
func TestAcceptingAnAcceptedInvitationAgainSucceedsForTheSameUser(t *testing.T) {
	t.Parallel()
	authenticator := workspaceTestAuthenticator{
		"admin-token":   {UserID: "admin-1", Email: "admin@example.com"},
		"invitee-token": {UserID: "invitee-1", Email: "invitee@example.com"},
		"other-token":   {UserID: "other-1", Email: "other@example.com"},
	}
	srv := newWorkspaceTestServerWithAuthenticator(t, nil, authenticator)
	seedWorkspaceUserAndMember(t, srv.db, "admin-1", "admin@example.com", models.WorkspaceRoleAdmin)
	for id, email := range map[string]string{"invitee-1": "invitee@example.com", "other-1": "other@example.com"} {
		_, err := srv.db.NewInsert().Model(&models.User{ID: id, Email: email}).Exec(t.Context())
		require.NoError(t, err)
	}
	token := createTestInvitation(t, srv, "invitee@example.com", "editor")

	for attempt := range 2 {
		accepted := srv.postJSON(t, "/api/v1/workspace-invitations/accept", map[string]string{"token": token}, "invitee-token")
		require.Equal(t, http.StatusOK, accepted.Code, "attempt %d: %s", attempt, accepted.Body.String())
		var body struct {
			WorkspaceID   string `json:"workspace_id"`
			WorkspaceName string `json:"workspace_name"`
			Role          string `json:"role"`
			Accepted      bool   `json:"accepted"`
		}
		require.NoError(t, json.Unmarshal(accepted.Body.Bytes(), &body))
		require.Equal(t, "ws-1", body.WorkspaceID)
		require.Equal(t, "Launch", body.WorkspaceName)
		require.Equal(t, "editor", body.Role)
		require.True(t, body.Accepted)
	}
	members, err := srv.db.NewSelect().Model((*models.WorkspaceMember)(nil)).
		Where("workspace_id = ? AND user_id = ?", "ws-1", "invitee-1").Count(t.Context())
	require.NoError(t, err)
	require.EqualValues(t, 1, members)

	other := srv.postJSON(t, "/api/v1/workspace-invitations/accept", map[string]string{"token": token}, "other-token")
	require.Equal(t, http.StatusConflict, other.Code, other.Body.String())
}

func TestInvitationPreviewNamesTheWorkspaceInviterAndInvitedEmail(t *testing.T) {
	t.Parallel()
	authenticator := workspaceTestAuthenticator{
		"admin-token": {UserID: "admin-1", Email: "admin@example.com"},
	}
	srv := newWorkspaceTestServerWithAuthenticator(t, nil, authenticator)
	seedWorkspaceUserAndMember(t, srv.db, "admin-1", "admin@example.com", models.WorkspaceRoleAdmin)
	_, err := srv.db.NewUpdate().Model((*models.User)(nil)).Set("display_name = ?", "Rodrigo").
		Where("id = ?", "admin-1").Exec(t.Context())
	require.NoError(t, err)
	token := createTestInvitation(t, srv, "invitee@example.com", "editor")

	preview := srv.getJSON(t, "/api/v1/workspace-invitations/preview?token="+url.QueryEscape(token), "")
	require.Equal(t, http.StatusOK, preview.Code, preview.Body.String())
	var body WorkspaceInvitationPreviewResponse
	require.NoError(t, json.Unmarshal(preview.Body.Bytes(), &body))
	require.Equal(t, WorkspaceInvitationPreviewResponse{
		WorkspaceName: "Launch",
		InviterName:   "Rodrigo",
		Email:         "invitee@example.com",
		Role:          "editor",
		Status:        "pending",
	}, body)

	unknown := srv.getJSON(t, "/api/v1/workspace-invitations/preview?token=not-a-real-token", "")
	require.Equal(t, http.StatusNotFound, unknown.Code, unknown.Body.String())
}

// A notification carries no proof that the person reads the invited mailbox, so
// joining from it needs a verified address. The link we mailed is that proof.
func TestJoiningWithoutTheLinkNeedsAVerifiedAddress(t *testing.T) {
	t.Parallel()
	authenticator := workspaceTestAuthenticator{
		"admin-token":      {UserID: "admin-1", Email: "admin@example.com"},
		"unverified-token": {UserID: "unverified-1", Email: "unverified@example.com"},
		"verified-token":   {UserID: "verified-1", Email: "verified@example.com"},
	}
	srv := newWorkspaceTestServerWithAuthenticator(t, nil, authenticator)
	seedWorkspaceUserAndMember(t, srv.db, "admin-1", "admin@example.com", models.WorkspaceRoleAdmin)
	for _, user := range []models.User{
		{ID: "unverified-1", Email: "unverified@example.com"},
		{ID: "verified-1", Email: "verified@example.com", EmailVerifiedAt: time.Now().UTC()},
	} {
		_, err := srv.db.NewInsert().Model(&user).Exec(t.Context())
		require.NoError(t, err)
	}
	links := map[string]string{}
	acceptByID := func(email, token string) *httptest.ResponseRecorder {
		links[email] = createTestInvitation(t, srv, email, "editor")
		var invitationID string
		require.NoError(t, srv.db.NewSelect().Model((*models.WorkspaceInvitation)(nil)).Column("id").
			Where("email = ?", email).Scan(t.Context(), &invitationID))
		return srv.postJSON(t, "/api/v1/workspace-invitations/"+invitationID+"/accept", map[string]string{}, token)
	}

	refused := acceptByID("unverified@example.com", "unverified-token")
	require.Equal(t, http.StatusConflict, refused.Code, refused.Body.String())
	require.Contains(t, refused.Body.String(), "invitation email")
	joined, err := srv.db.NewSelect().Model((*models.WorkspaceMember)(nil)).
		Where("user_id = ?", "unverified-1").Exists(t.Context())
	require.NoError(t, err)
	require.False(t, joined)

	withLink := srv.postJSON(t, "/api/v1/workspace-invitations/accept",
		map[string]string{"token": links["unverified@example.com"]}, "unverified-token")
	require.Equal(t, http.StatusOK, withLink.Code, withLink.Body.String())

	verified := acceptByID("verified@example.com", "verified-token")
	require.Equal(t, http.StatusOK, verified.Code, verified.Body.String())
}

func TestInvitationPreviewByIDRequiresTheVerifiedInvitedAddress(t *testing.T) {
	t.Parallel()
	authenticator := workspaceTestAuthenticator{
		"admin-token":   {UserID: "admin-1", Email: "admin@example.com"},
		"invitee-token": {UserID: "invitee-1", Email: "invitee@example.com"},
		"other-token":   {UserID: "other-1", Email: "other@example.com"},
		"bound-invitee": {UserID: "invitee-1", Email: "invitee@example.com", WorkspaceID: "ws-other"},
	}
	srv := newWorkspaceTestServerWithAuthenticator(t, nil, authenticator)
	seedWorkspaceUserAndMember(t, srv.db, "admin-1", "admin@example.com", models.WorkspaceRoleAdmin)
	_, err := srv.db.NewUpdate().Model((*models.User)(nil)).Set("display_name = ?", "Rodrigo").
		Where("id = ?", "admin-1").Exec(t.Context())
	require.NoError(t, err)
	for id, email := range map[string]string{"invitee-1": "invitee@example.com", "other-1": "other@example.com"} {
		_, err := srv.db.NewInsert().Model(&models.User{ID: id, Email: email}).Exec(t.Context())
		require.NoError(t, err)
	}
	created := srv.postJSON(t, "/api/v1/workspaces/ws-1/invitations", map[string]string{
		"email": "invitee@example.com", "role": "editor",
	}, "admin-token")
	require.Equal(t, http.StatusOK, created.Code, created.Body.String())
	var invitation WorkspaceInvitationResponse
	require.NoError(t, json.Unmarshal(created.Body.Bytes(), &invitation))
	require.NotEmpty(t, invitation.ID)

	path := "/api/v1/workspace-invitations/" + url.PathEscape(invitation.ID) + "/preview"

	unauthenticated := srv.getJSON(t, path, "")
	require.Equal(t, http.StatusUnauthorized, unauthenticated.Code, unauthenticated.Body.String())

	other := srv.getJSON(t, path, "other-token")
	require.Equal(t, http.StatusForbidden, other.Code, other.Body.String())
	require.NotContains(t, other.Body.String(), "Launch")
	require.NotContains(t, other.Body.String(), "invitee@example.com")
	require.NotContains(t, other.Body.String(), "Rodrigo")

	bound := srv.getJSON(t, path, "bound-invitee")
	require.Equal(t, http.StatusForbidden, bound.Code, bound.Body.String())

	unverified := srv.getJSON(t, path, "invitee-token")
	require.Equal(t, http.StatusConflict, unverified.Code, unverified.Body.String())
	require.Contains(t, unverified.Body.String(), "invitation email")
	require.NotContains(t, unverified.Body.String(), "Launch")
	require.NotContains(t, unverified.Body.String(), "Rodrigo")

	_, err = srv.db.NewUpdate().Model((*models.User)(nil)).Set("email_verified_at = ?", time.Now().UTC()).
		Where("id = ?", "invitee-1").Exec(t.Context())
	require.NoError(t, err)
	preview := srv.getJSON(t, path, "invitee-token")
	require.Equal(t, http.StatusOK, preview.Code, preview.Body.String())
	var body WorkspaceInvitationPreviewResponse
	require.NoError(t, json.Unmarshal(preview.Body.Bytes(), &body))
	require.Equal(t, WorkspaceInvitationPreviewResponse{
		WorkspaceName: "Launch",
		InviterName:   "Rodrigo",
		Email:         "invitee@example.com",
		Role:          "editor",
		Status:        "pending",
	}, body)

	unknown := srv.getJSON(t, "/api/v1/workspace-invitations/missing-id/preview", "invitee-token")
	require.Equal(t, http.StatusNotFound, unknown.Code, unknown.Body.String())
}
