package providerreadiness

import (
	"strings"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
)

type accountOperationRule struct {
	provider       string
	connectionMode string
	operation      Operation
}

// accountOperationRules is the single registry of non-publishing account
// operations governed by provider readiness.
var accountOperationRules = []accountOperationRule{
	{provider: capabilities.ProviderGoogleBusiness, operation: OperationAnalytics},
	{provider: capabilities.ProviderPinterest, operation: OperationDiscover},
	{provider: capabilities.ProviderPinterest, operation: OperationAnalytics},
	{provider: capabilities.ProviderTelegram, operation: OperationObservation},
	{provider: capabilities.ProviderTelegram, operation: OperationAnalytics},
	{provider: capabilities.ProviderDiscord, connectionMode: platform.ConnectionModeBot, operation: OperationAnalytics},
}

// RequiresMandatoryCertification reports whether provider requires recorded
// certification evidence across operations regardless of global enforcement.
func RequiresMandatoryCertification(provider string) bool {
	switch strings.ToLower(strings.TrimSpace(provider)) {
	case capabilities.ProviderPinterest, capabilities.ProviderTelegram, capabilities.ProviderGoogleBusiness:
		return true
	default:
		return false
	}
}

// AccountOperationSupported reports whether operation is a readiness-governed
// non-publishing operation for (provider, connectionMode). For provider-level
// discovery, an empty connectionMode matches any mode-scoped rule for the provider.
func AccountOperationSupported(provider, connectionMode string, operation Operation) bool {
	return operationMatchesRule(provider, connectionMode, operation, true)
}

// AccountOperationApplies reports whether a concrete account has a
// readiness-governed non-publishing operation. Unlike provider discovery, an
// empty connection mode does not match mode-scoped rules (e.g. a Discord
// webhook without an instance URL never matches Discord bot analytics).
func AccountOperationApplies(account models.SocialAccount, operation Operation) bool {
	return account.PublishingConnectionID == "" && operationMatchesRule(account.Platform, accountConfigurationRef(account), operation, false)
}

func operationMatchesRule(provider, connectionMode string, operation Operation, wildcardEmptyMode bool) bool {
	provider = strings.ToLower(strings.TrimSpace(provider))
	connectionMode = strings.ToLower(strings.TrimSpace(connectionMode))
	for _, rule := range accountOperationRules {
		if rule.provider != provider || rule.operation != operation {
			continue
		}
		if rule.connectionMode == "" || rule.connectionMode == connectionMode || (wildcardEmptyMode && connectionMode == "") {
			return true
		}
	}
	return false
}
