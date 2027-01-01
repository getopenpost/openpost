package workspaceteam

import (
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func newTeamTestService(t *testing.T) (*Service, *bun.DB) {
	t.Helper()
	db := testdb.NewNoFK(t)
	service := NewService(db, entitlements.NewStaticService(entitlements.PlanSnapshot{
		PlanID: "test", Limits: map[entitlements.LimitKey]int64{entitlements.LimitTeamMembers: 10},
	}), nil)
	now := time.Date(2026, time.August, 9, 18, 0, 0, 0, time.UTC)
	service.now = func() time.Time { return now }
	seedTeamUser(t, db, "admin-1", "admin@example.com")
	_, err := db.NewInsert().Model(&models.Organization{ID: "org-1", Name: "Team", CreatedByID: "admin-1", CreatedAt: now, UpdatedAt: now}).Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.OrganizationMember{OrganizationID: "org-1", UserID: "admin-1", Role: models.OrganizationRoleOwner, CreatedAt: now}).Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Workspace{ID: "workspace-1", OrganizationID: "org-1", Name: "Team", CreatedAt: now}).Exec(t.Context())
	require.NoError(t, err)
	seedTeamMember(t, db, "admin-1", models.WorkspaceRoleAdmin, now)
	return service, db
}

func seedTeamUser(t *testing.T, db *bun.DB, id, email string) {
	t.Helper()
	_, err := db.NewInsert().Model(&models.User{ID: id, Email: email}).Exec(t.Context())
	require.NoError(t, err)
}

func seedTeamMember(t *testing.T, db *bun.DB, userID, role string, now time.Time) {
	t.Helper()
	_, err := db.NewInsert().Model(&models.WorkspaceMember{
		WorkspaceID: "workspace-1", UserID: userID, Role: role, Status: models.WorkspaceMemberStatusActive,
		CreatedAt: now, UpdatedAt: now,
	}).Exec(t.Context())
	require.NoError(t, err)
}

func TestLastAdminAndUnauthorizedMutationSafeguards(t *testing.T) {
	service, db := newTeamTestService(t)
	seedTeamUser(t, db, "viewer-1", "viewer@example.com")
	seedTeamMember(t, db, "viewer-1", models.WorkspaceRoleViewer, service.now())

	_, err := service.UpdateMember(t.Context(), UpdateMemberInput{
		WorkspaceID: "workspace-1", ActorUserID: "viewer-1", SubjectUserID: "admin-1",
		Role: models.WorkspaceRoleViewer,
	})
	require.Equal(t, ErrorForbidden, ErrorKindOf(err))

	for _, update := range []UpdateMemberInput{
		{WorkspaceID: "workspace-1", ActorUserID: "admin-1", SubjectUserID: "admin-1", Role: models.WorkspaceRoleEditor},
		{WorkspaceID: "workspace-1", ActorUserID: "admin-1", SubjectUserID: "admin-1", Status: models.WorkspaceMemberStatusInactive},
	} {
		_, err := service.UpdateMember(t.Context(), update)
		require.Equal(t, ErrorConflict, ErrorKindOf(err))
		require.Contains(t, err.Error(), "at least one active administrator")
	}
	err = service.RemoveMember(t.Context(), "workspace-1", "admin-1", "admin-1")
	require.Equal(t, ErrorConflict, ErrorKindOf(err))

	seedTeamUser(t, db, "admin-2", "admin2@example.com")
	seedTeamMember(t, db, "admin-2", models.WorkspaceRoleAdmin, service.now())
	require.NoError(t, service.RemoveMember(t.Context(), "workspace-1", "admin-1", "admin-1"), "self-removal is safe when another active admin remains")
	_, err = service.List(t.Context(), "workspace-1", "admin-1", Filters{})
	require.Equal(t, ErrorForbidden, ErrorKindOf(err))
}

func TestListShowsMemberIdentityAndSearchesDisplayNames(t *testing.T) {
	service, db := newTeamTestService(t)
	_, err := db.NewInsert().Model(&models.User{
		ID: "editor-1", Email: "ana@example.com", DisplayName: "Ana Lima", AvatarURL: "/avatars/ana.png",
	}).Exec(t.Context())
	require.NoError(t, err)
	seedTeamMember(t, db, "editor-1", models.WorkspaceRoleEditor, service.now())

	team, err := service.List(t.Context(), "workspace-1", "admin-1", Filters{Query: "lima"})
	require.NoError(t, err)
	require.Len(t, team.Members, 1)
	require.Equal(t, "Ana Lima", team.Members[0].DisplayName)
	require.Equal(t, "/avatars/ana.png", team.Members[0].AvatarURL)
}

func TestOnlyAVerifiedAddressIsNotifiedOfAnInvitation(t *testing.T) {
	service, db := newTeamTestService(t)
	service.notifications = notifications.NewService(db)
	seedTeamUser(t, db, "unverified", "unverified@example.com")
	_, err := db.NewInsert().Model(&models.User{ID: "verified", Email: "verified@example.com", EmailVerifiedAt: service.now()}).Exec(t.Context())
	require.NoError(t, err)

	for _, name := range []string{"unverified", "verified"} {
		require.NoError(t, service.notifyInvitation(t.Context(), models.WorkspaceInvitation{
			ID: "invitation-" + name, WorkspaceID: "workspace-1", Email: name + "@example.com", CreatedAt: service.now(),
		}, false))
	}
	var notified []string
	require.NoError(t, db.NewSelect().Model((*models.UserNotification)(nil)).Column("user_id").Scan(t.Context(), &notified))
	require.Equal(t, []string{"verified"}, notified)
}
