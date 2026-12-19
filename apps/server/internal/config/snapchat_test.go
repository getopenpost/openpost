package config

import (
	"testing"

	"github.com/openpost/backend/internal/platform"
	"github.com/stretchr/testify/require"
)

func TestSnapchatRequiresSelfHostedApprovedProviderApp(t *testing.T) {
	t.Setenv("OPENPOST_APP_URL", "https://post.example")
	t.Setenv("OPENPOST_PROVIDER_APPS", `[{"provider":"snapchat","client_id":"client","client_secret":"fixture","snapchat_public_profile_approved":true}]`)
	configured := func() *platform.AppConfig {
		for _, app := range Load().ProviderApps {
			if app.Provider == "snapchat" {
				return &app
			}
		}
		return nil
	}
	t.Setenv("OPENPOST_EDITION", "cloud")
	require.Nil(t, configured())
	t.Setenv("OPENPOST_EDITION", "selfhost")
	app := configured()
	require.NotNil(t, app)
	require.Equal(t, "https://post.example/api/v1/accounts/snapchat/callback", app.RedirectURI)
	adapters, _, err := platform.BuildAdapterRegistry([]platform.AppConfig{*app}, platform.RegistryOptions{})
	require.NoError(t, err)
	require.NotNil(t, adapters["snapchat"])
	app.ClientSecret = ""
	require.Error(t, platform.ValidateAppConfig(*app))
	t.Setenv("OPENPOST_PROVIDER_APPS", `[{"provider":"snapchat","client_id":"client","client_secret":"fixture"}]`)
	require.Nil(t, configured())
}
