package platform

import (
	"testing"

	"github.com/stretchr/testify/require"
)

// Each network a deployment can configure must register an adapter at startup
// and keep offering the account features people rely on.
func TestBuildAdapterRegistryRegistersEveryProviderWithItsFeatures(t *testing.T) {
	t.Parallel()
	for _, want := range []struct {
		provider, mode      string
		analytics, comments bool
	}{
		{provider: "x", analytics: true, comments: true},
		{provider: "bluesky", analytics: true, comments: true},
		{provider: "mastodon", analytics: true, comments: true},
		{provider: "pixelfed", analytics: true, comments: true},
		{provider: "peertube", analytics: true, comments: true},
		{provider: "lemmy", analytics: true, comments: true},
		{provider: "piefed", analytics: true, comments: true},
		{provider: "facebook", analytics: true, comments: true},
		{provider: "instagram", analytics: true, comments: true},
		{provider: "instagram", mode: ConnectionModeInstagramLogin, analytics: true, comments: true},
		{provider: "threads", analytics: true, comments: true},
		{provider: "youtube", analytics: true, comments: true},
		{provider: "linkedin", analytics: true, comments: true},
		{provider: "tiktok", analytics: true},
		{provider: "snapchat", analytics: true},
		{provider: "slack", analytics: true},
		{provider: "pinterest", analytics: true},
		{provider: "googlebusiness", analytics: true},
		{provider: "discord", mode: ConnectionModeBot, analytics: true},
		{provider: "discord", mode: ConnectionModeWebhook},
	} {
		t.Run(want.provider+want.mode, func(t *testing.T) {
			_, entries, err := BuildAdapterRegistry([]AppConfig{{
				Provider: want.provider, ConnectionMode: want.mode,
				ClientID: "client", ClientSecret: "secret", RedirectURI: "https://app.test/callback",
				InstanceURL: "https://instance.example", BotToken: "bot", BotUsername: "openpost_bot",
				WebhookSecret: "hook", SnapchatPublicProfileApproved: true,
			}}, RegistryOptions{EnableLinkedInOrganizations: true, EnableLinkedInMemberAnalytics: true})
			require.NoError(t, err)
			require.NotEmpty(t, entries)
			for _, entry := range entries {
				var analytics, comments bool
				if adapter, ok := entry.Adapter.(AnalyticsAdapter); ok {
					support := adapter.AnalyticsSupport()
					analytics = support.Account || support.Content
				}
				if adapter, ok := entry.Adapter.(EngagementAdapter); ok {
					comments = adapter.EngagementSupport().Enabled
				}
				require.Equal(t, want.analytics, analytics, "analytics")
				require.Equal(t, want.comments, comments, "comments")
			}
		})
	}
}
