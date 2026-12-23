package providerlimits

import (
	"fmt"
	"strings"
	"unicode/utf8"
)

const (
	InstagramMaxCollaborators     = 3
	InstagramCarouselMaxItems     = 20
	InstagramCaptionMaxCharacters = 2200
)

// Feed images and carousel items must stay between these width-to-height
// ratios. Stories are exempt. Meta rejects others with code 36003, subcode
// 2207009. Verified 2026-12-23 against Meta's error reference:
// https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/error-codes
const (
	InstagramTallestImage      = "4:5"
	InstagramWidestImage       = "1.91:1"
	instagramTallestImageRatio = 4.0 / 5
	instagramWidestImageRatio  = 1.91
	// Whole pixels cannot always hit a ratio exactly.
	instagramImageRatioSlack = 0.01
)

// InstagramImageTooWide and InstagramImageTooTall report a feed image outside
// the accepted shapes. Unknown dimensions are neither.
func InstagramImageTooWide(width, height int) bool {
	return width > 0 && height > 0 &&
		float64(width)/float64(height) > instagramWidestImageRatio+instagramImageRatioSlack
}

func InstagramImageTooTall(width, height int) bool {
	return width > 0 && height > 0 &&
		float64(width)/float64(height) < instagramTallestImageRatio-instagramImageRatioSlack
}

// InstagramAltTextMaxCharacters is the alt_text maximum Meta documents for
// image containers. Verified 2026-10-31 against Meta's IG User Media
// reference ("Alternative text, up to 1000 character, for an image. Only
// supported on a single image or image media in a carousel. Reels and
// stories are not supported."):
// https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media
const InstagramAltTextMaxCharacters = 1000

// ValidateInstagramAltText checks alt text projected onto an Instagram
// image container. It counts code points, matching the capability
// catalogue's Instagram text counter.
func ValidateInstagramAltText(altText string) error {
	if utf8.RuneCountInString(altText) > InstagramAltTextMaxCharacters {
		return fmt.Errorf("instagram alt text is limited to %d characters", InstagramAltTextMaxCharacters)
	}
	return nil
}

const (
	InstagramTrialReelProfileRequired      = "instagram_trial_reel_profile_required"
	InstagramTrialReelCollaboratorConflict = "instagram_trial_reel_collaborators_conflict"
	InstagramCollaboratorLimitExceeded     = "instagram_collaborator_limit_exceeded"
)

type InstagramSettingsViolation struct {
	Code    string
	Message string
	Field   string
}

// InstagramLoginSettingUnavailable describes direct-login restrictions shared
// by capability admission and delivery. Shopping tags and paid partnership
// labels require Facebook Login. The location picker needs Page search access.
// Verified 2026-10-17 against Meta's Content Publishing guide:
// https://developers.facebook.com/documentation/instagram-platform/content-publishing
func InstagramLoginSettingUnavailable(key string) bool {
	switch key {
	case "location_id", "product_tags", "paid_partnership":
		return true
	default:
		return false
	}
}

// InstagramPaidPartnershipSupported covers the post containers OpenPost
// supports for label-only disclosure. Facebook Login publishing already
// requires instagram_basic. Sponsors are optional.
// https://developers.facebook.com/documentation/instagram-platform/content-publishing#partnership-ads-label
func InstagramPaidPartnershipSupported(profile string) bool {
	return profile == "image_post" || profile == "short_video" || profile == "carousel"
}

// InstagramAIGeneratedSupported covers the parent containers that accept
// is_ai_generated with either login method. See Content Publishing, AI Content:
// https://developers.facebook.com/documentation/instagram-platform/content-publishing
func InstagramAIGeneratedSupported(profile string) bool {
	return profile == "image_post" || profile == "short_video" || profile == "carousel"
}

func InstagramCollaborators(raw string) []string {
	values := strings.FieldsFunc(raw, func(r rune) bool { return r == ',' || r == '\n' })
	clean := make([]string, 0, len(values))
	for _, value := range values {
		if value = strings.TrimSpace(value); value != "" {
			clean = append(clean, value)
		}
	}
	return clean
}

func InstagramOmitsCollaborators(profile string) bool {
	return profile == "story"
}

func ValidateInstagramSettings(profile string, trialReel bool, collaborators []string) []InstagramSettingsViolation {
	violations := []InstagramSettingsViolation{}
	if !InstagramOmitsCollaborators(profile) && len(collaborators) > InstagramMaxCollaborators {
		violations = append(violations, InstagramSettingsViolation{
			Code:    InstagramCollaboratorLimitExceeded,
			Message: "Instagram supports at most 3 collaborators.",
			Field:   "collaborators",
		})
	}
	if !trialReel {
		return violations
	}
	if profile != "short_video" {
		return append(violations, InstagramSettingsViolation{
			Code:    InstagramTrialReelProfileRequired,
			Message: "Instagram Trial Reels require the Reel format.",
			Field:   "is_trial_reel",
		})
	}
	if len(collaborators) > 0 {
		return append(violations, InstagramSettingsViolation{
			Code:    InstagramTrialReelCollaboratorConflict,
			Message: "Instagram Trial Reels cannot include collaborators.",
			Field:   "collaborators",
		})
	}
	return violations
}
