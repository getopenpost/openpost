package capabilities

import (
	"strconv"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/providerlimits"
)

// TikTok's Direct Post audit checks the composer against the "Required UX
// Implementation in Your App" section of the Content Sharing Guidelines:
// https://developers.tiktok.com/doc/content-sharing-guidelines
// The disclosure, privacy and declaration rules below follow that section.
// Upload (inbox) mode leaves the final choices to the TikTok app, so every
// rule here applies to Direct Post only.

const (
	tiktokVideoNoun = "video"
	tiktokPhotoNoun = "photo"

	tiktokSelfOnly = "SELF_ONLY"

	tiktokBrandedContentPrivateReason = "Branded content visibility cannot be set to private."
	tiktokDisclosureChoiceRequired    = "You need to indicate if your content promotes yourself, a third party, or both."

	tiktokMusicUsageURL     = "https://www.tiktok.com/legal/page/global/music-usage-confirmation/en"
	tiktokBrandedContentURL = "https://www.tiktok.com/legal/page/global/bc-policy/en"
)

func tiktokDirectPost() []SettingCondition {
	return []SettingCondition{{Key: "content_posting_method", Operator: "equals", Value: "DIRECT_POST"}}
}

// tiktokSettings is shared by the video and photo formats. Social Set defaults
// keep only settings that are identical across a provider's formats, so the
// wording here must not name the media type.
func tiktokSettings() []SettingDefinition {
	directPost := tiktokDirectPost()
	disclosureChild := func(key, label, help string) SettingDefinition {
		return SettingDefinition{
			Key: key, Label: label, Type: "boolean", Parent: "commercial_content", Help: help,
			// The parent counts as on while a child is on, so posts saved
			// before commercial_content existed keep their disclosure.
			Dependencies: directPost,
		}
	}
	yourBrand := disclosureChild("brand_organic_toggle", "Your brand",
		"You are promoting yourself or your own business. This content will be classified as Brand Organic.")
	brandedContent := disclosureChild("brand_content_toggle", "Branded content",
		"You are promoting another brand or a third party. This content will be classified as Branded Content.")
	brandedContent.DisabledWhen = []SettingCondition{{Key: "privacy_level", Operator: "equals", Value: tiktokSelfOnly}}
	brandedContent.DisabledReason = tiktokBrandedContentPrivateReason

	return []SettingDefinition{
		{Key: "content_posting_method", Label: "Posting method", Type: "select", Required: true, Default: "DIRECT_POST", Options: []string{"DIRECT_POST", "UPLOAD"}},
		{
			Key: "privacy_level", Label: "Who can view this post", Type: "select", Control: "remote_picker", Required: true, RequiredPolicy: "when_available",
			OptionsSource: "tiktok_privacy_levels", Help: "Choose from the options TikTok offers this account.", Dependencies: directPost,
			OptionRules: []SettingOptionRule{{
				Value:        tiktokSelfOnly,
				DisabledWhen: []SettingCondition{{Key: "brand_content_toggle", Operator: "equals", Value: true}},
				Reason:       tiktokBrandedContentPrivateReason,
			}},
		},
		{Key: "duet", Label: "Allow Duet", Type: "boolean", MediaShapes: []string{MediaShapeVideo}, Dependencies: directPost},
		{Key: "stitch", Label: "Allow Stitch", Type: "boolean", MediaShapes: []string{MediaShapeVideo}, Dependencies: directPost},
		{Key: "comment", Label: "Allow comments", Type: "boolean", Dependencies: directPost},
		{Key: "photo_title", Label: "Photo post title", Type: "text", MediaShapes: []string{MediaShapeSingleImage, MediaShapeMultipleImage}, Constraints: SettingConstraint{MaxLength: providerlimits.TikTokPhotoTitleMaxUTF16}},
		{Key: "cover_index", Label: "Cover image", Type: "number", Control: "cover_index", MediaShapes: []string{MediaShapeSingleImage, MediaShapeMultipleImage}},
		{Key: "auto_add_music", Label: "Auto-add music", Type: "boolean", MediaShapes: []string{MediaShapeSingleImage, MediaShapeMultipleImage}, Dependencies: directPost},
		{
			Key: "commercial_content", Label: "Disclose commercial content", Type: "boolean", Dependencies: directPost,
			Help:                 "Turn on to disclose that this content promotes goods or services in exchange for something of value. It could promote yourself, a third party, or both.",
			RequiresAnyOf:        []string{"brand_organic_toggle", "brand_content_toggle"},
			RequiresAnyOfMessage: tiktokDisclosureChoiceRequired,
		},
		yourBrand,
		brandedContent,
		{Key: "is_aigc", Label: "AI-generated content", Type: "boolean", MediaShapes: []string{MediaShapeVideo}, Dependencies: directPost},
		{Key: "cover_timestamp_ms", Label: "Cover frame", Type: "number", Control: "cover_frame", MediaShapes: []string{MediaShapeVideo}, Dependencies: directPost},
	}
}

func tiktokNotices(noun string) []SettingNotice {
	directPost := tiktokDirectPost()
	brandedOn := SettingCondition{Key: "brand_content_toggle", Operator: "equals", Value: true}
	brandedOff := SettingCondition{Key: "brand_content_toggle", Operator: "not_equals", Value: true}
	musicUsage := NoticeLink{Label: "Music Usage Confirmation", URL: tiktokMusicUsageURL}
	return []SettingNotice{
		{
			Key: "tiktok_label_promotional", Placement: NoticePlacementSetting, After: "brand_content_toggle",
			Text:         "Your " + noun + " will be labeled as \"Promotional content\".",
			Dependencies: append(tiktokDirectPost(), SettingCondition{Key: "brand_organic_toggle", Operator: "equals", Value: true}, brandedOff),
		},
		{
			Key: "tiktok_label_paid_partnership", Placement: NoticePlacementSetting, After: "brand_content_toggle",
			Text:         "Your " + noun + " will be labeled as \"Paid partnership\".",
			Dependencies: append(tiktokDirectPost(), brandedOn),
		},
		{
			Key: "tiktok_music_usage", Placement: NoticePlacementPublish,
			Text:         "By posting, you agree to TikTok's Music Usage Confirmation.",
			Dependencies: append(tiktokDirectPost(), brandedOff),
			Links:        []NoticeLink{musicUsage},
		},
		{
			Key: "tiktok_branded_content_policy", Placement: NoticePlacementPublish,
			Text:         "By posting, you agree to TikTok's Branded Content Policy and Music Usage Confirmation.",
			Dependencies: append(tiktokDirectPost(), brandedOn),
			Links:        []NoticeLink{{Label: "Branded Content Policy", URL: tiktokBrandedContentURL}, musicUsage},
		},
		{
			Key: "tiktok_processing", Placement: NoticePlacementPublished,
			Text:         "TikTok can take a few minutes to process your " + noun + " before it appears on your profile.",
			Dependencies: directPost,
		},
	}
}

// tiktokLegacySettingSupported accepts keys that older posts still store.
// music_usage_confirmed was a required checkbox before the publish
// declaration replaced it; it never reached TikTok.
func tiktokLegacySettingSupported(key string) bool {
	return key == "music_usage_confirmed"
}

func validateTikTokSettings(profile string, mediaCount int, settings map[string]any) []ValidationIssue {
	if profile != models.ContentProfileCarousel || settingsValue(settings, "cover_index") == "" {
		return nil
	}
	index, err := strconv.Atoi(settingsValue(settings, "cover_index"))
	if err == nil && index >= 0 && index < mediaCount {
		return nil
	}
	return []ValidationIssue{{
		Severity: "error",
		Code:     "tiktok_cover_index_invalid",
		Message:  "TikTok cover image must select one of the attached photos.",
		Provider: ProviderTikTok,
		Profile:  profile,
		Field:    "cover_index",
	}}
}
