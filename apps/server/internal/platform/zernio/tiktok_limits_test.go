package zernio

import (
	"testing"

	"github.com/openpost/backend/internal/platform"
	"github.com/stretchr/testify/require"
)

func TestTikTokAccountLimitsByFormat(t *testing.T) {
	client := mock(t,
		exchange{request: "GET /v2/accounts/dest/publishing-limits?mediaType=video", status: 200, body: `{"platform":"tiktok","canPostMore":true,"privacyLevels":[{"value":"PUBLIC_TO_EVERYONE"}],"postingLimits":{"maxVideoDurationSec":3600}}`},
		exchange{request: "GET /v2/accounts/dest/publishing-limits?mediaType=photo", status: 200, body: `{"platform":"tiktok","canPostMore":true,"privacyLevels":[{"value":"SELF_ONLY"},{"value":"FUTURE_LEVEL"}]}`},
	)
	p := client.Publisher("secret", "tiktok", "dest", nil)
	provider, ok := p.(platform.AccountCapabilityProvider)
	require.True(t, ok, "Zernio must resolve the TikTok account's allowed audiences")
	video := platform.AccountCapabilityInput{OutputProfile: "tiktok.video", Settings: map[string]any{"privacy_level": "SELF_ONLY"}}
	photo := platform.AccountCapabilityInput{OutputProfile: "tiktok.photo"}
	result, err := provider.ResolveAccountPublishingCapabilities(t.Context(), "", video)
	require.NoError(t, err)
	require.Empty(t, result.UnavailableReason)
	require.Equal(t, []string{"PUBLIC_TO_EVERYONE"}, result.SettingOptions["privacy_level"])
	require.Equal(t, int64(600), result.Constraints["max_video_duration_seconds"])
	result, err = provider.ResolveAccountPublishingCapabilities(t.Context(), "", photo)
	require.NoError(t, err)
	require.Empty(t, result.UnavailableReason)
	require.Equal(t, []string{"SELF_ONLY"}, result.SettingOptions["privacy_level"])
	require.NotContains(t, result.Constraints, "max_video_duration_seconds")
}

func TestTikTokAccountLimitsUnavailable(t *testing.T) {
	for _, body := range []string{
		`{"platform":"tiktok","canPostMore":false,"privacyLevels":[{"value":"PUBLIC_TO_EVERYONE"}]}`,
		`{"platform":"tiktok","canPostMore":true,"privacyLevels":[{"value":"UNKNOWN"}]}`,
	} {
		client := mock(t, exchange{request: "GET /v2/accounts/dest/publishing-limits?mediaType=photo", status: 200, body: body})
		provider := client.Publisher("secret", "tiktok", "dest", nil).(platform.AccountCapabilityProvider)
		result, err := provider.ResolveAccountPublishingCapabilities(t.Context(), "", platform.AccountCapabilityInput{OutputProfile: "tiktok.photo"})
		require.NoError(t, err)
		require.NotEmpty(t, result.UnavailableReason)
		require.Contains(t, result.SettingOptions, "privacy_level")
		require.Empty(t, result.SettingOptions["privacy_level"])
	}
}
