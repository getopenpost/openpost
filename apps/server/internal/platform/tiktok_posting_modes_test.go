package platform

import (
	"bytes"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func tiktokRegistryAdapter(t *testing.T, opts RegistryOptions) *TikTokAdapter {
	t.Helper()
	app := AppConfig{Provider: "tiktok", ClientID: "tiktok-key", ClientSecret: "tiktok-secret", RedirectURI: "https://app.test/api/v1/accounts/tiktok/callback"}
	adapters, _, err := BuildAdapterRegistry([]AppConfig{app}, opts)
	require.NoError(t, err)
	adapter, ok := adapters["tiktok"].(*TikTokAdapter)
	require.True(t, ok)
	return adapter
}

func failOnTikTokProviderIO(t *testing.T) {
	t.Helper()
	originalClient := httpClient
	t.Cleanup(func() { httpClient = originalClient })
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		t.Fatalf("unexpected provider request %s %s", req.Method, req.URL.String())
		return nil, nil
	})}
}

func TestTikTokPostingModesSelectOAuthScopesIndependently(t *testing.T) {
	cases := []struct {
		name string
		opts RegistryOptions
		want string
	}{
		{name: "both modes", opts: RegistryOptions{DisableTikTokDisplayAPI: true}, want: "user.info.basic,video.publish,video.upload"},
		{name: "direct post only", opts: RegistryOptions{DisableTikTokDisplayAPI: true, DisableTikTokInboxUpload: true}, want: "user.info.basic,video.publish"},
		{name: "inbox upload only", opts: RegistryOptions{DisableTikTokDisplayAPI: true, DisableTikTokDirectPost: true}, want: "user.info.basic,video.upload"},
		{name: "direct post with display api", opts: RegistryOptions{DisableTikTokInboxUpload: true}, want: "user.info.basic,user.info.profile,user.info.stats,video.list,video.publish"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			adapter := tiktokRegistryAdapter(t, tc.opts)
			require.Equal(t, tc.want, strings.Join(adapter.RequestedScopes(), ","))
			authURL, _ := adapter.GenerateAuthURL("state-123")
			require.Equal(t, tc.want, mustParseQuery(t, authURL).Get("scope"))
			require.Equal(t, !tc.opts.DisableTikTokDirectPost, adapter.ScopeCapabilities().DirectPost)
			require.Equal(t, !tc.opts.DisableTikTokInboxUpload, adapter.ScopeCapabilities().InboxUpload)
		})
	}
}

func TestTikTokRegistryRejectsDisablingBothPostingModes(t *testing.T) {
	app := AppConfig{Provider: "tiktok", ClientID: "tiktok-key", ClientSecret: "tiktok-secret", RedirectURI: "https://app.test/callback"}
	_, _, err := BuildAdapterRegistry([]AppConfig{app}, RegistryOptions{DisableTikTokDirectPost: true, DisableTikTokInboxUpload: true})
	require.ErrorContains(t, err, "Direct Post or inbox upload")
}

func TestTikTokAdapterWithoutPostingModeFallsBackToBoth(t *testing.T) {
	adapter := NewTikTokAdapterWithCapabilities("key", "secret", "", TikTokScopeCapabilities{})
	require.Equal(t, []string{"user.info.basic", "video.publish", "video.upload"}, adapter.RequestedScopes())

	directOnly := NewTikTokAdapterWithCapabilities("key", "secret", "", TikTokScopeCapabilities{DirectPost: true})
	require.Equal(t, []string{"user.info.basic", "video.publish"}, directOnly.RequestedScopes())

	inboxOnly := NewTikTokAdapterWithCapabilities("key", "secret", "", TikTokScopeCapabilities{InboxUpload: true})
	require.Equal(t, []string{"user.info.basic", "video.upload"}, inboxOnly.RequestedScopes())
}

func TestTikTokDisabledInboxUploadIsUnavailableBeforeProviderIO(t *testing.T) {
	failOnTikTokProviderIO(t)
	adapter := NewTikTokAdapterWithCapabilities("key", "secret", "", TikTokScopeCapabilities{DirectPost: true})
	upload := map[string]any{"content_posting_method": "UPLOAD"}

	result, err := adapter.ResolveAccountPublishingCapabilities(t.Context(), "access", AccountCapabilityInput{Settings: upload})
	require.NoError(t, err)
	require.Contains(t, result.UnavailableReason, "Upload to TikTok inbox is turned off")
	require.Equal(t, map[string][]string{"content_posting_method": {"DIRECT_POST"}}, result.SettingOptions)

	_, err = adapter.Publish(t.Context(), "access", "open-1", &PublishRequest{
		Profile:          "short_video",
		PlatformMediaIDs: []string{"https://media.example/video.mp4"},
		Media:            []MediaItem{{ID: "vid-1", MimeType: "video/mp4"}},
		Settings:         upload,
	})
	require.ErrorContains(t, err, "Upload to TikTok inbox is turned off")

	_, err = adapter.UploadMediaWithMetadata(t.Context(), "access", "open-1", UploadMediaRequest{
		MimeType: "video/mp4",
		Reader:   bytes.NewReader([]byte("video")),
		Settings: upload,
	})
	require.ErrorContains(t, err, "Upload to TikTok inbox is turned off")
}

func TestTikTokDisabledDirectPostIsUnavailableBeforeProviderIO(t *testing.T) {
	failOnTikTokProviderIO(t)
	adapter := NewTikTokAdapterWithCapabilities("key", "secret", "", TikTokScopeCapabilities{InboxUpload: true})
	direct := map[string]any{"content_posting_method": "DIRECT_POST"}

	result, err := adapter.ResolveAccountPublishingCapabilities(t.Context(), "access", AccountCapabilityInput{Settings: direct})
	require.NoError(t, err)
	require.Contains(t, result.UnavailableReason, "Direct Post to TikTok is turned off")
	require.Equal(t, map[string][]string{"content_posting_method": {"UPLOAD"}}, result.SettingOptions)

	_, err = adapter.Publish(t.Context(), "access", "open-1", &PublishRequest{
		Profile:          "carousel",
		PlatformMediaIDs: []string{"https://media.example/photo.jpg"},
		Media:            []MediaItem{{ID: "img-1", MimeType: "image/jpeg"}},
		Settings:         direct,
	})
	require.ErrorContains(t, err, "Direct Post to TikTok is turned off")

	upload, err := adapter.ResolveAccountPublishingCapabilities(t.Context(), "access", AccountCapabilityInput{
		Settings: map[string]any{"content_posting_method": "UPLOAD"},
	})
	require.NoError(t, err)
	require.Empty(t, upload.UnavailableReason)
	require.Equal(t, []string{"UPLOAD"}, upload.SettingOptions["content_posting_method"])
}

func TestTikTokCapabilityCacheKeyTracksEnabledPostingModes(t *testing.T) {
	input := AccountCapabilityInput{Settings: map[string]any{"content_posting_method": "DIRECT_POST"}}
	both := NewTikTokAdapter("key", "secret", "").AccountCapabilityKeyInput(input)
	directOnly := NewTikTokAdapterWithCapabilities("key", "secret", "", TikTokScopeCapabilities{DirectPost: true}).AccountCapabilityKeyInput(input)
	require.NotEqual(t, both, directOnly)
}
