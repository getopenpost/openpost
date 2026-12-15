package zernio

import (
	"context"
	"slices"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
)

type tiktokLimits struct {
	audiences       []string
	maxVideoSeconds int64
	unavailable     platform.TikTokPublishError
}

func (p *publisher) ResolveAccountPublishingCapabilities(ctx context.Context, _ string, input platform.AccountCapabilityInput) (platform.AccountCapabilityResult, error) {
	if p.network != capabilities.ProviderTikTok {
		return platform.AccountCapabilityResult{}, nil
	}
	limits, err := p.tiktokLimits(ctx, input.OutputProfile)
	if err != nil {
		p.checkAuthorization(ctx, err)
		return platform.AccountCapabilityResult{}, err
	}
	result := platform.AccountCapabilityResult{
		Revision:       "zernio-tiktok-limits-v1",
		SettingOptions: map[string][]string{"privacy_level": limits.audiences},
	}
	if limits.unavailable != "" {
		result.UnavailableReason = limits.unavailable.Error()
	} else if limits.maxVideoSeconds > 0 {
		result.Constraints = map[string]any{"max_video_duration_seconds": limits.maxVideoSeconds}
	}
	return result, nil
}

// The composer and the final pre-upload check must use the same media-specific
// limits. Never substitute a different audience for a saved selection.
func (p *publisher) tiktokLimits(ctx context.Context, output string) (tiktokLimits, error) {
	if !identifier.MatchString(p.destination) {
		return tiktokLimits{}, errUnsupported
	}
	var mediaType, profile string
	switch output {
	case "tiktok.photo":
		mediaType, profile = "photo", models.ContentProfileCarousel
	case "tiktok.video":
		mediaType, profile = "video", models.ContentProfileShortVideo
	default:
		return tiktokLimits{}, errUnsupported
	}
	var response struct {
		Platform      string
		CanPostMore   bool
		PrivacyLevels []tiktokAudienceOption
		PostingLimits struct{ MaxVideoDurationSec int64 }
	}
	if err := p.client.get(ctx, p.key, "/accounts/"+p.destination+"/publishing-limits?mediaType="+mediaType, &response); err != nil {
		return tiktokLimits{}, err
	}
	if response.Platform != capabilities.ProviderTikTok || !response.CanPostMore {
		return tiktokLimits{unavailable: platform.TikTokPostingUnavailable}, nil
	}
	var limits tiktokLimits
	catalog, ok := capabilities.ZernioCapability(capabilities.ProviderTikTok, profile, output)
	if !ok {
		return tiktokLimits{}, errUnsupported
	}
	limits.audiences = allowedTikTokAudiences(catalog, response.PrivacyLevels)
	if len(limits.audiences) == 0 {
		return tiktokLimits{unavailable: platform.TikTokPostingUnavailable}, nil
	}
	if mediaType == "video" {
		limits.maxVideoSeconds = response.PostingLimits.MaxVideoDurationSec
		if maximum := catalog.Media.MaxDurationSeconds; maximum > 0 {
			limits.maxVideoSeconds = min(limits.maxVideoSeconds, int64(maximum))
		}
		if limits.maxVideoSeconds <= 0 {
			return tiktokLimits{unavailable: platform.TikTokVideoDurationUnavailable}, nil
		}
	}
	return limits, nil
}

type tiktokAudienceOption struct{ Value string }

func allowedTikTokAudiences(catalog capabilities.Capability, live []tiktokAudienceOption) []string {
	var allowed []string
	for _, setting := range catalog.Settings {
		if setting.Key != "privacy_level" {
			continue
		}
		for _, value := range setting.Options {
			if slices.Contains(live, tiktokAudienceOption{Value: value}) {
				allowed = append(allowed, value)
			}
		}
	}
	return allowed
}
