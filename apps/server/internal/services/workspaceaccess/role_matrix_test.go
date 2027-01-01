package workspaceaccess

import (
	"context"
	"slices"
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

// TestRoleLevelMatrix pins the whole role-to-capability matrix in one place. The
// approver role is the reason this test exists: it must be able to connect
// accounts and decide approvals, and it must not be able to author content or
// administer the workspace. A future edit that widens or narrows any cell has
// to change this table on purpose.
func TestRoleLevelMatrix(t *testing.T) {
	cases := []struct {
		role    string
		level   Level
		allowed bool
	}{
		// Admin keeps everything.
		{models.WorkspaceRoleAdmin, LevelRead, true},
		{models.WorkspaceRoleAdmin, LevelConnect, true},
		{models.WorkspaceRoleAdmin, LevelApprove, true},
		{models.WorkspaceRoleAdmin, LevelEdit, true},
		{models.WorkspaceRoleAdmin, LevelAdminister, true},
		{models.WorkspaceRoleAdmin, "unknown", false},

		// Editor authors content but does not administer the workspace.
		{models.WorkspaceRoleEditor, LevelRead, true},
		{models.WorkspaceRoleEditor, LevelConnect, true},
		{models.WorkspaceRoleEditor, LevelApprove, false},
		{models.WorkspaceRoleEditor, LevelEdit, true},
		{models.WorkspaceRoleEditor, LevelAdminister, false},

		// Approver connects accounts and decides approvals, and nothing else.
		{models.WorkspaceRoleApprover, LevelRead, true},
		{models.WorkspaceRoleApprover, LevelConnect, true},
		{models.WorkspaceRoleApprover, LevelApprove, true},
		{models.WorkspaceRoleApprover, LevelEdit, false},
		{models.WorkspaceRoleApprover, LevelAdminister, false},

		// Viewer only reads.
		{models.WorkspaceRoleViewer, LevelRead, true},
		{models.WorkspaceRoleViewer, LevelConnect, false},
		{models.WorkspaceRoleViewer, LevelApprove, false},
		{models.WorkspaceRoleViewer, LevelEdit, false},
		{models.WorkspaceRoleViewer, LevelAdminister, false},

		// An unknown role is denied everywhere, including read.
		{"owner", LevelRead, false},
		{"owner", LevelConnect, false},
		{"owner", LevelApprove, false},
		{"", LevelRead, false},
	}

	for _, tc := range cases {
		t.Run(tc.role+"_"+string(tc.level), func(t *testing.T) {
			require.Equal(t, tc.allowed, RoleMeetsLevel(tc.role, tc.level))
		})
	}
}

// TestRolesMeetingLevelIsTheInverseOfTheMatrix keeps the derived audience
// honest: whoever is told they may decide an approval must be exactly who may
// decide it. The two must never drift, because a caller that addresses the
// approvers is relying on this answer to reach a real person.
func TestRolesMeetingLevelIsTheInverseOfTheMatrix(t *testing.T) {
	for _, role := range knownRoles {
		for _, level := range []Level{LevelRead, LevelConnect, LevelApprove, LevelEdit, LevelAdminister} {
			meets := RoleMeetsLevel(role, level)
			listed := slices.Contains(RolesMeetingLevel(level), role)
			require.Equal(t, meets, listed, "role %s at level %s", role, level)
		}
	}

	// Approving is the case that motivated this: an approver decides approvals
	// without administering the workspace, so an audience of administrators
	// alone would omit the person the wait is for.
	require.Equal(t,
		[]string{models.WorkspaceRoleAdmin, models.WorkspaceRoleApprover},
		RolesMeetingLevel(LevelApprove))
	require.Equal(t,
		[]string{models.WorkspaceRoleAdmin, models.WorkspaceRoleEditor, models.WorkspaceRoleApprover, models.WorkspaceRoleViewer},
		RolesMeetingLevel(LevelRead))
	require.Equal(t,
		[]string{models.WorkspaceRoleAdmin},
		RolesMeetingLevel(LevelAdminister))

	// Every known role is accounted for, so a role added to the model without
	// being added to knownRoles cannot be silently invisible here.
	require.Len(t, knownRoles, 4)
}

func TestUnknownLevelIsDenied(t *testing.T) {
	for _, level := range []Level{"", "publish"} {
		for _, role := range knownRoles {
			require.False(t, RoleMeetsLevel(role, level))
		}
		require.Empty(t, RolesMeetingLevel(level))
	}
}

// TestAuthorizeHonorsApproverRole drives the same matrix through the real
// authorization path against stored membership, so the capability is proven
// where it is actually enforced and not only in the helper.
func TestAuthorizeHonorsApproverRole(t *testing.T) {
	db := testdb.NewNoFK(t)
	ctx := context.Background()
	_, err := db.NewInsert().Model(&models.WorkspaceMember{
		WorkspaceID: "workspace-1",
		UserID:      "approver-1",
		Role:        models.WorkspaceRoleApprover,
		Status:      models.WorkspaceMemberStatusActive,
	}).Exec(ctx)
	require.NoError(t, err)

	authorizer := NewAuthorizer(db)
	actor := ActorFacts{UserID: "approver-1"}

	for _, level := range []Level{LevelRead, LevelConnect, LevelApprove} {
		decision, err := authorizer.Authorize(ctx, "workspace-1", actor, level)
		require.NoError(t, err)
		require.True(t, decision.Allowed, "approver should be allowed at %s", level)
		require.Equal(t, models.WorkspaceRoleApprover, decision.Role)
	}

	for _, level := range []Level{LevelEdit, LevelAdminister} {
		decision, err := authorizer.Authorize(ctx, "workspace-1", actor, level)
		require.NoError(t, err)
		require.False(t, decision.Allowed, "approver must not be allowed at %s", level)
	}
}

func TestUnknownLevelCannotBecomeInstallationAdminAccess(t *testing.T) {
	t.Parallel()
	ctx, db := t.Context(), testdb.New(t)
	for _, row := range []any{
		&models.User{ID: "owner", Email: "owner@example.test"},
		&models.Workspace{ID: "ws", Name: "Studio"},
		&models.WorkspaceMember{WorkspaceID: "ws", UserID: "owner", Role: models.WorkspaceRoleAdmin, Status: models.WorkspaceMemberStatusActive},
		&models.ExternalApplication{ID: "app", ClientID: "app-client", Name: "Studio", ClientType: "public", AllowedScopes: "mcp:full"},
		&models.ExternalAppInstallation{ID: "install", ApplicationID: "app", SponsorUserID: "owner", Scopes: "mcp:full", TokenFamilyID: "family"},
		&models.ExternalAppWorkspaceGrant{InstallationID: "install", WorkspaceID: "ws"},
	} {
		_, err := db.NewInsert().Model(row).Exec(ctx)
		require.NoError(t, err)
	}
	auth := NewAuthorizer(db)
	actor := ActorFacts{UserID: "owner", ExternalInstallationID: "install"}
	allowed, err := auth.Authorize(ctx, "ws", actor, LevelEdit)
	require.NoError(t, err)
	require.True(t, allowed.Allowed)
	denied, err := auth.Authorize(ctx, "ws", actor, "publish")
	require.NoError(t, err)
	require.False(t, denied.Allowed)
	many, err := auth.AuthorizeMany(ctx, []string{"ws", "other"}, actor, "publish")
	require.NoError(t, err)
	require.False(t, many["ws"].Allowed)
	stored, err := auth.AuthorizeStored(ctx, StoredAuthority{UserID: "owner", WorkspaceID: "ws"}, "publish")
	require.NoError(t, err)
	require.False(t, stored.Allowed)
}
