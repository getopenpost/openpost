package handlers

import (
	"encoding/json"
	"testing"

	"github.com/openpost/backend/internal/services/billing"
	"github.com/stretchr/testify/require"
)

func TestCheckoutWithoutAnAddressIsAnAnswer(t *testing.T) {
	t.Parallel()
	output, err := checkoutOutput(billing.CheckoutResult{ID: "attempt", ClientToken: "token"})
	require.NoError(t, err)
	body, err := json.Marshal(output.Body)
	require.NoError(t, err)
	require.JSONEq(t, `{"id":"attempt","client_token":"token"}`, string(body))

	_, err = checkoutOutput(billing.CheckoutResult{ID: "attempt", URL: "javascript:alert(1)"})
	require.Error(t, err)
}
