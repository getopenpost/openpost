package handlers

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/stretchr/testify/require"
)

type capabilityResolverTokenSource struct{}

func TestZernioCustomSourcesResolveAsOneJoinedDestination(t *testing.T) {
	handler := NewCapabilityResolverHandler(nil, nil, nil, nil)
	account := models.SocialAccount{ID: "page", Platform: "facebook", PublishingConnectionID: "connection"}
	input := &ResolveCapabilitiesInput{}
	input.Body.Segments = []ResolveCapabilitySegmentInput{{ID: "a", Content: "First"}, {ID: "b", Content: "Second"}}
	input.Body.AccountSegments = map[string][]ResolveCapabilitySegmentInput{
		account.ID: {{ID: "a", Content: "Custom"}, {ID: "b", Content: "Second"}},
	}
	segments, err := handler.resolveAccountSegments(t.Context(), "workspace", input, nil, []models.SocialAccount{account})
	require.NoError(t, err)
	entry, err := handler.resolveAccountEntry(t.Context(), input, segments[account.ID], account, nil)
	require.NoError(t, err)
	require.True(t, entry.Compatible, "%+v", entry.Issues)
	require.Equal(t, "join", entry.SegmentStrategy)
}

func (capabilityResolverTokenSource) GetValidAccessToken(context.Context, string) (string, error) {
	return "access-token|access-secret", nil
}

type xCapabilityResolverAdapter struct {
	platform.Adapter
	result platform.AccountCapabilityResult
}

func (a xCapabilityResolverAdapter) ResolveAccountPublishingCapabilities(context.Context, string, platform.AccountCapabilityInput) (platform.AccountCapabilityResult, error) {
	return a.result, nil
}

func TestAccountCapabilityTTLAndExpiry(t *testing.T) {
	t.Parallel()
	require.Equal(t, 5*time.Minute, accountCapabilityTTL(capabilities.ProviderTikTok))
	require.Equal(t, 15*time.Minute, accountCapabilityTTL(capabilities.ProviderYouTube))
	require.Equal(t, time.Hour, accountCapabilityTTL(capabilities.ProviderMastodon))
	require.Equal(t, time.Minute, accountCapabilityTTL(capabilities.ProviderDiscord))

	handler := NewCapabilityResolverHandler(nil, nil, nil, nil)
	result := platform.AccountCapabilityResult{Revision: "revision-1"}
	handler.storeAccountCapability("account|profile|direct", result, time.Now().UTC().Add(time.Minute))
	cached, _, ok := handler.cachedAccountCapability("account|profile|direct")
	require.True(t, ok)
	require.Equal(t, result.Revision, cached.Revision)

	handler.storeAccountCapability("expired", result, time.Now().UTC().Add(-time.Second))
	_, _, ok = handler.cachedAccountCapability("expired")
	require.False(t, ok)
}

func TestXAccountCapabilityResolutionFailsClosedAndUpgradesVerifiedPremium(t *testing.T) {
	t.Parallel()
	segments := []capabilities.ResolveSegment{{
		ID:   "segment-1",
		Body: strings.Repeat("x", 500),
	}}
	account := models.SocialAccount{ID: "x-account", Platform: capabilities.ProviderX}

	standard := capabilities.Resolve(capabilities.ProviderX, capabilities.ResolveInput{
		Intent:   capabilities.IntentPost,
		Segments: segments,
	})
	handler := NewCapabilityResolverHandler(nil, nil, nil, nil)
	handler.mergeAccountCapability(t.Context(), account, "", "", nil, segments, &standard)
	require.Equal(t, platform.XStandardTextLimit, standard.TextLimit)
	require.False(t, standard.Compatible)
	require.Contains(t, capabilityIssueCodes(standard.Issues), "text_too_long")

	premium := capabilities.Resolve(capabilities.ProviderX, capabilities.ResolveInput{
		Intent:   capabilities.IntentPost,
		Segments: segments,
	})
	handler = NewCapabilityResolverHandler(nil, nil, platform.NewRegistry(map[string]platform.Adapter{
		capabilities.ProviderX: xCapabilityResolverAdapter{
			result: platform.XPublishingCapabilities(platform.XSubscriptionTypePremium),
		},
	}, nil), capabilityResolverTokenSource{})
	handler.mergeAccountCapability(t.Context(), account, "", "", nil, segments, &premium)
	require.Equal(t, platform.XPremiumTextLimit, premium.TextLimit)
	require.True(t, premium.Compatible)
	require.NotContains(t, capabilityIssueCodes(premium.Issues), "text_too_long")
}

func TestDynamicDiscordCapabilityKeepsSavedChannelAndCanonicalReadinessContract(t *testing.T) {
	t.Parallel()
	segments := []capabilities.ResolveSegment{{ID: "segment-1", Body: "A normal update"}}
	settings := map[string]any{"channel_id": "channel-1"}
	account := models.SocialAccount{
		ID: "discord-account", Platform: capabilities.ProviderDiscord,
		CapabilityState: `{"connection_type":"bot"}`,
	}
	resolved := capabilities.Resolve(account.Platform, capabilities.ResolveInput{
		CreationPreset: capabilities.IntentPost,
		Segments:       segments,
		Settings:       settings,
	})
	provider := xCapabilityResolverAdapter{result: platform.AccountCapabilityResult{
		Constraints: map[string]any{"text_limit": 1000},
		Options: map[string][]platform.DestinationOption{
			"discord_channels": {{Value: "channel-1", Label: "#updates"}},
		},
	}}
	handler := NewCapabilityResolverHandler(nil, nil, platform.NewRegistry(map[string]platform.Adapter{
		"discord:bot": provider,
	}, nil), capabilityResolverTokenSource{})
	readiness := providerreadiness.NewService(nil, providerreadiness.ServiceOptions{})
	handler.SetProviderReadiness(readiness)
	handler.mergeAccountCapability(t.Context(), account, "en-US", "US", settings, segments, &resolved)

	require.Equal(t, 1000, resolved.TextLimit)
	require.True(t, resolved.Compatible)
	canonical, found := capabilities.FindOutput(account.Platform, resolved.OutputProfile)
	require.True(t, found)
	operation := providerreadiness.OperationPublishImmediate
	policyMode := providerreadiness.PublicationPolicyMode(account, canonical, settings)
	expected := readiness.DecideAccountPublication(
		t.Context(), account, canonical, operation, providerreadiness.ExecutionIntentProduction, policyMode,
	)
	actual := handler.publicationReadiness(t.Context(), handler.readiness, account, resolved.Capability, operation, settings)
	require.NotEmpty(t, expected.ContractDigest)
	require.Equal(t, expected.ContractDigest, actual.ContractDigest)
	require.Equal(t, expected.State, actual.State)
	require.NotContains(t, capabilityIssueCodes(resolved.Issues), "setting_required")
}

func TestDynamicDiscordCapabilityReportsMissingChannelOnce(t *testing.T) {
	t.Parallel()
	segments := []capabilities.ResolveSegment{{ID: "segment-1", Body: "A normal update"}}
	account := models.SocialAccount{
		ID: "discord-account", Platform: capabilities.ProviderDiscord,
		CapabilityState: `{"connection_type":"bot"}`,
	}
	resolved := capabilities.Resolve(account.Platform, capabilities.ResolveInput{
		CreationPreset: capabilities.IntentPost,
		Segments:       segments,
	})
	handler := NewCapabilityResolverHandler(nil, nil, platform.NewRegistry(map[string]platform.Adapter{
		"discord:bot": xCapabilityResolverAdapter{result: platform.AccountCapabilityResult{
			Constraints: map[string]any{"text_limit": 1000},
			Options: map[string][]platform.DestinationOption{
				"discord_channels": {{Value: "channel-1", Label: "#updates"}},
			},
		}},
	}, nil), capabilityResolverTokenSource{})
	handler.mergeAccountCapability(t.Context(), account, "en-US", "US", nil, segments, &resolved)

	require.False(t, resolved.Compatible)
	require.Len(t, resolved.Issues, 1)
	require.Equal(t, "setting_required", resolved.Issues[0].Code)
	require.Equal(t, "channel_id", resolved.Issues[0].Field)
}

func capabilityIssueCodes(issues []capabilities.ValidationIssue) []string {
	codes := make([]string, 0, len(issues))
	for _, issue := range issues {
		codes = append(codes, issue.Code)
	}
	return codes
}

func TestCoordinateCapabilityRefreshReportsUnavailableIndependently(t *testing.T) {
	t.Parallel()
	result := coordinateCapabilityRefresh(t.Context(), nil, func(context.Context) (int, error) { return 1, nil })
	require.Equal(t, "unavailable", result.Engagement.Status)
	require.Equal(t, "service_unavailable", result.Engagement.ErrorCode)
	require.Equal(t, "queued", result.Messaging.Status)
}

func TestPublicationValidationAcceptsNoMentionsWhereTheBotCannotMention(t *testing.T) {
	t.Parallel()
	rendition := models.Rendition{ID: "rendition-1", Platform: capabilities.ProviderDiscord}
	result := platform.AccountCapabilityResult{
		AvailableFeatures: map[string]bool{"mention_policy": false, "mention_role_ids": false},
		SettingOptions:    map[string][]string{"mention_policy": {"none"}},
	}

	require.Empty(t, dynamicSettingIssues(rendition, "segment-1", map[string]any{"mention_policy": "none"}, result),
		"mentioning nobody needs no permission")

	issues := dynamicSettingIssues(rendition, "segment-1", map[string]any{"mention_policy": "everyone"}, result)
	require.Len(t, issues, 1, "one setting is one problem")

	issues = dynamicSettingIssues(rendition, "segment-1", map[string]any{"mention_role_ids": []string{"role-1"}}, result)
	require.Len(t, issues, 1)
	require.Contains(t, issues[0].Message, "Mention role")
	require.NotContains(t, issues[0].Message, "mention_role_ids")
}

func TestPublicationValidationFlagsUnavailableDiscordMentionPolicy(t *testing.T) {
	t.Parallel()
	rendition := models.Rendition{ID: "rendition-1", Platform: capabilities.ProviderDiscord}
	result := platform.AccountCapabilityResult{
		SettingOptions: map[string][]string{"mention_policy": {"none", "selected"}},
	}

	issues := dynamicSettingIssues(rendition, "segment-1", map[string]any{"mention_policy": "everyone"}, result)
	require.Len(t, issues, 1)
	require.Equal(t, "setting_option_unavailable", issues[0].Code)
	require.Equal(t, "mention_policy", issues[0].Field)
	require.NotContains(t, issues[0].Message, "mention_policy")
	require.Contains(t, issues[0].Message, "Discord mention setting")

	require.Empty(t, dynamicSettingIssues(rendition, "segment-1", map[string]any{"mention_policy": "selected"}, result))
	require.Empty(t, dynamicSettingIssues(rendition, "segment-1", map[string]any{"mention_policy": "none"}, result))
	require.Empty(t, dynamicSettingIssues(rendition, "segment-1", map[string]any{}, result))
}

func TestDiscordUnavailableMentionSettingsExplainWhatTheBotNeeds(t *testing.T) {
	t.Parallel()
	segments := []capabilities.ResolveSegment{{ID: "segment-1", Body: "A normal update"}}
	settings := map[string]any{"channel_id": "channel-1", "mention_policy": "selected"}
	account := models.SocialAccount{
		ID: "discord-account", Platform: capabilities.ProviderDiscord,
		CapabilityState: `{"connection_type":"bot"}`,
	}
	resolved := capabilities.Resolve(account.Platform, capabilities.ResolveInput{
		CreationPreset: capabilities.IntentPost,
		Segments:       segments,
		Settings:       settings,
	})
	provider := xCapabilityResolverAdapter{result: platform.AccountCapabilityResult{
		Options: map[string][]platform.DestinationOption{
			"discord_channels": {{Value: "channel-1", Label: "#updates"}},
		},
		AvailableFeatures: map[string]bool{"mention_user_ids": false, "mention_role_ids": true, "mention_policy": false},
		FeatureUnavailableReasons: map[string]string{
			"mention_user_ids": "Turn on Server Members Intent.",
			"mention_role_ids": "Make a role mentionable.",
		},
	}}
	handler := NewCapabilityResolverHandler(nil, nil, platform.NewRegistry(map[string]platform.Adapter{
		"discord:bot": provider,
	}, nil), capabilityResolverTokenSource{})
	handler.mergeAccountCapability(t.Context(), account, "en-US", "US", settings, segments, &resolved)

	reasons := map[string]string{}
	for _, setting := range resolved.Settings {
		reasons[setting.Key] = setting.UnavailableReason
	}
	require.Equal(t, "Turn on Server Members Intent.", reasons["mention_user_ids"])
	require.Empty(t, reasons["mention_role_ids"])
	require.Equal(t, "This setting is not available for the connected account.", reasons["mention_policy"])
}
