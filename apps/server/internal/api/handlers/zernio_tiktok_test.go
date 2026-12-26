package handlers

import (
	"context"
	"errors"
	"testing"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/stretchr/testify/require"
)

func TestZernioTikTokLiveAudience(t *testing.T) {
	a := models.SocialAccount{ID: "connected", Platform: "tiktok", PublishingConnectionID: "pc", PublishingBackend: "zernio", BackendAccountID: "creator"}
	input := capabilities.ResolveInput{
		Intent: capabilities.IntentShortVideo, RequestedOutputProfile: "tiktok.video",
		Segments: []capabilities.ResolveSegment{{
			ID: "first", Body: "Test", Media: []capabilities.MediaItem{{
				MimeType: "video/mp4", Size: 12434, Width: 720, Height: 1280, DurationMS: 5000, AnalysisStatus: "ready",
			}},
		}},
		Settings: map[string]any{"privacy_level": "SELF_ONLY", "content_preview_confirmed": true, "express_consent_given": true},
	}
	calls := 0
	var lookup ConnectionCapabilityResolver = func(_ context.Context, account models.SocialAccount, in platform.AccountCapabilityInput) (platform.AccountCapabilityResult, error) {
		calls++
		require.Equal(t, a.ID, account.ID)
		require.Equal(t, "tiktok.video", in.OutputProfile)
		return platform.AccountCapabilityResult{SettingOptions: map[string][]string{"privacy_level": {"PUBLIC_TO_EVERYONE"}}}, nil
	}
	resolver := NewCapabilityResolverHandler(nil, nil, nil, nil)
	resolver.ConnectionCapabilities = lookup
	resolve := func(t *testing.T) capabilities.ResolvedCapability {
		r, _, err := resolver.resolveAccountCapability(t.Context(), a, "", "", input)
		require.NoError(t, err)
		return r
	}
	t.Run("composer", func(t *testing.T) {
		for range 2 {
			r := resolve(t)
			for _, s := range r.Settings {
				if s.Key == "privacy_level" {
					require.Equal(t, []string{"PUBLIC_TO_EVERYONE"}, s.Options)
					require.Nil(t, s.Default)
				}
			}
			require.False(t, r.Compatible)
			require.Equal(t, "SELF_ONLY", input.Settings["privacy_level"])
		}
		require.Equal(t, 1, calls)
		input.Settings["privacy_level"] = "PUBLIC_TO_EVERYONE"
		require.True(t, resolve(t).Compatible)
		input.Settings["privacy_level"] = "SELF_ONLY"
	})
	t.Run("saved post", func(t *testing.T) {
		h := PublicationHandler{ConnectionCapabilities: lookup}
		snap := publicationValidationSnapshot{destinations: []validationDestination{{
			account: a, rendition: models.Rendition{Platform: "tiktok", Profile: "short_video", OutputProfile: "tiktok.video"},
			settings: input.Settings, segments: []RenditionSegmentResponse{{ID: "first", Settings: input.Settings}},
		}}}
		issues := h.validateDynamicPublicationCapabilities(t.Context(), snap)
		require.Len(t, issues, 1)
		require.Equal(t, "privacy_level", issues[0].Field)
		require.Equal(t, "setting_option_unavailable", issues[0].Code)
		snap.destinations[0].segments[0].Settings = map[string]any{"privacy_level": "PUBLIC_TO_EVERYONE"}
		require.Empty(t, h.validateDynamicPublicationCapabilities(t.Context(), snap))
	})
	t.Run("lookup failure", func(t *testing.T) {
		resolver.ConnectionCapabilities = func(context.Context, models.SocialAccount, platform.AccountCapabilityInput) (platform.AccountCapabilityResult, error) {
			return platform.AccountCapabilityResult{}, errors.New("upstream")
		}
		a.BackendAccountID = "reconnected"
		r := resolve(t)
		require.False(t, r.Compatible)
		require.NotEmpty(t, r.UnavailableReason)
		for _, s := range r.Settings {
			if s.Key == "privacy_level" {
				require.Empty(t, s.Options)
				require.Equal(t, r.UnavailableReason, s.UnavailableReason)
			}
		}
	})
}
