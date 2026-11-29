package workspaceteam

import (
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

func TestTeamSearchMatchesMemberAndInvitationSubstringsInOneWorkspace(t *testing.T) {
	service, db := newTeamTestService(t, 10)
	now := service.now()
	_, err := db.NewInsert().Model(&models.User{ID: "editor-1", Email: "jose.munoz@example.com", DisplayName: "José Muñoz"}).Exec(t.Context())
	require.NoError(t, err)
	seedTeamMember(t, db, "editor-1", models.WorkspaceRoleEditor, now)
	seedTeamUser(t, db, "outsider", "munoz.outside@example.com")
	_, err = db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "workspace-2", UserID: "outsider", Role: models.WorkspaceRoleEditor, Status: models.WorkspaceMemberStatusActive, CreatedAt: now, UpdatedAt: now}).Exec(t.Context())
	require.NoError(t, err)
	for _, invitation := range []models.WorkspaceInvitation{
		{ID: "invite-1", WorkspaceID: "workspace-1", Email: "zoe_b@example.com", TokenHash: "hash-1"},
		{ID: "invite-2", WorkspaceID: "workspace-2", Email: "zoe_b.other@example.com", TokenHash: "hash-2"},
	} {
		invitation.InvitedByUserID, invitation.ExpiresAt = "admin-1", now.Add(24*time.Hour)
		_, err := db.NewInsert().Model(&invitation).Exec(t.Context())
		require.NoError(t, err)
	}
	search := func(query string) (members, invitations []string) {
		t.Helper()
		team, err := service.List(t.Context(), "workspace-1", "admin-1", Filters{Query: query})
		require.NoError(t, err)
		for _, member := range team.Members {
			members = append(members, member.UserID)
		}
		for _, invitation := range team.Invitations {
			invitations = append(invitations, invitation.ID)
		}
		return members, invitations
	}

	members, invitations := search("MUNOZ")
	require.Equal(t, []string{"editor-1"}, members, "names and emails match without accents, case or other workspaces")
	require.Empty(t, invitations)
	members, invitations = search("é muñ")
	require.Equal(t, []string{"editor-1"}, members)
	require.Empty(t, invitations)
	members, invitations = search("E_B@")
	require.Empty(t, members)
	require.Equal(t, []string{"invite-1"}, invitations, "invitation emails match substrings with literal wildcards")
}
