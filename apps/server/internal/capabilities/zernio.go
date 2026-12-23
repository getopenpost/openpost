package capabilities

import (
	"fmt"
	"regexp"
	"slices"
	"strings"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/providerlimits"
	"github.com/openpost/backend/internal/settingx"
)

type zernioTarget struct {
	profile string
	output  string
}

// Keep the intersection of OpenPost profiles and Zernio v2 destinations here.
// A new native format or a new remote network cannot become enabled implicitly.
var zernioTargets = map[string][]zernioTarget{
	ProviderInstagram: {
		{models.ContentProfileImagePost, "instagram.feed"},
		{models.ContentProfileCarousel, "instagram.carousel"},
		{models.ContentProfileStory, "instagram.story"},
		{models.ContentProfileShortVideo, "instagram.reel"},
	},
	ProviderFacebook: {
		{models.ContentProfileShortText, "facebook.post"},
		{models.ContentProfileImagePost, "facebook.photo"},
		{models.ContentProfileCarousel, "facebook.carousel"},
		{models.ContentProfileStory, "facebook.story"},
		{models.ContentProfileShortVideo, "facebook.reel"},
		{models.ContentProfileLongVideo, "facebook.video"},
	},
	ProviderLinkedIn: {
		{models.ContentProfileShortText, "linkedin.post"},
		{models.ContentProfileImagePost, "linkedin.post"},
		{models.ContentProfileCarousel, "linkedin.multi_image"},
		{models.ContentProfileCarousel, "linkedin.document"},
		{models.ContentProfileShortVideo, "linkedin.video"},
		{models.ContentProfileLongVideo, "linkedin.video"},
	},
	ProviderX: {
		{models.ContentProfileShortText, "x.post"},
		{models.ContentProfileImagePost, "x.post"},
		{models.ContentProfileShortVideo, "x.video"},
		{models.ContentProfileLongVideo, "x.video"},
		{models.ContentProfileThread, "x.thread"},
	},
	ProviderThreads: {
		{models.ContentProfileShortText, "threads.post"},
		{models.ContentProfileImagePost, "threads.post"},
		{models.ContentProfileCarousel, "threads.carousel"},
		{models.ContentProfileShortVideo, "threads.video"},
		{models.ContentProfileThread, "threads.thread"},
	},
	ProviderBluesky: {
		{models.ContentProfileShortText, "bluesky.post"},
		{models.ContentProfileImagePost, "bluesky.post"},
		{models.ContentProfileShortVideo, "bluesky.video"},
		{models.ContentProfileThread, "bluesky.thread"},
	},
	ProviderGoogleBusiness: {
		{models.ContentProfileShortText, "googlebusiness.post"},
		{models.ContentProfileImagePost, "googlebusiness.post"},
	},
	ProviderSlack: {
		{models.ContentProfileShortText, "slack.post"},
	},
	ProviderDiscord: {
		{models.ContentProfileShortText, "discord.post"},
		{models.ContentProfileImagePost, "discord.post"},
		{models.ContentProfileShortVideo, "discord.video"},
		{models.ContentProfileLongVideo, "discord.video"},
	},
	ProviderTelegram: {
		{models.ContentProfileShortText, "telegram.post"},
		{models.ContentProfileImagePost, "telegram.post"},
		{models.ContentProfileShortVideo, "telegram.video"},
	},
	ProviderPinterest: {
		{models.ContentProfileImagePost, "pinterest.post"},
		{models.ContentProfileShortVideo, "pinterest.video"},
	},
	ProviderYouTube: {
		{models.ContentProfileLongVideo, "youtube.video"},
		{models.ContentProfileShortVideo, "youtube.short"},
	},
	ProviderTikTok: {
		{models.ContentProfileShortVideo, "tiktok.video"},
		{models.ContentProfileCarousel, "tiktok.photo"},
	},
}

// SupportsZernio includes inbox-only destinations. Only networks with
// a delivery profile can be selected for publication.
func SupportsZernio(provider string) bool {
	return provider == ProviderWhatsApp || len(zernioTargets[provider]) > 0
}

func findZernioNative(provider, profile, output string) (Capability, bool) {
	for _, c := range All() {
		if c.Provider == provider && c.Profile == profile && c.OutputProfile == output {
			return c, true
		}
	}
	return Capability{}, false
}

// Keep canonical output identities, text limits and media validation. Only
// expose controls that the v2 adapter can actually send.
func ZernioCatalog(provider string) []Capability {
	var catalog []Capability
	for _, target := range zernioTargets[provider] {
		c, ok := findZernioNative(provider, target.profile, target.output)
		if !ok {
			continue
		}
		c.RequiresPublicMedia, c.RequiresAppReview = false, false
		c.Media.RequiresPublicURL, c.Media.RequiresHTTPSFetchable = false, false
		c.UnavailableReason, c.Notices, c.Caveats = "", nil, nil
		c.Media, c.MediaShapes = zernioMedia(c)
		c.Settings = zernioSettings(c)
		if provider == ProviderPinterest || provider == ProviderTikTok {
			c.Settings = normalizeSettingDefinitions(c)
		}
		catalog = append(catalog, c)
	}
	return catalog
}

func zernioMedia(c Capability) (MediaConstraint, []string) {
	media := c.Media
	if c.Profile == models.ContentProfileShortText {
		return media, c.MediaShapes
	}
	if c.OutputProfile == "linkedin.document" {
		media.MinCount, media.MaxCount = 1, 1
		media.MaxSizeBytes = zernioLimit(media.MaxSizeBytes, providerlimits.ZernioVideoMaxBytes)
		return media, []string{MediaShapeDocument}
	}
	switch c.Profile {
	case models.ContentProfileThread:
		return zernioThreadMedia(c)
	case models.ContentProfileShortVideo, models.ContentProfileLongVideo:
		return zernioVideoMedia(c)
	case models.ContentProfileStory:
		media.MinCount, media.MaxCount = 1, 1
		media.AllowedMIMEs = []string{"image/jpeg", "image/png", "video/mp4"}
		media.MaxImageSizeBytes = zernioLimit(media.MaxImageSizeBytes, providerlimits.ZernioImageMaxBytes)
		media.MaxSizeBytes = zernioLimit(media.MaxSizeBytes, providerlimits.ZernioVideoMaxBytes)
		media.MaxDurationSeconds = 60
		return media, []string{MediaShapeSingleImage, MediaShapeVideo}
	case models.ContentProfileCarousel:
		if carousel, shapes, ok := zernioMixedCarouselMedia(c); ok {
			return carousel, shapes
		}
	}
	return zernioImageOnlyMedia(c)
}

func zernioThreadMedia(c Capability) (MediaConstraint, []string) {
	// Each post of a thread is a threadItem with its own media.
	media := c.Media
	media.MinCount = 0
	media.MaxImageSizeBytes = zernioLimit(media.MaxImageSizeBytes, providerlimits.ZernioImageMaxBytes)
	media.MaxSizeBytes = zernioLimit(media.MaxSizeBytes, providerlimits.ZernioVideoMaxBytes)
	switch c.Provider {
	case ProviderThreads:
		media.MaxCount = 20
		media.AllowedMIMEs = []string{"image/jpeg", "image/png", "video/mp4"}
		media.MaxDurationSeconds = 300
	case ProviderBluesky:
		media.MaxCount, media.VideoExclusive = 4, true
		media.AllowedMIMEs = append(zernioImageMIMEs(c.Provider), "video/mp4")
		media.MaxSizeBytes = zernioLimit(media.MaxSizeBytes, 50<<20)
		media.MaxDurationSeconds = 60
	default:
		media.MaxCount, media.VideoExclusive = 4, true
		media.AllowedMIMEs = append(zernioImageMIMEs(c.Provider), "video/mp4")
	}
	return media, c.MediaShapes
}

func zernioVideoMedia(c Capability) (MediaConstraint, []string) {
	media := c.Media
	media.MinCount, media.MaxCount = 1, 1
	media.AllowedMIMEs = []string{"video/mp4"}
	media.MaxSizeBytes = zernioLimit(media.MaxSizeBytes, providerlimits.ZernioVideoMaxBytes)
	switch c.OutputProfile {
	case "facebook.reel":
		media.MaxDurationSeconds = 90
	case "bluesky.video":
		media.MaxSizeBytes = zernioLimit(media.MaxSizeBytes, 50<<20)
		media.MaxDurationSeconds = 60
	}
	return media, []string{MediaShapeVideo}
}

func zernioMixedCarouselMedia(c Capability) (MediaConstraint, []string, bool) {
	media := c.Media
	switch c.OutputProfile {
	case "instagram.carousel":
		media.MinCount, media.MaxCount = 2, providerlimits.InstagramCarouselMaxItems
		media.MaxDurationSeconds = 90
	case "threads.carousel":
		media.MinCount, media.MaxCount = 2, 20
		media.MaxDurationSeconds = 300
	default:
		return MediaConstraint{}, nil, false
	}
	media.AllowedMIMEs = []string{"image/jpeg", "image/png", "video/mp4"}
	media.MaxImageSizeBytes = zernioLimit(media.MaxImageSizeBytes, providerlimits.ZernioImageMaxBytes)
	media.MaxSizeBytes = zernioLimit(media.MaxSizeBytes, providerlimits.ZernioVideoMaxBytes)
	return media, []string{MediaShapeMultipleImage, MediaShapeMixedMedia, MediaShapeVideo}, true
}

func zernioImageOnlyMedia(c Capability) (MediaConstraint, []string) {
	// Image-only profiles: image_post, tiktok.photo, facebook.carousel, linkedin.multi_image.
	media := c.Media
	media.AllowedMIMEs = zernioImageMIMEs(c.Provider)
	media.MaxSizeBytes = zernioLimit(media.MaxSizeBytes, providerlimits.ZernioImageMaxBytes)
	if c.Provider == ProviderBluesky {
		media.MaxCount = min(media.MaxCount, 4)
	}
	switch {
	case media.MinCount >= 2:
		return media, []string{MediaShapeMultipleImage}
	case media.MaxCount > 1:
		return media, []string{MediaShapeSingleImage, MediaShapeMultipleImage}
	default:
		return media, []string{MediaShapeSingleImage}
	}
}

func zernioImageMIMEs(provider string) []string {
	switch provider {
	case ProviderLinkedIn:
		return []string{"image/jpeg", "image/png", "image/gif"}
	case ProviderTikTok, ProviderPinterest:
		return []string{"image/jpeg", "image/png", "image/webp"}
	case ProviderX, ProviderBluesky, ProviderDiscord, ProviderTelegram:
		return []string{"image/jpeg", "image/png", "image/webp", "image/gif"}
	default:
		return []string{"image/jpeg", "image/png"}
	}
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
		// Boards come from Zernio's account destinations. Zernio has no board sections.
		keys = []string{"board_id", "alt_text", "pin_title", "destination_link", "is_ai_generated"}
	case ProviderLinkedIn:
		if c.OutputProfile == "linkedin.document" {
			keys = []string{"document_title"}
		}
	case ProviderTikTok:
		return zernioTikTokSettings(c.Profile)
	}
	for _, field := range c.Settings {
		if slices.Contains(keys, field.Key) {
			settings = append(settings, field)
		}
	}
	return settings
}

func zernioTikTokSettings(profile string) []SettingDefinition {
	settings := []SettingDefinition{
		{Key: "privacy_level", Label: "Who can view this post", Type: "select", Required: true, Options: []string{"PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY"}},
		{Key: "comment", Label: "Allow comments", Type: "boolean"},
	}
	if profile == models.ContentProfileCarousel {
		settings = append(settings,
			SettingDefinition{Key: "photo_title", Label: "Photo post title", Type: "text", Constraints: SettingConstraint{MaxLength: providerlimits.TikTokPhotoTitleMaxUTF16}},
			SettingDefinition{Key: "cover_index", Label: "Cover image", Type: "number", Control: "cover_index"},
			SettingDefinition{Key: "auto_add_music", Label: "Auto-add music", Type: "boolean"},
		)
	} else {
		settings = append(settings,
			SettingDefinition{Key: "duet", Label: "Allow Duet", Type: "boolean"},
			SettingDefinition{Key: "stitch", Label: "Allow Stitch", Type: "boolean"},
		)
	}
	settings = append(settings,
		SettingDefinition{Key: "brand_organic_toggle", Label: "Promotes your brand", Type: "boolean"},
		SettingDefinition{Key: "brand_content_toggle", Label: "Paid partnership", Type: "boolean"},
	)
	if profile != models.ContentProfileCarousel {
		settings = append(settings, SettingDefinition{Key: "is_aigc", Label: "AI-generated content", Type: "boolean"})
	}
	return append(settings,
		SettingDefinition{Key: "content_preview_confirmed", Label: "I previewed this post", Type: "boolean", Required: true, PostOnly: true},
		SettingDefinition{Key: "express_consent_given", Label: "I agree to publish this post to TikTok", Type: "boolean", Required: true, PostOnly: true},
	)
}

// Only a thread publishes several destination segments, as one request.
func zernioSegmentCountSupported(profile string, count int) bool {
	return count == 1 || (count > 1 && profile == models.ContentProfileThread)
}

func ResolveZernio(provider string, input ResolveInput) ResolvedCapability {
	resolved := ResolveCatalog(provider, ZernioCatalog(provider), input)
	if (input.DestinationSegmentCount > 1 && !zernioSegmentCountSupported(resolved.Profile, input.DestinationSegmentCount)) ||
		(input.RequestedOutputProfile != "" && input.RequestedOutputProfile != resolved.OutputProfile) {
		resolved.Issues = append(resolved.Issues, unsupportedZernioFormat(provider))
	}
	resolved.Issues = append(resolved.Issues, ZernioSettingsIssues(resolved.Capability, input.Settings)...)
	for _, segment := range input.Segments {
		resolved.Issues = append(resolved.Issues, ZernioSettingsIssues(resolved.Capability, segment.Settings)...)
	}
	for _, segment := range destinationSegments(input.Segments, resolved.SegmentStrategy) {
		resolved.Issues = append(resolved.Issues, zernioTextIssues(resolved.Capability, segment.Body)...)
		resolved.Issues = append(resolved.Issues, zernioMediaIssues(provider, segment.Media)...)
	}
	resolved.Compatible = resolved.Compatible && !hasErrorIssues(resolved.Issues)
	return resolved
}

func unsupportedZernioFormat(provider string) ValidationIssue {
	return validationIssue("unsupported_destination", fmt.Sprintf("OpenPost can't publish this format to this %s account. Choose another one.", ProviderDisplayName(provider)), provider, "", "output_profile")
}

func ValidateZernioSegment(rendition models.Rendition, count int, body, title, description string, media []MediaItem, settings map[string]any) []ValidationIssue {
	c, ok := ZernioCapability(rendition.Platform, rendition.Profile, rendition.OutputProfile)
	if !ok || !zernioSegmentCountSupported(c.Profile, count) {
		return []ValidationIssue{unsupportedZernioFormat(rendition.Platform)}
	}
	issues := validateCapability(c, body, title, description, media, settings)
	issues = append(issues, zernioTextIssues(c, body)...)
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
		issues = append(issues, validationIssue("unsupported_setting", unsupportedSettingMessage(c.Provider, key), c.Provider, c.Profile, key))
	}
	if board := settingx.String(settings, "board_id"); board != "" && !zernioBoardID.MatchString(board) {
		issues = append(issues, validationIssue("invalid_setting", "Choose a Pinterest board this account can publish to.", c.Provider, c.Profile, "board_id"))
	}
	if settingBooleanValue(settings, "brand_content_toggle") && settingx.String(settings, "privacy_level") == "SELF_ONLY" {
		issues = append(issues, validationIssue("invalid_setting", tiktokBrandedContentPrivateReason, c.Provider, c.Profile, "privacy_level"))
	}
	return issues
}

// Zernio does not say whether an X account pays for Premium, so a long post is a
// warning: blocking it would stop the accounts that may publish it.
func zernioTextIssues(c Capability, body string) []ValidationIssue {
	length := providerlimits.TextLength(c.Provider, body)
	if c.Provider != ProviderX || length <= providerlimits.XStandardTextLimit || length > c.TextLimit {
		return nil
	}
	issue := validationIssue("premium_length", fmt.Sprintf("X publishes more than %d characters only for Premium accounts. This post has %s.", providerlimits.XStandardTextLimit, groupThousands(length)), c.Provider, c.Profile, "body")
	issue.Severity = "warning"
	return []ValidationIssue{issue}
}

func zernioMediaIssues(provider string, media []MediaItem) []ValidationIssue {
	if len(media) == 0 {
		return nil
	}
	switch provider {
	case ProviderThreads:
		if len(media) > 10 && slices.ContainsFunc(media, isVideoMediaItem) {
			return []ValidationIssue{validationIssue("invalid_media", "Threads carousels with video support at most 10 items.", provider, "", "media")}
		}
	case ProviderX:
		if len(media) > 1 && slices.ContainsFunc(media, isGIFMediaItem) {
			return []ValidationIssue{validationIssue("gif_exclusive", "A GIF must be the only attachment for X.", provider, "", "media")}
		}
	case ProviderPinterest:
		return zernioMinVideoDurationIssue(provider, media, 4000, "Pinterest videos must be at least 4 seconds long.")
	case ProviderLinkedIn:
		return zernioMinVideoDurationIssue(provider, media, 3000, "LinkedIn videos must be at least 3 seconds long.")
	}
	return nil
}

func zernioMinVideoDurationIssue(provider string, media []MediaItem, minMS int64, message string) []ValidationIssue {
	if len(media) == 1 && media[0].MimeType == "video/mp4" && media[0].DurationMS > 0 && media[0].DurationMS < minMS {
		return []ValidationIssue{validationIssue("invalid_media", message, provider, "", "media")}
	}
	return nil
}

func isVideoMediaItem(item MediaItem) bool {
	return strings.HasPrefix(strings.ToLower(item.MimeType), "video/")
}

func isGIFMediaItem(item MediaItem) bool {
	return strings.EqualFold(strings.TrimSpace(item.MimeType), "image/gif")
}
