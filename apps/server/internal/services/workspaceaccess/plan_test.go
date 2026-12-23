package workspaceaccess

import (
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

// Not parallel: the plan rule is on for the whole process while this runs.
func TestHostedWorkspaceNeedsAPlanToCreateAndConnect(t *testing.T) {
	RequirePlans(true)
	t.Cleanup(func() { RequirePlans(false) })
	ctx := t.Context()
	db := testdb.New(t)
	now := time.Now().UTC()
	insert := func(rows ...any) {
		t.Helper()
		for _, row := range rows {
			_, err := db.NewInsert().Model(row).Exec(ctx)
			require.NoError(t, err)
		}
	}
	insert(
		&models.User{ID: "owner", Email: "owner@example.com", PasswordHash: "hash", CreatedAt: now},
		&models.User{ID: "stranger", Email: "stranger@example.com", PasswordHash: "hash", CreatedAt: now},
	)
	for _, id := range []string{"unpaid", "second"} {
		insert(
			&models.Organization{ID: "org-" + id, Name: id, CreatedByID: "owner", CreatedAt: now, UpdatedAt: now},
			&models.OrganizationMember{OrganizationID: "org-" + id, UserID: "owner", Role: models.OrganizationRoleOwner, CreatedAt: now},
			&models.Workspace{ID: id, OrganizationID: "org-" + id, Name: id, CreatedAt: now},
			&models.WorkspaceMember{WorkspaceID: id, UserID: "owner", Role: models.WorkspaceRoleAdmin, Status: models.WorkspaceMemberStatusActive, CreatedAt: now},
		)
	}
	insert(
		&models.Organization{ID: "org-stranger", Name: "Stranger", CreatedByID: "stranger", CreatedAt: now, UpdatedAt: now},
		&models.OrganizationMember{OrganizationID: "org-stranger", UserID: "stranger", Role: models.OrganizationRoleOwner, CreatedAt: now},
		&models.OrganizationMember{OrganizationID: "org-stranger", UserID: "owner", Role: models.OrganizationRoleMember, CreatedAt: now},
	)
	subscribe := func(organizationID, status string) {
		t.Helper()
		_, err := db.NewDelete().Model((*models.BillingSubscription)(nil)).Where("organization_id = ?", organizationID).Exec(ctx)
		require.NoError(t, err)
		insert(&models.BillingSubscription{OrganizationID: organizationID, Provider: models.BillingProviderPaddle, ProviderSubscriptionID: "sub_" + organizationID, Status: status, PlanID: "founder", ProviderUpdatedAt: now, CreatedAt: now, UpdatedAt: now})
	}
	decide := func(level Level) Decision {
		t.Helper()
		decision, err := NewAuthorizer(db).Authorize(ctx, "unpaid", ActorFacts{UserID: "owner"}, level)
		require.NoError(t, err)
		return decision
	}
	requireMissing := func(reason string) {
		t.Helper()
		for _, level := range []Level{LevelEdit, LevelConnect} {
			decision := decide(level)
			require.False(t, decision.Allowed, "%s: %s", level, reason)
			require.True(t, decision.PlanMissing, "%s: %s", level, reason)
		}
		require.True(t, decide(LevelRead).Allowed, "someone without a plan still reads what is theirs")
		require.True(t, decide(LevelAdminister).Allowed, "someone without a plan can still delete the workspace")
	}

	requireMissing("never paid")
	subscribe("org-stranger", "active")
	requireMissing("another person's plan does not cover it")
	subscribe("org-unpaid", "canceled")
	requireMissing("the plan ended")

	for _, status := range []string{"trialing", "active", "past_due"} {
		subscribe("org-unpaid", status)
		require.True(t, decide(LevelEdit).Allowed, status)
		require.True(t, decide(LevelConnect).Allowed, status)
	}

	subscribe("org-unpaid", "canceled")
	subscribe("org-second", "active")
	require.True(t, decide(LevelEdit).Allowed, "the owner's other paid organization covers it")
}
