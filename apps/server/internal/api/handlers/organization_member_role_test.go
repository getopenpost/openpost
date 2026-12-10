package handlers

import (
	"context"
	"errors"
	"net/http"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/organizationownership"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

// memberRoleReauth accepts the grant "recent" for the role change action from
// any browser session.
type memberRoleReauth struct{}

func (memberRoleReauth) ConsumeReauthGrant(_ context.Context, raw, _, sessionID, action string) error {
	if raw != "recent" || sessionID == "" || action != organizationownership.MemberRoleReauthAction {
		return errors.New("invalid grant")
	}
	return nil
}

func newMemberRoleHandlerTest(t *testing.T) (*echo.Echo, *bun.DB) {
	t.Helper()
	db := createHandlerTestDB(t, (*models.User)(nil), (*models.Organization)(nil), (*models.OrganizationMember)(nil), (*models.OrganizationSSOPolicy)(nil), (*models.IdentityAuditEvent)(nil))
	now := time.Now().UTC()
	users := []models.User{{ID: "owner", Email: "owner@example.com"}, {ID: "admin", Email: "admin@example.com"}, {ID: "member", Email: "member@example.com"}, {ID: "outsider", Email: "outsider@example.com"}}
	_, err := db.NewInsert().Model(&users).Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Organization{ID: "org", Name: "Acme", CreatedByID: "owner", CreatedAt: now, UpdatedAt: now}).Exec(t.Context())
	require.NoError(t, err)
	members := []models.OrganizationMember{{OrganizationID: "org", UserID: "owner", Role: models.OrganizationRoleOwner, CreatedAt: now}, {OrganizationID: "org", UserID: "admin", Role: models.OrganizationRoleAdmin, CreatedAt: now}, {OrganizationID: "org", UserID: "member", Role: models.OrganizationRoleMember, CreatedAt: now}}
	_, err = db.NewInsert().Model(&members).Exec(t.Context())
	require.NoError(t, err)
	auth := ownershipAuthenticator{
		"owner":  {UserID: "owner", Email: "owner@example.com", SessionID: "owner-session"},
		"admin":  {UserID: "admin", Email: "admin@example.com", SessionID: "admin-session"},
		"member": {UserID: "member", Email: "member@example.com", SessionID: "member-session"},
		"scoped": {UserID: "owner", Email: "owner@example.com", TokenID: "token", WorkspaceID: "workspace"},
	}
	service := organizationownership.NewService(db, nil, memberRoleReauth{})
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1"))
	NewOrganizationOwnershipHandler(service, auth).RegisterRoutes(api)
	return e, db
}

func organizationRoleOf(t *testing.T, db *bun.DB, userID string) string {
	t.Helper()
	var role string
	require.NoError(t, db.NewSelect().Model((*models.OrganizationMember)(nil)).Column("role").Where("organization_id = 'org' AND user_id = ?", userID).Scan(t.Context(), &role))
	return role
}

func TestOwnerPromotesAndDemotesOrganizationMembers(t *testing.T) {
	t.Parallel()
	e, db := newMemberRoleHandlerTest(t)

	promoted := jsonRequest(t, e, http.MethodPatch, "/api/v1/organizations/org/members/member", map[string]any{"role": "admin", "reauth_grant": "recent"}, "owner")
	require.Equal(t, http.StatusOK, promoted.Code, promoted.Body.String())
	require.Contains(t, promoted.Body.String(), `"user_id":"member","role":"admin","changed":true`)
	require.Equal(t, models.OrganizationRoleAdmin, organizationRoleOf(t, db, "member"))

	demoted := jsonRequest(t, e, http.MethodPatch, "/api/v1/organizations/org/members/admin", map[string]any{"role": "member", "reauth_grant": "recent"}, "owner")
	require.Equal(t, http.StatusOK, demoted.Code, demoted.Body.String())
	require.Equal(t, models.OrganizationRoleMember, organizationRoleOf(t, db, "admin"))

	unchanged := jsonRequest(t, e, http.MethodPatch, "/api/v1/organizations/org/members/admin", map[string]any{"role": "member", "reauth_grant": "recent"}, "owner")
	require.Equal(t, http.StatusOK, unchanged.Code, unchanged.Body.String())
	require.Contains(t, unchanged.Body.String(), `"changed":false`)

	var events []models.IdentityAuditEvent
	require.NoError(t, db.NewSelect().Model(&events).Where("action = ?", "organization.member_role_changed").Order("created_at ASC").Scan(t.Context()))
	require.Len(t, events, 2, "the unchanged request records nothing")
	require.Equal(t, "org", events[0].OrganizationID)
	require.Equal(t, "owner", events[0].ActorUserID)
	require.ElementsMatch(t, []string{"member:member:admin", "admin:admin:member"}, []string{
		events[0].SubjectUserID + ":" + events[0].Detail, events[1].SubjectUserID + ":" + events[1].Detail,
	})
}

func TestOrganizationMemberRoleChangeRefusals(t *testing.T) {
	t.Parallel()
	e, db := newMemberRoleHandlerTest(t)
	promote := map[string]any{"role": "admin", "reauth_grant": "recent"}
	cases := []struct {
		name, path, token string
		body              map[string]any
		status            int
	}{
		{"admin caller", "/api/v1/organizations/org/members/member", "admin", promote, http.StatusForbidden},
		{"member caller", "/api/v1/organizations/org/members/member", "member", promote, http.StatusForbidden},
		{"scoped token", "/api/v1/organizations/org/members/member", "scoped", promote, http.StatusForbidden},
		{"owner target", "/api/v1/organizations/org/members/owner", "owner", map[string]any{"role": "member", "reauth_grant": "recent"}, http.StatusBadRequest},
		{"owner role", "/api/v1/organizations/org/members/member", "owner", map[string]any{"role": "owner", "reauth_grant": "recent"}, http.StatusUnprocessableEntity},
		{"non-member", "/api/v1/organizations/org/members/outsider", "owner", promote, http.StatusNotFound},
		{"stale reauth", "/api/v1/organizations/org/members/member", "owner", map[string]any{"role": "admin", "reauth_grant": "old"}, http.StatusUnauthorized},
	}
	for _, tc := range cases {
		response := jsonRequest(t, e, http.MethodPatch, tc.path, tc.body, tc.token)
		require.Equal(t, tc.status, response.Code, "%s: %s", tc.name, response.Body.String())
	}
	require.Equal(t, models.OrganizationRoleOwner, organizationRoleOf(t, db, "owner"))
	require.Equal(t, models.OrganizationRoleMember, organizationRoleOf(t, db, "member"))
	count, err := db.NewSelect().Model((*models.IdentityAuditEvent)(nil)).Count(t.Context())
	require.NoError(t, err)
	require.Zero(t, count)
}
