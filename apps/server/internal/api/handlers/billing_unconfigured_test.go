package handlers

import (
	"net/http"
	"testing"

	"github.com/openpost/backend/internal/services/billing"
	"github.com/stretchr/testify/require"
)

func TestCheckoutWithoutBillingConfigurationNamesNoSetting(t *testing.T) {
	t.Parallel()
	srv := newBillingAPITestServerWithPaddleConfig(t, &billingPaddleClient{}, billing.PaddleConfig{
		Environment: "sandbox",
		AppURL:      "https://app.openpost.test",
		// The plan exists but its Paddle prices were never set.
		Plans: map[string]billing.PlanConfig{"founder": {MonthlyPriceUSD: 25}},
	})

	checkout := srv.postJSON(t, "/api/v1/billing/checkout", map[string]any{
		"workspace_id": "ws-1",
		"plan_id":      "founder",
	})

	require.Equal(t, http.StatusNotImplemented, checkout.Code, checkout.Body.String())
	require.Contains(t, checkout.Body.String(), "Billing isn't configured on this server.")
	require.NotContains(t, checkout.Body.String(), "OPENPOST_")
}
