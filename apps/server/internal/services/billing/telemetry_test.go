package billing

import (
	"testing"
	"time"

	"github.com/PaddleHQ/paddle-go-sdk/v5"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/telemetry"
	"github.com/stretchr/testify/require"
)

func TestSubscriptionStepsAreReportedOnce(t *testing.T) {
	t.Parallel()
	db := newBillingTestDB(t)
	now := time.Date(2026, 12, 23, 12, 0, 0, 0, time.UTC)
	_, err := db.NewInsert().Model(&models.BillingCheckoutAttempt{
		CheckoutAttemptID: "chkat_recovery", OrganizationID: "org-1", WorkspaceID: "ws-1", UserID: "user-1",
		Provider: ProviderPaddle, ProviderPriceID: "pri_founder_month", PlanID: "founder", BillingPeriod: "monthly",
		Status: "created", CreatedAt: now, UpdatedAt: now,
	}).Exec(t.Context())
	require.NoError(t, err)
	recorder := &telemetry.MemoryRecorder{}
	service := NewService(db, "", PaddleConfig{Plans: testCatalog()})
	service.SetTelemetry(recorder)
	service.api = &fakePaddleAPI{customer: &paddle.Customer{ID: "ctm_1", Email: "owner@example.com"}}

	plan := func(extra map[string]any) map[string]any {
		properties := map[string]any{"plan_id": "founder", "billing_period": "monthly"}
		for key, value := range extra {
			properties[key] = value
		}
		return properties
	}
	for index, step := range []struct {
		status    paddle.SubscriptionStatus
		priceID   string
		canceling bool
		event     string
		want      map[string]any
	}{
		{paddle.SubscriptionStatusTrialing, "pri_founder_month", false, "trial started", plan(nil)},
		{paddle.SubscriptionStatusActive, "pri_founder_month", false, "subscription started", plan(map[string]any{"after_trial": true})},
		{paddle.SubscriptionStatusActive, "pri_agency_year", false, "subscription plan changed", map[string]any{
			"plan_id": "agency", "billing_period": "annual", "previous_plan_id": "founder", "previous_billing_period": "monthly",
		}},
		{paddle.SubscriptionStatusPastDue, "pri_founder_month", false, "", nil},
		{paddle.SubscriptionStatusActive, "pri_founder_month", true, "subscription cancellation requested", plan(map[string]any{"during_trial": false})},
		{paddle.SubscriptionStatusCanceled, "pri_founder_month", false, "subscription canceled", plan(map[string]any{"during_trial": false})},
	} {
		recorder.Events = nil
		snapshot := recoverySubscription(now.Add(time.Duration(index) * time.Hour))
		snapshot.Status = step.status
		snapshot.Items[0].Price.ID = step.priceID
		if step.canceling {
			snapshot.ScheduledChange = &paddle.SubscriptionScheduledChange{Action: paddle.ScheduledChangeActionCancel}
		}
		// Paddle announces one change through several events.
		require.NoError(t, service.reconcileSubscription(t.Context(), snapshot, nil))
		require.NoError(t, service.reconcileSubscription(t.Context(), snapshot, nil))
		if step.event == "" {
			require.Equal(t, []string{"subscription past due", "subscription plan changed"}, []string{recorder.Events[0].Name, recorder.Events[1].Name})
			require.Len(t, recorder.Events, 2)
			continue
		}
		require.Len(t, recorder.Events, 1, step.event)
		got := recorder.Events[0]
		require.Equal(t, step.event, got.Name)
		require.Equal(t, step.want, got.Properties)
		require.Equal(t, "user-1", got.DistinctID)
		require.Equal(t, "ws-1", got.WorkspaceID)
	}
}
