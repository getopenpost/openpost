package accountprovisioning_test

import (
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/accountprovisioning"
	"github.com/openpost/backend/internal/services/auth"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

var now = time.Date(2026, time.December, 1, 9, 0, 0, 0, time.UTC)

func TestProvisionWithPlanCreatesReadyAccount(t *testing.T) {
	ctx := t.Context()
	db := testdb.New(t)
	hasher := auth.NewService("secret")

	result, err := accountprovisioning.Provision(ctx, db, hasher, accountprovisioning.Input{
		Email: " Agency@Example.test ", Password: "a-long-enough-password", DisplayName: "Agency Co", PlanID: "agency", Timezone: "Europe/Lisbon",
	}, now)
	require.NoError(t, err)
	require.Equal(t, "agency@example.test", result.Email)
	require.Equal(t, "agency", result.PlanID)

	var user models.User
	require.NoError(t, db.NewSelect().Model(&user).Where("id = ?", result.UserID).Scan(ctx))
	require.False(t, user.EmailVerifiedAt.IsZero())
	require.True(t, user.LegalAcceptedAt.IsZero())
	require.True(t, hasher.CheckPassword("a-long-enough-password", user.PasswordHash))

	var workspace models.Workspace
	require.NoError(t, db.NewSelect().Model(&workspace).Where("id = ?", result.WorkspaceID).Scan(ctx))
	require.Equal(t, "Agency Co", workspace.Name)
	require.Equal(t, "Europe/Lisbon", workspace.Timezone)
	require.Equal(t, result.OrganizationID, workspace.OrganizationID)

	orgMember := new(models.OrganizationMember)
	require.NoError(t, db.NewSelect().Model(orgMember).Where("organization_id = ? AND user_id = ?", result.OrganizationID, result.UserID).Scan(ctx))
	require.Equal(t, models.OrganizationRoleOwner, orgMember.Role)
	member := new(models.WorkspaceMember)
	require.NoError(t, db.NewSelect().Model(member).Where("workspace_id = ? AND user_id = ?", result.WorkspaceID, result.UserID).Scan(ctx))
	require.Equal(t, models.WorkspaceRoleAdmin, member.Role)

	var sub models.BillingSubscription
	require.NoError(t, db.NewSelect().Model(&sub).Where("organization_id = ?", result.OrganizationID).Scan(ctx))
	require.Equal(t, models.BillingProviderAdmin, sub.Provider)
	require.Equal(t, "agency", sub.PlanID)
	require.Equal(t, "admin_override_"+result.OrganizationID, sub.ProviderSubscriptionID)

	decision, err := entitlements.NewSubscriptionService(db, nil).Check(ctx, entitlements.Request{
		OrganizationID: result.OrganizationID, UserID: result.UserID, Limit: entitlements.LimitWorkspaces, Amount: 1,
	})
	require.NoError(t, err)
	require.True(t, decision.Allowed)
	require.Equal(t, int64(10), decision.Limit)
}

func TestProvisionWithoutPlanCreatesOnlyVerifiedUser(t *testing.T) {
	ctx := t.Context()
	db := testdb.New(t)

	result, err := accountprovisioning.Provision(ctx, db, auth.NewService("secret"), accountprovisioning.Input{
		Email: "solo@example.test", Password: "a-long-enough-password",
	}, now)
	require.NoError(t, err)
	require.Empty(t, result.WorkspaceID)

	var user models.User
	require.NoError(t, db.NewSelect().Model(&user).Where("id = ?", result.UserID).Scan(ctx))
	require.False(t, user.EmailVerifiedAt.IsZero())
	for _, model := range []any{(*models.Organization)(nil), (*models.Workspace)(nil), (*models.BillingSubscription)(nil)} {
		count, err := db.NewSelect().Model(model).Count(ctx)
		require.NoError(t, err)
		require.Zero(t, count)
	}
}

func TestProvisionRejectsDuplicateEmailAndBadInput(t *testing.T) {
	ctx := t.Context()
	db := testdb.New(t)
	hasher := auth.NewService("secret")
	input := accountprovisioning.Input{Email: "dup@example.test", Password: "a-long-enough-password"}

	_, err := accountprovisioning.Provision(ctx, db, hasher, input, now)
	require.NoError(t, err)
	_, err = accountprovisioning.Provision(ctx, db, hasher, input, now)
	require.ErrorIs(t, err, accountprovisioning.ErrEmailExists)

	for _, bad := range []accountprovisioning.Input{
		{Email: "x@example.test", Password: "short"},
		{Email: "x@example.test", Password: "a-long-enough-password", PlanID: "enterprise"},
		{Email: "x@example.test", Password: "a-long-enough-password", Timezone: "Mars/Base"},
		{Email: " ", Password: "a-long-enough-password"},
	} {
		_, err = accountprovisioning.Provision(ctx, db, hasher, bad, now)
		require.True(t, accountprovisioning.IsInputError(err), "%+v: %v", bad, err)
	}
}
