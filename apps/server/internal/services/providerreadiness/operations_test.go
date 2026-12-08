package providerreadiness

import (
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

func TestDiscordAnalyticsOperationAppliesOnlyToBotAccounts(t *testing.T) {
	t.Parallel()

	// Provider-level discovery allows wildcard empty mode for Discord.
	require.True(t, AccountOperationSupported("discord", "", OperationAnalytics))
	require.True(t, AccountOperationSupported("discord", "bot", OperationAnalytics))
	require.False(t, AccountOperationSupported("discord", "webhook", OperationAnalytics))

	// Concrete Discord webhook accounts (modern and legacy empty-instance) never match bot analytics.
	legacyWebhook := models.SocialAccount{Platform: "discord"}
	explicitWebhook := models.SocialAccount{
		Platform:        "discord",
		CapabilityState: `{"connection_type":"webhook"}`,
	}
	botAccount := models.SocialAccount{
		Platform:        "discord",
		CapabilityState: `{"connection_type":"bot"}`,
	}

	require.False(t, AccountOperationApplies(legacyWebhook, OperationAnalytics))
	require.False(t, AccountOperationApplies(explicitWebhook, OperationAnalytics))
	require.True(t, AccountOperationApplies(botAccount, OperationAnalytics))
}
