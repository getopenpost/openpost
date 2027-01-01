package platform

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestBuildAdapterRegistryAcceptsCompleteContractOnlyApps(t *testing.T) {
	t.Parallel()

	adapters, entries, err := BuildAdapterRegistry([]AppConfig{
		{Provider: "pinterest", ClientID: "pin-client", ClientSecret: "pin-secret", RedirectURI: "https://app.test/api/v1/accounts/pinterest/callback"},
		{Provider: "telegram", BotToken: "telegram-token", BotUsername: "@openpost_test_bot", WebhookSecret: "telegram-webhook-secret"},
		{Provider: "discord", ConnectionMode: "webhook"},
		{Provider: "discord", ConnectionMode: "bot", ClientID: "discord-app", ClientSecret: "discord-client-secret", BotToken: "discord-bot-token", RedirectURI: "https://app.test/api/v1/accounts/discord/callback"},
	}, RegistryOptions{})

	require.NoError(t, err)
	require.Contains(t, adapters, "pinterest")
	require.Contains(t, adapters, "discord")
	require.Contains(t, adapters, "discord:webhook")
	require.Contains(t, adapters, "discord:bot")
	require.IsType(t, &DiscordAdapter{}, adapters["discord:webhook"])
	require.IsType(t, &DiscordBotAdapter{}, adapters["discord:bot"])
	require.Len(t, entries, 4)
	require.Equal(t, ConnectionModeOAuth, entries[0].ConnectionMode)
	require.Equal(t, providerPinterest, entries[0].Provider)
	require.Equal(t, ConnectionModeWebhook, entries[1].ConnectionMode)
	require.Equal(t, ConnectionModeWebhook, entries[2].ConnectionMode)
	require.Equal(t, ConnectionModeBot, entries[3].ConnectionMode)
}

func TestValidateAppConfigFailsClosedForHostedAndSelfHostedBotShapes(t *testing.T) {
	t.Parallel()

	complete := []AppConfig{
		{Provider: "pinterest", ClientID: "hosted-client", ClientSecret: "hosted-secret", RedirectURI: "https://app.test/api/v1/accounts/pinterest/callback"},
		{Provider: "telegram", BotToken: "selfhost-token", BotUsername: "openpost_bot", WebhookSecret: "selfhost-webhook-secret"},
		{Provider: "discord", ConnectionMode: "bot", ClientID: "discord-app", ClientSecret: "discord-secret", BotToken: "discord-token", RedirectURI: "https://selfhost.test/api/v1/accounts/discord/callback"},
	}
	for _, app := range complete {
		require.NoError(t, ValidateAppConfig(app), app.Provider)
	}

	incomplete := []AppConfig{
		{Provider: "pinterest", ClientID: "pin-client"},
		{Provider: "telegram", BotToken: "telegram-token", BotUsername: "openpost_bot"},
		{Provider: "discord", ConnectionMode: "bot", ClientID: "discord-app", ClientSecret: "discord-secret", RedirectURI: "https://selfhost.test/callback"},
	}
	for _, app := range incomplete {
		require.Error(t, ValidateAppConfig(app), app.Provider)
	}
}

func TestBuildAdapterRegistryAcceptsBuiltinCredentialProviders(t *testing.T) {
	// Built-in credential providers (no operator secrets) must always
	// produce template adapters so the server boots with them enabled.
	// This is the startup path that once rejected instance-less apps.
	adapters, _, err := BuildAdapterRegistry([]AppConfig{
		{Provider: providerPeerTube},
		{Provider: providerLemmy},
		{Provider: providerPieFed},
		{Provider: providerBluesky},
	}, RegistryOptions{})
	if err != nil {
		t.Fatalf("BuildAdapterRegistry returned error: %v", err)
	}
	for _, provider := range []string{providerPeerTube, providerLemmy, providerPieFed, providerBluesky} {
		if adapters[provider] == nil {
			t.Fatalf("expected template adapter for %s", provider)
		}
	}
}

func TestBuildAdapterRegistryTikTokDisplayAPIToggle(t *testing.T) {
	t.Parallel()

	app := AppConfig{Provider: "tiktok", ClientID: "tiktok-key", ClientSecret: "tiktok-secret", RedirectURI: "https://app.test/api/v1/accounts/tiktok/callback"}

	adapters, _, err := BuildAdapterRegistry([]AppConfig{app}, RegistryOptions{})
	require.NoError(t, err)
	full, ok := adapters["tiktok"].(*TikTokAdapter)
	require.True(t, ok)
	require.True(t, full.AnalyticsSupport().Account)
	require.True(t, full.AnalyticsSupport().Content)

	adapters, _, err = BuildAdapterRegistry([]AppConfig{app}, RegistryOptions{DisableTikTokDisplayAPI: true})
	require.NoError(t, err)
	minimal, ok := adapters["tiktok"].(*TikTokAdapter)
	require.True(t, ok)
	require.False(t, minimal.AnalyticsSupport().Account)
	require.False(t, minimal.AnalyticsSupport().Content)
	require.Contains(t, minimal.AnalyticsSupport().AccountUnavailable, "user.info.stats")
	require.Contains(t, minimal.AnalyticsSupport().ContentUnavailable, "video.list")
	capabilityURL, _ := minimal.GenerateAuthURLWithCapabilities("state-123", TikTokDefaultScopeCapabilities())
	capabilityScope := mustParseQuery(t, capabilityURL).Get("scope")
	for _, want := range []string{"video.publish", "user.info.stats", "video.list"} {
		require.Contains(t, capabilityScope, want)
	}
}

func TestNewInstanceAdapterCoversCredentialProviders(t *testing.T) {
	for _, provider := range []string{providerPeerTube, providerLemmy, providerPieFed} {
		adapter, ok := NewInstanceAdapter(provider, "https://instance.example")
		if !ok || adapter == nil {
			t.Fatalf("expected instance adapter for %s", provider)
		}
		if key := AccountProviderKey(provider, "https://instance.example/", ""); key != provider+":https://instance.example" {
			t.Fatalf("unexpected provider key %q", key)
		}
	}
	if _, ok := NewInstanceAdapter(providerMastodon, "https://instance.example"); ok {
		t.Fatal("mastodon must not use the stateless instance adapter path")
	}
	if _, ok := NewInstanceAdapter(providerPeerTube, ""); ok {
		t.Fatal("empty instance URL must not produce an adapter")
	}
}

// New X apps have only OAuth 2.0 credentials, so either client ID satisfies
// the X contract, and an app with neither is still rejected.
func TestXAppAcceptsEitherOAuthClient(t *testing.T) {
	t.Parallel()
	redirect := "https://app.test/api/v1/accounts/x/callback"
	for _, app := range []AppConfig{
		{Provider: "x", ClientID: "consumer-key", ClientSecret: "consumer-secret", RedirectURI: redirect},
		{Provider: "x", OAuth2ClientID: "oauth2-client", OAuth2ClientSecret: "oauth2-secret", RedirectURI: redirect},
	} {
		require.NoError(t, ValidateAppConfig(app))
		adapters, _, err := BuildAdapterRegistry([]AppConfig{app}, RegistryOptions{})
		require.NoError(t, err)
		require.Contains(t, adapters, "x")
	}
	err := ValidateAppConfig(AppConfig{Provider: "x", RedirectURI: redirect})
	require.ErrorContains(t, err, "client_id or oauth2_client_id")
}

// However an instance was typed, its accounts and its adapter meet on one key.
func TestInstanceSpellingsShareOneAdapter(t *testing.T) {
	const typed, server = "https://Social.Example:443/", "https://social.example"
	for _, provider := range []string{providerMastodon, providerPixelfed} {
		adapters, _, err := BuildAdapterRegistry([]AppConfig{{
			Provider: provider, Name: "Main", InstanceURL: typed, ClientID: "client", ClientSecret: "secret", RedirectURI: "https://app.test/callback",
		}}, RegistryOptions{})
		require.NoError(t, err)
		adapter := adapters[AccountProviderKey(provider, server, "")]
		require.NotNil(t, adapter, provider)
		require.Same(t, adapter, adapters[AccountProviderKey(provider, typed, "")])
		require.Same(t, adapter, adapters[provider+":Main"])
		require.Equal(t, server, adapterInstance(adapter))
	}
	for _, provider := range []string{providerPeerTube, providerLemmy, providerPieFed} {
		adapter, ok := NewInstanceAdapter(provider, typed)
		require.True(t, ok)
		require.Equal(t, server, adapterInstance(adapter))
		require.Equal(t, provider+":"+server, AccountProviderKey(provider, typed, ""))
	}
}
