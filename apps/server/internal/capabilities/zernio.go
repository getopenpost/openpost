package capabilities

import (
	"regexp"
	"slices"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/providerlimits"
	"github.com/openpost/backend/internal/settingx"
)

// Keep the intersection of OpenPost profiles and Zernio v2 destinations here.
// A new native format or a new remote network cannot become enabled implicitly.
var zernioProfiles = map[string][]string{
	ProviderInstagram:      {models.ContentProfileImagePost},
	ProviderFacebook:       {models.ContentProfileShortText, models.ContentProfileImagePost},
	ProviderLinkedIn:       {models.ContentProfileShortText, models.ContentProfileImagePost},
	ProviderX:              {models.ContentProfileShortText, models.ContentProfileImagePost},
	ProviderThreads:        {models.ContentProfileShortText, models.ContentProfileImagePost},
	ProviderBluesky:        {models.ContentProfileShortText, models.ContentProfileImagePost},
	ProviderGoogleBusiness: {models.ContentProfileShortText, models.ContentProfileImagePost},
	ProviderSlack:          {models.ContentProfileShortText},
	ProviderSnapchat:       {models.ContentProfileImagePost, models.ContentProfileShortVideo},
	ProviderDiscord:        {models.ContentProfileShortText, models.ContentProfileImagePost},
	ProviderTelegram:       {models.ContentProfileShortText, models.ContentProfileImagePost},
	ProviderPinterest:      {models.ContentProfileImagePost},
	ProviderYouTube:        {models.ContentProfileLongVideo, models.ContentProfileShortVideo},
	ProviderTikTok:         {models.ContentProfileShortVideo},
}

// SupportsZernio includes inbox-only destinations. Only networks with
// a delivery profile can be selected for publication.
func SupportsZernio(provider string) bool {
	return provider == ProviderWhatsApp || len(zernioProfiles[provider]) > 0
}

// Keep canonical output identities, text limits and media validation. Only
// expose controls that the v2 adapter can actually send.
func ZernioCatalog(provider string) []Capability {
	var catalog []Capability
	for _, profile := range zernioProfiles[provider] {
		c, ok := Find(provider, profile)
		if !ok {
			continue
		}
		c.RequiresPublicMedia, c.RequiresAppReview = false, false
		c.Media.RequiresPublicURL, c.Media.RequiresHTTPSFetchable = false, false
		c.UnavailableReason, c.Notices, c.Caveats = "", nil, nil
		if profile == models.ContentProfileImagePost {
			c.Media.MinCount, c.Media.MaxCount = 1, 1
			c.MediaShapes = []string{MediaShapeSingleImage}
			c.Media.AllowedMIMEs = []string{"image/jpeg", "image/png"}
			c.Media.MaxSizeBytes = zernioLimit(c.Media.MaxSizeBytes, providerlimits.ZernioImageMaxBytes)
		} else if profile != models.ContentProfileShortText {
			c.Media.MinCount, c.Media.MaxCount = 1, 1
			c.Media.AllowedMIMEs = []string{"video/mp4"}
			c.Media.MaxSizeBytes = zernioLimit(c.Media.MaxSizeBytes, providerlimits.ZernioVideoMaxBytes)
		}
		c.Settings = zernioSettings(c)
		if provider == ProviderPinterest || provider == ProviderTikTok {
			c.Settings = normalizeSettingDefinitions(c)
		}
		catalog = append(catalog, c)
	}
	return catalog
}

func zernioLimit(native, maximum int64) int64 {
	if native == 0 {
		return maximum
	}
	return min(native, maximum)
}

func ZernioCapability(provider, profile, output string) (Capability, bool) {
	for _, c := range ZernioCatalog(provider) {
		if c.Profile == profile && c.OutputProfile == output {
			return c, true
		}
	}
	return Capability{}, false
}

func zernioSettings(c Capability) []SettingDefinition {
	keys := []string{"alt_text"}
	var settings []SettingDefinition
	switch c.Provider {
	case ProviderYouTube:
		keys = []string{"title", "description", "privacy", "self_declared_made_for_kids", "contains_synthetic_media", "notify_subscribers"}
	case ProviderPinterest:
		settings = append(settings, SettingDefinition{Key: "board_id", Label: "Pinterest board ID", Type: "text", Required: true, Help: "Enter the numeric ID of the board this account can publish to."})
		keys = []string{"alt_text", "pin_title", "destination_link", "is_ai_generated"}
	case ProviderTikTok:
		return zernioTikTokSettings()
	}
	for _, field := range c.Settings {
		if slices.Contains(keys, field.Key) {
			settings = append(settings, field)
		}
	}
	return settings
}

func zernioTikTokSettings() []SettingDefinition {
	return []SettingDefinition{
		{Key: "privacy_level", Label: "Who can view this post", Type: "select", Required: true, Options: []string{"PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY"}},
		{Key: "comment", Label: "Allow comments", Type: "boolean"},
		{Key: "duet", Label: "Allow Duet", Type: "boolean"},
		{Key: "stitch", Label: "Allow Stitch", Type: "boolean"},
		{Key: "brand_organic_toggle", Label: "Promotes your brand", Type: "boolean"},
		{Key: "brand_content_toggle", Label: "Paid partnership", Type: "boolean"},
		{Key: "is_aigc", Label: "AI-generated content", Type: "boolean"},
		{Key: "content_preview_confirmed", Label: "I previewed this video", Type: "boolean", Required: true, PostOnly: true},
		{Key: "express_consent_given", Label: "I agree to publish this video to TikTok", Type: "boolean", Required: true, PostOnly: true},
	}
}

func ResolveZernio(provider string, input ResolveInput) ResolvedCapability {
	resolved := ResolveCatalog(provider, ZernioCatalog(provider), input)
	if input.DestinationSegmentCount > 1 || (input.RequestedOutputProfile != "" && input.RequestedOutputProfile != resolved.OutputProfile) {
		resolved.Issues = append(resolved.Issues, unsupportedZernioFormat(provider))
	}
	resolved.Issues = append(resolved.Issues, ZernioSettingsIssues(resolved.Capability, input.Settings)...)
	for _, segment := range input.Segments {
		resolved.Issues = append(resolved.Issues, ZernioSettingsIssues(resolved.Capability, segment.Settings)...)
		resolved.Issues = append(resolved.Issues, zernioMediaIssues(provider, segment.Media)...)
	}
	resolved.Compatible = resolved.Compatible && !hasErrorIssues(resolved.Issues)
	return resolved
}

func unsupportedZernioFormat(provider string) ValidationIssue {
	return validationIssue("unsupported_destination", "This format is unavailable through Zernio.", provider, "", "output_profile")
}

func ValidateZernioSegment(rendition models.Rendition, count int, body, title, description string, media []MediaItem, settings map[string]any) []ValidationIssue {
	c, ok := ZernioCapability(rendition.Platform, rendition.Profile, rendition.OutputProfile)
	if count != 1 || !ok {
		return []ValidationIssue{unsupportedZernioFormat(rendition.Platform)}
	}
	issues := validateCapability(c, body, title, description, media, settings)
	issues = append(issues, zernioMediaIssues(c.Provider, media)...)
	return append(issues, ZernioSettingsIssues(c, settings)...)
}

var zernioBoardID = regexp.MustCompile("^[0-9]{1,32}$")

// Check the original settings before normalization can discard native-only
// controls. In particular a saved native preset must not change the audience.
func ZernioSettingsIssues(c Capability, settings map[string]any) []ValidationIssue {
	var issues []ValidationIssue
	for key, value := range settings {
		if value == nil || key == "attachment_requirement" || (key == "text_card" && value == "off") {
			continue
		}
		if c.Provider == ProviderTikTok && (key == "content_preview_confirmed" || key == "express_consent_given") && value != true {
			issues = append(issues, validationIssue("invalid_setting", "Confirm this choice before publishing to TikTok.", c.Provider, c.Profile, key))
			continue
		}
		if slices.ContainsFunc(c.Settings, func(f SettingDefinition) bool { return f.Key == key }) {
			continue
		}
		issues = append(issues, validationIssue("unsupported_setting", "This setting is unavailable through Zernio.", c.Provider, c.Profile, key))
	}
	if board := settingx.String(settings, "board_id"); board != "" && !zernioBoardID.MatchString(board) {
		issues = append(issues, validationIssue("invalid_setting", "Enter a numeric Pinterest board ID.", c.Provider, c.Profile, "board_id"))
	}
	if settingBooleanValue(settings, "brand_content_toggle") && settingx.String(settings, "privacy_level") == "SELF_ONLY" {
		issues = append(issues, validationIssue("invalid_setting", tiktokBrandedContentPrivateReason, c.Provider, c.Profile, "privacy_level"))
	}
	return issues
}

func zernioMediaIssues(provider string, media []MediaItem) []ValidationIssue {
	if provider != ProviderSnapchat || len(media) != 1 {
		return nil
	}
	item := media[0]
	if item.Width <= 0 || item.Height <= 0 || int64(item.Width)*16 != int64(item.Height)*9 {
		return []ValidationIssue{validationIssue("invalid_media", "Snapchat needs a vertical 9:16 photo or video.", provider, "", "media")}
	}
	if item.MimeType == "video/mp4" && (item.DurationMS < 5000 || item.DurationMS > 60000) {
		return []ValidationIssue{validationIssue("invalid_media", "Snapchat videos must be 5 to 60 seconds long.", provider, "", "media")}
	}
	return nil
}
