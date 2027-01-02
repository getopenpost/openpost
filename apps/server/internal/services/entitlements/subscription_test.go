package entitlements

import (
	"context"
	"testing"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func newSubscriptionEntitlementTestDB(t *testing.T) *bun.DB {
	t.Helper()

	db := testdb.New(t)
	for _, id := range []string{"user-1", "user-2"} {
		_, err := db.NewInsert().Model(&models.User{ID: id, Email: id + "@example.com"}).Exec(context.Background())
		require.NoError(t, err)
	}
	_, err := db.NewInsert().Model(&models.Organization{ID: "org-1", Name: "Subscribed", CreatedByID: "user-1"}).Exec(context.Background())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Workspace{ID: "ws-1", OrganizationID: "org-1", Name: "Launch"}).Exec(context.Background())
	require.NoError(t, err)
	return db
}

func seedBillingSubscription(t *testing.T, db *bun.DB, status, snapshot string) {
	t.Helper()

	_, err := db.NewInsert().Model(&models.BillingSubscription{
		OrganizationID:         "org-1",
		WorkspaceID:            "ws-1",
		Provider:               "paddle",
		ProviderCustomerID:     "customer-1",
		ProviderSubscriptionID: uuid.NewString(),
		Status:                 status,
		PlanID:                 "founder",
		EntitlementSnapshot:    snapshot,
	}).Exec(context.Background())
	require.NoError(t, err)
}

func TestSubscriptionServiceDoesNotApplyUsersPlanToAnotherOwnersWorkspace(t *testing.T) {
	t.Parallel()

	db := newSubscriptionEntitlementTestDB(t)
	_, err := db.NewInsert().Model(&models.Organization{ID: "org-other", Name: "Other", CreatedByID: "user-2"}).Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewUpdate().Model((*models.Workspace)(nil)).
		Set("organization_id = ?", "org-other").
		Where("id = ?", "ws-1").Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.OrganizationMember{
		OrganizationID: "org-1", UserID: "user-1", Role: models.OrganizationRoleOwner,
	}).Exec(t.Context())
	require.NoError(t, err)
	seedBillingSubscription(t, db, "active", `{"limits":{"social_accounts":10}}`)
	service := NewSubscriptionService(db, NewCloudBootstrapService())

	decision, err := service.Check(t.Context(), Request{
		UserID:      "user-1",
		WorkspaceID: "ws-1",
		Limit:       LimitSocialAccounts,
		Current:     0,
		Amount:      1,
	})

	require.NoError(t, err)
	require.False(t, decision.Allowed)
}

func TestSubscriptionServiceRejectsExceededActiveSubscriptionLimit(t *testing.T) {
	t.Parallel()

	db := newSubscriptionEntitlementTestDB(t)
	seedBillingSubscription(t, db, "active", `{"limits":{"social_accounts":3}}`)
	service := NewSubscriptionService(db, NewSelfHostedService())

	decision, err := service.Check(context.Background(), Request{
		WorkspaceID: "ws-1",
		Limit:       LimitSocialAccounts,
		Current:     3,
		Amount:      1,
	})

	require.NoError(t, err)
	require.False(t, decision.Allowed)
	require.Contains(t, decision.Reason, "social_accounts")
}

func TestHostedAIAllowanceFromSubscription(t *testing.T) {
	db := newSubscriptionEntitlementTestDB(t)
	seedBillingSubscription(t, db, "active", "{}")
	service := NewSubscriptionService(db, NewCloudBootstrapService())
	for _, tc := range []struct {
		plan, status, snapshot string
		want                   int64
	}{
		{"founder", "active", "{}", 10},
		{"team", "active", "{}", 20},
		{"agency", "active", "{}", 35},
		{"starter", "active", "{}", 10},
		{"pro", "active", "{}", 20},
		{"agency", "trialing", `{"limits":{"ai_usage_monthly_usd":35}}`, 3},
		{"founder", "active", `{"limits":{"ai_usage_monthly_usd":7}}`, 7},
		{"unknown", "active", "{}", 0},
	} {
		_, err := db.ExecContext(t.Context(), "UPDATE billing_subscriptions SET plan_id=?, status=?, entitlement_snapshot=?", tc.plan, tc.status, tc.snapshot)
		require.NoError(t, err)
		req := Request{WorkspaceID: "ws-1", Limit: "ai_usage_monthly_usd", Amount: 1}
		decision, err := service.Check(t.Context(), req)
		require.NoError(t, err)
		require.False(t, decision.Unlimited, tc.plan)
		require.Equal(t, tc.want, decision.Limit, tc.plan)
		require.Equal(t, tc.want > 0, decision.Allowed, tc.plan)
		self, err := NewSelfHostedService().Check(t.Context(), req)
		require.NoError(t, err)
		require.True(t, self.Unlimited)
	}
}
