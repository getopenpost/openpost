package billing

import (
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

func TestCheckoutKeepsOneAttemptPerChoiceAndStopsOnceThePlanIsPaid(t *testing.T) {
	t.Parallel()
	db := newBillingTestDB(t)
	service := NewService(db, "", PaddleConfig{ClientToken: "test_token", Environment: "sandbox", Plans: testCatalog()})
	checkout := func(period, returnPath string) (CheckoutResult, error) {
		return service.CreateCheckout(t.Context(), CreateCheckoutInput{
			OrganizationID: "org-1", WorkspaceID: "ws-1", UserID: "owner", CustomerEmail: "owner@example.com",
			PlanID: "founder", BillingPeriod: period, ReturnPath: returnPath,
		})
	}

	monthly, err := checkout("monthly", "/calendar")
	require.NoError(t, err)
	require.True(t, monthly.Created)
	yearly, err := checkout("annual", "/calendar")
	require.NoError(t, err)
	require.True(t, yearly.Created)
	require.Equal(t, "pri_founder_year", yearly.ProviderPriceID)

	again, err := checkout("monthly", "")
	require.NoError(t, err)
	require.False(t, again.Created, "going back to monthly picks up its attempt")
	require.Equal(t, monthly.ID, again.ID)
	require.Equal(t, "pri_founder_month", again.ProviderPriceID)
	var kept models.BillingCheckoutAttempt
	require.NoError(t, db.NewSelect().Model(&kept).Where("checkout_attempt_id = ?", monthly.ID).Scan(t.Context()))
	planID, period, err := service.LastCheckoutChoice(t.Context(), "owner", "org-1")
	require.NoError(t, err)
	require.Equal(t, []string{"founder", "monthly"}, []string{planID, period}, "the last choice wins, not the last attempt created")
	require.Empty(t, kept.ReturnPath, "an earlier destination does not outlive the visit that asked for it")

	now := time.Now().UTC()
	_, err = db.NewInsert().Model(&models.BillingSubscription{OrganizationID: "org-1", Provider: ProviderPaddle, ProviderSubscriptionID: "sub_1", Status: "trialing", PlanID: "founder", ProviderUpdatedAt: now, CreatedAt: now, UpdatedAt: now}).Exec(t.Context())
	require.NoError(t, err)
	_, err = checkout("monthly", "")
	require.ErrorIs(t, err, ErrPlanActive, "a second payment form would start a second subscription")
}
