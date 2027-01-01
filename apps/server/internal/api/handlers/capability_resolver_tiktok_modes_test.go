package handlers

import (
	"testing"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/stretchr/testify/require"
)

func tiktokPostingMethod(t *testing.T, resolved capabilities.ResolvedCapability) capabilities.SettingDefinition {
	t.Helper()
	for _, setting := range resolved.Settings {
		if setting.Key == "content_posting_method" {
			return setting
		}
	}
	t.Fatal("content_posting_method not resolved")
	return capabilities.SettingDefinition{}
}

func resolveTikTokWithModes(t *testing.T, modes platform.TikTokScopeCapabilities, settings map[string]any) capabilities.ResolvedCapability {
	t.Helper()
	segments := []capabilities.ResolveSegment{{ID: "segment-1", Body: "Launch clip"}}
	resolved := capabilities.Resolve(capabilities.ProviderTikTok, capabilities.ResolveInput{
		Intent:   capabilities.IntentShortVideo,
		Segments: segments,
		Settings: settings,
	})
	handler := NewCapabilityResolverHandler(nil, nil, platform.NewRegistry(map[string]platform.Adapter{
		capabilities.ProviderTikTok: platform.NewTikTokAdapterWithCapabilities("key", "secret", "", modes),
	}, nil), capabilityResolverTokenSource{})
	account := models.SocialAccount{ID: "tiktok-account", Platform: capabilities.ProviderTikTok}
	handler.mergeAccountCapability(t.Context(), account, "", "", settings, segments, &resolved)
	return resolved
}

func TestTikTokResolverOffersOnlyEnabledPostingModes(t *testing.T) {
	t.Parallel()
	catalogue := capabilities.Resolve(capabilities.ProviderTikTok, capabilities.ResolveInput{Intent: capabilities.IntentShortVideo})
	require.Equal(t, []string{"DIRECT_POST", "UPLOAD"}, tiktokPostingMethod(t, catalogue).Options)

	inboxOnly := resolveTikTokWithModes(t, platform.TikTokScopeCapabilities{InboxUpload: true}, map[string]any{"content_posting_method": "UPLOAD"})
	method := tiktokPostingMethod(t, inboxOnly)
	require.Equal(t, []string{"UPLOAD"}, method.Options)
	require.Equal(t, "UPLOAD", method.Default)
	require.Empty(t, inboxOnly.UnavailableReason)

	// The shared catalogue keeps both modes for other installations.
	again := capabilities.Resolve(capabilities.ProviderTikTok, capabilities.ResolveInput{Intent: capabilities.IntentShortVideo})
	require.Equal(t, []string{"DIRECT_POST", "UPLOAD"}, tiktokPostingMethod(t, again).Options)
}

func TestTikTokResolverRejectsDisabledInboxUpload(t *testing.T) {
	t.Parallel()
	resolved := resolveTikTokWithModes(t, platform.TikTokScopeCapabilities{DirectPost: true}, map[string]any{"content_posting_method": "UPLOAD"})
	require.False(t, resolved.Compatible)
	require.Contains(t, resolved.UnavailableReason, "Upload to TikTok inbox is turned off")
	method := tiktokPostingMethod(t, resolved)
	require.Equal(t, []string{"DIRECT_POST"}, method.Options)
	require.Equal(t, "DIRECT_POST", method.Default)
}

func TestPublicationValidationFlagsDisabledTikTokPostingMode(t *testing.T) {
	t.Parallel()
	rendition := models.Rendition{ID: "rendition-1", Platform: capabilities.ProviderTikTok}
	result := platform.AccountCapabilityResult{
		UnavailableReason: "Upload to TikTok inbox is turned off for this OpenPost installation. Choose Direct Post.",
		SettingOptions:    map[string][]string{"content_posting_method": {"DIRECT_POST"}},
		Options:           map[string][]platform.DestinationOption{"tiktok_privacy_levels": {{Value: "SELF_ONLY"}}},
	}

	issues := dynamicSettingIssues(rendition, "segment-1", map[string]any{"content_posting_method": "UPLOAD"}, result)
	require.Len(t, issues, 1)
	require.Equal(t, "setting_option_unavailable", issues[0].Code)
	require.Equal(t, "error", issues[0].Severity)
	require.Equal(t, "content_posting_method", issues[0].Field)
	require.Equal(t, result.UnavailableReason, issues[0].Message)

	require.Empty(t, dynamicSettingIssues(rendition, "segment-1", map[string]any{"content_posting_method": "DIRECT_POST"}, result))
	require.Empty(t, dynamicSettingIssues(rendition, "segment-1", map[string]any{}, result))

	issues = dynamicSettingIssues(rendition, "segment-1", map[string]any{"privacy_level": "PUBLIC_TO_EVERYONE"}, result)
	require.Len(t, issues, 1)
	require.Equal(t, "dynamic_option_removed", issues[0].Code)
	require.Equal(t, "privacy_level", issues[0].Field)
}
