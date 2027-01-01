package workspaceaccess

import (
	"context"
	"fmt"
	"sync/atomic"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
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

	t.Run("accepted work still requires a plan", func(t *testing.T) {
		for _, level := range []Level{LevelEdit, LevelAdminister} {
			d, err := NewAuthorizer(db).AuthorizeStored(ctx, StoredAuthority{UserID: "owner", WorkspaceID: "unpaid", OrganizationID: "org-unpaid"}, level)
			require.NoError(t, err)
			require.False(t, d.Allowed)
			require.True(t, d.PlanMissing)
		}
	})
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

type countQueriesHook struct {
	count atomic.Int64
}

func (h *countQueriesHook) BeforeQuery(ctx context.Context, _ *bun.QueryEvent) context.Context {
	return ctx
}

func (h *countQueriesHook) AfterQuery(_ context.Context, _ *bun.QueryEvent) {
	h.count.Add(1)
}

// Not parallel: toggles RequirePlans for Hosted plan batch verification.
func TestAuthorizeManyMatchesAuthorizeAndRunsInConstantQueries(t *testing.T) {
	RequirePlans(true)
	t.Cleanup(func() { RequirePlans(false) })
	ctx := t.Context()
	db := testdb.New(t)
	now := time.Now().UTC()

	_, err := db.NewInsert().Model(&models.User{ID: "u-1", Email: "u1@example.com", PasswordHash: "hash", CreatedAt: now}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.User{ID: "u-other", Email: "other@example.com", PasswordHash: "hash", CreatedAt: now}).Exec(ctx)
	require.NoError(t, err)

	workspaceIDs := make([]string, 0, 16)
	roles := []string{models.WorkspaceRoleAdmin, models.WorkspaceRoleEditor, models.WorkspaceRoleViewer, models.WorkspaceRoleApprover}
	for i := range 15 {
		wsID := fmt.Sprintf("ws-%02d", i)
		orgID := fmt.Sprintf("org-%02d", i)
		creator := "u-other"
		if i%3 == 0 {
			creator = "u-1"
		}
		_, err = db.NewInsert().Model(&models.Organization{ID: orgID, Name: orgID, CreatedByID: creator, CreatedAt: now, UpdatedAt: now}).Exec(ctx)
		require.NoError(t, err)
		_, err = db.NewInsert().Model(&models.Workspace{
			ID: wsID, OrganizationID: orgID, Name: wsID, ApproverReviewOnly: i%2 == 0, CreatedAt: now,
		}).Exec(ctx)
		require.NoError(t, err)
		if i < 13 {
			_, err = db.NewInsert().Model(&models.WorkspaceMember{
				WorkspaceID: wsID, UserID: "u-1", Role: roles[i%len(roles)], Status: models.WorkspaceMemberStatusActive, CreatedAt: now,
			}).Exec(ctx)
			require.NoError(t, err)
		}
		if i%4 == 0 {
			_, err = db.NewInsert().Model(&models.BillingSubscription{
				OrganizationID: orgID, Provider: models.BillingProviderPaddle,
				ProviderSubscriptionID: "sub_" + orgID, Status: "active", PlanID: "founder",
				ProviderUpdatedAt: now, CreatedAt: now, UpdatedAt: now,
			}).Exec(ctx)
			require.NoError(t, err)
		}
		workspaceIDs = append(workspaceIDs, wsID)
	}
	// Include a duplicate and a missing workspace ID.
	workspaceIDs = append(workspaceIDs, "ws-00", "ws-missing")

	authz := NewAuthorizer(db)
	hook := &countQueriesHook{}
	db.AddQueryHook(hook)

	for _, actor := range []ActorFacts{
		{UserID: "u-1"},
		{UserID: "u-1", CredentialWorkspaceID: "ws-00"},
	} {
		for _, level := range []Level{LevelRead, LevelReview, LevelEdit, LevelConnect, LevelAdminister, LevelApprove} {
			hook.count.Store(0)
			batch, err := authz.AuthorizeMany(ctx, workspaceIDs, actor, level)
			require.NoError(t, err)
			require.LessOrEqual(t, hook.count.Load(), int64(2), "AuthorizeMany must run in O(1) queries (level=%s)", level)

			for _, wsID := range workspaceIDs {
				single, err := authz.Authorize(ctx, wsID, actor, level)
				require.NoError(t, err)
				require.Equal(t, single, batch[wsID], "parity mismatch for ws=%s level=%s cred=%q", wsID, level, actor.CredentialWorkspaceID)
			}
		}
	}
}
