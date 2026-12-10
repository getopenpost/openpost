package workspaceaccess

import (
	"context"
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

// allLevels is every level the package defines. TestReviewOnlyAuthorizeMatrix
// asserts a cell for each, so a level added here without a row fails the test.
var allLevels = []Level{LevelRead, LevelReview, LevelConnect, LevelApprove, LevelEdit, LevelAdminister}

// accessBeforeReviewOnly is the role table as it stood before review-only
// approver access existed, written out from the code at that time. It must stay
// true for every workspace that leaves the setting off.
var accessBeforeReviewOnly = map[string]map[Level]bool{
	models.WorkspaceRoleAdmin:    {LevelRead: true, LevelConnect: true, LevelApprove: true, LevelEdit: true, LevelAdminister: true},
	models.WorkspaceRoleEditor:   {LevelRead: true, LevelConnect: true, LevelApprove: false, LevelEdit: true, LevelAdminister: false},
	models.WorkspaceRoleApprover: {LevelRead: true, LevelConnect: true, LevelApprove: true, LevelEdit: false, LevelAdminister: false},
	models.WorkspaceRoleViewer:   {LevelRead: true, LevelConnect: false, LevelApprove: false, LevelEdit: false, LevelAdminister: false},
}

func TestReviewOnlyAuthorizeMatrix(t *testing.T) {
	db := testdb.NewNoFK(t)
	ctx := context.Background()
	_, err := db.NewInsert().Model(&[]models.Workspace{
		{ID: "ws-off", Name: "Off"},
		{ID: "ws-on", Name: "On", ApproverReviewOnly: true},
	}).Exec(ctx)
	require.NoError(t, err)
	members := make([]models.WorkspaceMember, 0, len(knownRoles)*2)
	for _, workspaceID := range []string{"ws-off", "ws-on"} {
		for _, role := range knownRoles {
			members = append(members, models.WorkspaceMember{WorkspaceID: workspaceID, UserID: role + "-user", Role: role, Status: models.WorkspaceMemberStatusActive})
		}
	}
	_, err = db.NewInsert().Model(&members).Exec(ctx)
	require.NoError(t, err)

	expected := func(workspaceID, role string, level Level) bool {
		if level == LevelReview {
			// The scoped read is held by exactly the roles that read today.
			return accessBeforeReviewOnly[role][LevelRead]
		}
		if workspaceID == "ws-on" && role == models.WorkspaceRoleApprover {
			// A review-only approver keeps deciding reviews and nothing else.
			return level == LevelApprove
		}
		return accessBeforeReviewOnly[role][level]
	}

	authorizer := NewAuthorizer(db)
	for _, workspaceID := range []string{"ws-off", "ws-on"} {
		for _, role := range knownRoles {
			for _, level := range allLevels {
				t.Run(workspaceID+"_"+role+"_"+string(level), func(t *testing.T) {
					want := expected(workspaceID, role, level)
					wantReviewOnly := workspaceID == "ws-on" && role == models.WorkspaceRoleApprover

					decision, err := authorizer.Authorize(ctx, workspaceID, ActorFacts{UserID: role + "-user"}, level)
					require.NoError(t, err)
					require.Equal(t, want, decision.Allowed, decision.Reason)
					require.Equal(t, wantReviewOnly, decision.ReviewOnly)

					// A personal API token is the same member, so it gets the same answer.
					decision, err = authorizer.Authorize(ctx, workspaceID, ActorFacts{UserID: role + "-user", TokenID: "token-1", CredentialWorkspaceID: workspaceID}, level)
					require.NoError(t, err)
					require.Equal(t, want, decision.Allowed, decision.Reason)

					// Stored authority replays the same member's access later.
					decision, err = authorizer.AuthorizeStored(ctx, StoredAuthority{UserID: role + "-user", WorkspaceID: workspaceID}, level)
					require.NoError(t, err)
					require.Equal(t, want, decision.Allowed, decision.Reason)
					require.Equal(t, wantReviewOnly, decision.ReviewOnly)
				})
			}
		}
	}

	// With the setting off, the pure role table is exactly what it was.
	for role, levels := range accessBeforeReviewOnly {
		for level, allowed := range levels {
			require.Equal(t, allowed, RoleMeetsLevel(role, level), "role %s at level %s", role, level)
		}
	}
}

// An external application acts as its sponsor at administer level. An approver can
// never administer, so an installation an approver sponsors reaches nothing, with
// the setting on or off, and cannot be used to step around review-only access.
func TestReviewOnlyApproverCannotActThroughAnExternalApplication(t *testing.T) {
	db := testdb.NewNoFK(t)
	ctx := context.Background()
	_, err := db.NewInsert().Model(&models.Workspace{ID: "ws-on", Name: "On", ApproverReviewOnly: true}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "ws-on", UserID: "approver-1", Role: models.WorkspaceRoleApprover, Status: models.WorkspaceMemberStatusActive}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.ExternalAppInstallation{ID: "install-1", ApplicationID: "app-1", SponsorUserID: "approver-1", Scopes: "publications:read", TokenFamilyID: "family-1"}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.ExternalAppWorkspaceGrant{InstallationID: "install-1", WorkspaceID: "ws-on"}).Exec(ctx)
	require.NoError(t, err)

	for _, level := range allLevels {
		decision, err := NewAuthorizer(db).Authorize(ctx, "ws-on", ActorFacts{UserID: "approver-1", ExternalInstallationID: "install-1"}, level)
		require.NoError(t, err)
		require.False(t, decision.Allowed, "level %s", level)
	}
}
