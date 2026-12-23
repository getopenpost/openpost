package handlers

import (
	"net/http"
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/billing"
	"github.com/stretchr/testify/require"
)

func TestPlanChangeRequiresOrganizationAdmin(t *testing.T) {
	t.Parallel()

	srv := newBillingAPITestServer(t)
	_, err := srv.db.NewInsert().Model(&models.BillingSubscription{
		OrganizationID: "org_ws-1", WorkspaceID: "ws-1", Provider: models.BillingProviderAdmin,
		ProviderCustomerID: "admin_override", ProviderSubscriptionID: "admin_override_org_ws-1",
		ProviderPriceID: "pri_founder_year", Status: "active", PlanID: "founder",
	}).Exec(t.Context())
	require.NoError(t, err)
	requests := map[string]map[string]any{
		"/api/v1/organizations/org_ws-1/billing/plan/preview": {"plan_id": "founder", "billing_period": "monthly"},
		"/api/v1/organizations/org_ws-1/billing/plan":         {"plan_id": "founder", "billing_period": "monthly", "expected_due_now": "0", "expected_currency": "USD"},
	}

	// The owner reaches the plan rules and gets a refusal clients can read.
	for path, body := range requests {
		response := srv.postJSON(t, path, body)
		require.Equal(t, http.StatusConflict, response.Code, response.Body.String())
		require.Contains(t, response.Body.String(), string(billing.PlanChangeUnavailable))
	}
	status := srv.getJSON(t, "/api/v1/billing/status?workspace_id=ws-1")
	require.Contains(t, status.Body.String(), `"billing_period":"annual"`)

	_, err = srv.db.NewUpdate().Model((*models.OrganizationMember)(nil)).
		Set("role = ?", models.OrganizationRoleMember).
		Where("organization_id = ? AND user_id = ?", "org_ws-1", "user-1").Exec(t.Context())
	require.NoError(t, err)
	for path, body := range requests {
		response := srv.postJSON(t, path, body)
		require.Equal(t, http.StatusForbidden, response.Code, response.Body.String())
		require.Contains(t, response.Body.String(), "organization admin role required")
	}
}
