package handlers

import (
	"slices"
	"testing"

	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/stretchr/testify/require"
)

func TestSnapchatConnectionRequiresConfiguredAdapter(t *testing.T) {
	app := platform.AppConfig{Provider: "snapchat", ClientID: "client", ClientSecret: "fixture", RedirectURI: "https://post.example/api/v1/accounts/snapchat/callback", SnapchatPublicProfileApproved: true}
	handler := &OAuthHandler{auth: testAuthenticator{}, readiness: oauthConnectionReadiness(t, &oauthReadinessLedger{control: providerreadiness.RuntimeControlStateEnabled}, app)}
	isSnapchat := func(item ProviderInfo) bool { return item.Platform == "snapchat" }
	require.False(t, slices.ContainsFunc(listAccountProviders(t, handler), isSnapchat))
	adapters, _, err := platform.BuildAdapterRegistry([]platform.AppConfig{app}, platform.RegistryOptions{})
	require.NoError(t, err)
	handler.providers = platform.NewRegistry(adapters, nil)
	providers := listAccountProviders(t, handler)
	index := slices.IndexFunc(providers, isSnapchat)
	require.NotEqual(t, -1, index)
	info := providers[index]
	require.True(t, info.Configured)
	require.Equal(t, "oauth", info.AuthMode)
	require.False(t, info.ZernioAvailable)
	adapter, _, err := handler.authURLProvider(t.Context(), &GetAuthURLInput{Platform: "snapchat"})
	require.NoError(t, err)
	require.Same(t, adapters["snapchat"], adapter)
}
