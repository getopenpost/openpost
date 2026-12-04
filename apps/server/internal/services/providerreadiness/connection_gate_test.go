package providerreadiness

import (
	"testing"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/platform"
)

// The provider-readiness endpoint asks DecideConnection without an instance,
// while connect, exchange and callback gates ask with whatever instance the
// request named. Both must reach the same verdict (#514, #575).
func TestConnectionGateAgreesWithProviderReadinessForEveryInstanceSpelling(t *testing.T) {
	t.Parallel()
	dynamic := []string{capabilities.ProviderMastodon, capabilities.ProviderPixelfed}
	var apps []platform.AppConfig
	seen := map[string]bool{}
	for _, capability := range capabilities.All() {
		provider := capability.Provider
		if seen[provider] || provider == capabilities.ProviderMastodon || provider == capabilities.ProviderPixelfed {
			continue
		}
		seen[provider] = true
		apps = append(apps, platform.AppConfig{Provider: provider, ClientID: provider + "-app"})
	}
	catalog, err := NewConfigurationCatalog(
		RuntimeApps(apps, ConfigurationSourceEnvironment, ProviderEnvironmentDevelopment),
		// A replica that registered this instance on its own sees a dynamic row.
		RuntimeApps([]platform.AppConfig{{
			Provider: capabilities.ProviderMastodon, ClientID: "registered-client",
			RedirectURI: "urn:ietf:wg:oauth:2.0:oob", InstanceURL: "https://registered.example",
		}}, ConfigurationSourceDynamic, ProviderEnvironmentDevelopment),
	)
	if err != nil {
		t.Fatal(err)
	}
	service := NewService(&fakeLedger{
		control:     RuntimeControl{State: RuntimeControlStateEnabled},
		approvalErr: ErrLedgerFactNotFound, localErr: ErrLedgerFactNotFound, liveErr: ErrLedgerFactNotFound,
	}, ServiceOptions{
		Configurations:               catalog,
		DynamicRegistrationProviders: dynamic,
		DefaultControl:               RuntimeControlStateEnabled,
	})

	instances := []string{
		"example.social", "Example.Social/", "https://example.social", "https://EXAMPLE.social/", "https://example.social?",
		"registered.example", "https://registered.example/", "https://registered.example?",
	}
	for _, provider := range dynamic {
		seen[provider] = true
	}
	for provider := range seen {
		readiness := service.DecideConnection(t.Context(), provider, "", ExecutionIntentProduction)
		if !readiness.Connectable {
			continue
		}
		for _, instance := range instances {
			gate := service.DecideConnection(t.Context(), provider, instance, ExecutionIntentProduction)
			if !gate.Connectable {
				t.Errorf("%s readiness is %s and connectable, but the gate for %q is %s: %#v",
					provider, readiness.State, instance, gate.State, gate.Blockers)
			}
		}
	}
	for _, provider := range dynamic {
		if !service.DecideConnection(t.Context(), provider, "", ExecutionIntentProduction).Connectable {
			t.Errorf("%s dynamic registration readiness is not connectable", provider)
		}
	}
}

func TestCanonicalInstanceURLGivesEverySpellingOneKey(t *testing.T) {
	t.Parallel()
	for _, spelling := range []string{
		"example.social", "Example.Social/", "https://EXAMPLE.social/", "https://example.social?", "https://example.social/#about", "https://user@example.social/path",
	} {
		if got := CanonicalInstanceURL(capabilities.ProviderMastodon, spelling); got != "https://example.social" {
			t.Errorf("CanonicalInstanceURL(%q) = %q, want https://example.social", spelling, got)
		}
	}
}
