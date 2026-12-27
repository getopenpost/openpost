package billing

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

var ErrProviderSubscription = errors.New("cannot replace a provider subscription")

// AdminOverrideSubscriptionID is the provider subscription id of the
// administrator-managed plan override for one organization.
func AdminOverrideSubscriptionID(organizationID string) string {
	return "admin_override_" + organizationID
}

// UpsertAdminSubscription assigns an administrator-managed plan to an
// organization, bypassing checkout. planID must name a known plan.
func UpsertAdminSubscription(ctx context.Context, db bun.IDB, organizationID, planID string, now time.Time) error {
	planConfig, ok := GetPlanConfig(planID)
	if !ok {
		return fmt.Errorf("unknown plan %q", planID)
	}
	now = now.UTC()
	snapshot, _ := json.Marshal(map[string]any{
		"provider": models.BillingProviderAdmin,
		"plan_id":  planID,
		"status":   "active",
		"limits":   planConfig.Limits,
	})
	subscription := &models.BillingSubscription{
		OrganizationID:         organizationID,
		Provider:               models.BillingProviderAdmin,
		ProviderCustomerID:     "admin_override",
		ProviderSubscriptionID: AdminOverrideSubscriptionID(organizationID),
		Status:                 "active",
		PlanID:                 planID,
		EntitlementSnapshot:    string(snapshot),
		CurrentPeriodEnd:       now.AddDate(10, 0, 0),
		ProviderUpdatedAt:      now,
		CreatedAt:              now,
		UpdatedAt:              now,
	}
	result, err := db.NewInsert().Model(subscription).
		On("CONFLICT (organization_id) DO UPDATE").
		Set("provider = EXCLUDED.provider").
		Set("provider_customer_id = EXCLUDED.provider_customer_id").
		Set("provider_subscription_id = EXCLUDED.provider_subscription_id").
		Set("status = EXCLUDED.status").
		Set("plan_id = EXCLUDED.plan_id").
		Set("entitlement_snapshot = EXCLUDED.entitlement_snapshot").
		Set("current_period_end = EXCLUDED.current_period_end").
		Set("provider_updated_at = EXCLUDED.provider_updated_at").
		Set("updated_at = EXCLUDED.updated_at").
		Where("billing_subscription.provider = ?", models.BillingProviderAdmin).
		Exec(ctx)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err == nil && n == 0 {
		return ErrProviderSubscription
	}
	return err
}
