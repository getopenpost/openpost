package capabilities

import (
	"encoding/json"
	"fmt"
	"maps"
	"math"
	"net/url"
	"reflect"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/openpost/backend/internal/textutil"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/providerlimits"
	"github.com/openpost/backend/internal/settingx"
	"github.com/openpost/backend/internal/textcards"
)

const (
	ProviderBluesky        = "bluesky"
	ProviderDevNull        = "devnull"
	ProviderSlack          = "slack"
	ProviderWhatsApp       = "whatsapp"
	ProviderDiscord        = "discord"
	ProviderFacebook       = "facebook"
	ProviderGoogleBusiness = "googlebusiness"
	ProviderInstagram      = "instagram"
	ProviderLinkedIn       = "linkedin"
	ProviderMastodon       = "mastodon"
	ProviderPixelfed       = "pixelfed"
	ProviderPeerTube       = "peertube"
	ProviderLemmy          = "lemmy"
	ProviderPieFed         = "piefed"
	ProviderSnapchat       = "snapchat"
	ProviderPinterest      = "pinterest"
	ProviderTelegram       = "telegram"
	ProviderThreads        = "threads"
	ProviderTikTok         = "tiktok"
	ProviderX              = "x"
	ProviderYouTube        = "youtube"

	capabilityRevision   = "2026-09-26.1"
	xMinVideoAspectRatio = "1:3"
	xMaxVideoAspectRatio = "3:1"
	blueskyImageMaxBytes = providerlimits.BlueskyImageMaxBytes
)

type Profile struct {
	Key         string `json:"key"`
	Name        string `json:"name"`
	Description string `json:"description"`
}

const (
	IntentPost       = models.PublishingIntentPost
	IntentThread     = models.PublishingIntentThread
	IntentStory      = models.PublishingIntentStory
	IntentShortVideo = models.PublishingIntentShortVideo
	IntentVideo      = models.PublishingIntentVideo

	MediaShapeText          = "text"
	MediaShapeLink          = "link"
	MediaShapeSingleImage   = "single_image"
	MediaShapeMultipleImage = "multiple_images"
	MediaShapeMixedMedia    = "mixed_media"
	MediaShapeDocument      = "document"
	MediaShapeVideo         = "video"

	SettingScopeDestination = "destination"
	SettingScopeSegment     = "segment"
	SettingScopeMediaItem   = "media_item"
)

type SettingConstraint struct {
	Minimum       *float64 `json:"minimum,omitempty"`
	Maximum       *float64 `json:"maximum,omitempty"`
	MinItems      int      `json:"min_items,omitempty"`
	MaxItems      int      `json:"max_items,omitempty"`
	MinLength     int      `json:"min_length,omitempty"`
	MaxLength     int      `json:"max_length,omitempty"`
	Pattern       string   `json:"pattern,omitempty"`
	Accept        []string `json:"accept,omitempty"`
	UniqueItems   bool     `json:"unique_items,omitempty"`
	LocalDateTime bool     `json:"local_date_time,omitempty"`
	DateTime      bool     `json:"date_time,omitempty" doc:"Value must be an RFC 3339 timestamp with a timezone"`
}

type TextConstraint struct {
	Required             bool `json:"required"`
	MinLength            int  `json:"min_length,omitempty"`
	MaxLength            int  `json:"max_length,omitempty"`
	RecommendedMaxLength int  `json:"recommended_max_length,omitempty"`
}

type ContentConstraint struct {
	Body        TextConstraint `json:"body"`
	Title       TextConstraint `json:"title"`
	Description TextConstraint `json:"description"`
	AltText     TextConstraint `json:"alt_text"`
}

type SettingCondition struct {
	Key      string `json:"key"`
	Operator string `json:"operator" enum:"equals,not_equals,present,absent,in"`
	Value    any    `json:"value,omitempty"`
}

// SettingDefinition describes the meaning and placement of a provider option.
// Type and Label remain compatibility mirrors for clients that predate the
// semantic setting contract.
type SettingDefinition struct {
	Key                string             `json:"key"`
	MessageKey         string             `json:"message_key"`
	Label              string             `json:"label"`
	Group              string             `json:"group" enum:"content,conversation,distribution,disclosure,media_accessibility"`
	Control            string             `json:"control"`
	Type               string             `json:"type"`
	Scope              string             `json:"scope" enum:"destination,segment,media_item"`
	Intents            []string           `json:"intents,omitempty"`
	OutputProfiles     []string           `json:"output_profiles,omitempty"`
	MediaShapes        []string           `json:"media_shapes,omitempty"`
	Required           bool               `json:"required"`
	PostOnly           bool               `json:"post_only,omitempty" doc:"Choose this setting on each post, never in reusable Social Set defaults"`
	RequiredPolicy     string             `json:"required_policy,omitempty" enum:"never,always,when_available"`
	Default            any                `json:"default,omitempty"`
	Constraints        SettingConstraint  `json:"constraints,omitempty"`
	Dependencies       []SettingCondition `json:"dependencies,omitempty"`
	Conflicts          []SettingCondition `json:"conflicts,omitempty"`
	Options            []string           `json:"options,omitempty"`
	OptionsSource      string             `json:"options_source,omitempty"`
	Capability         string             `json:"capability,omitempty"`
	AccessRequirements []string           `json:"access_requirements,omitempty"`
	UnavailableReason  string             `json:"unavailable_reason,omitempty"`
	Help               string             `json:"help,omitempty"`
	// Legacy settings stay in the API for existing posts and integrations.
	// Apps show them only while a saved value differs from the default.
	Legacy bool `json:"legacy,omitempty" doc:"Kept for API compatibility; apps show it only while a saved value differs from its default"`
	// Parent nests this boolean under another boolean toggle. The parent
	// counts as on while any child is on, so values saved before the parent
	// existed keep working. Clients show children while the parent is on and
	// clear them when it is turned off. Validation does not depend on it.
	Parent string `json:"parent,omitempty" doc:"Boolean setting this option is nested under. The parent counts as on while any child is on"`
	// DisabledWhen blocks turning this setting on while any condition matches.
	DisabledWhen   []SettingCondition `json:"disabled_when,omitempty" doc:"This setting cannot be turned on while any of these conditions match"`
	DisabledReason string             `json:"disabled_reason,omitempty" doc:"Why the setting is disabled while a disabled_when condition matches"`
	// OptionRules disable individual choices of a select setting, including
	// choices supplied by an options source.
	OptionRules []SettingOptionRule `json:"option_rules,omitempty" doc:"Choices that cannot be selected while their conditions match"`
	// RequiresAnyOf requires at least one of the listed boolean settings to be
	// on while this boolean setting is on.
	RequiresAnyOf        []string `json:"requires_any_of,omitempty" doc:"While this boolean setting is on, at least one of these boolean settings must be on"`
	RequiresAnyOfMessage string   `json:"requires_any_of_message,omitempty" doc:"Shown while requires_any_of is not satisfied"`
}

// SettingOptionRule disables one choice of a select setting while any of its
// conditions match.
type SettingOptionRule struct {
	Value        string             `json:"value"`
	DisabledWhen []SettingCondition `json:"disabled_when"`
	Reason       string             `json:"reason"`
}

// SettingNotice is provider copy that clients show verbatim. Placement decides
// where: next to a setting, beside the publish action, or after a successful
// publish. All dependencies must match for the notice to show.
type SettingNotice struct {
	Key          string             `json:"key"`
	Text         string             `json:"text"`
	Placement    string             `json:"placement" enum:"setting,publish,published"`
	After        string             `json:"after,omitempty" doc:"For setting notices, the setting key the notice follows"`
	Dependencies []SettingCondition `json:"dependencies,omitempty"`
	Links        []NoticeLink       `json:"links,omitempty" doc:"Phrases in text that link to a provider page"`
}

// NoticeLink turns the first occurrence of Label in a notice's text into a
// link to URL.
type NoticeLink struct {
	Label string `json:"label"`
	URL   string `json:"url"`
}

const (
	NoticePlacementSetting   = "setting"
	NoticePlacementPublish   = "publish"
	NoticePlacementPublished = "published"
)

type MediaConstraint struct {
	MaxPixels              int64    `json:"max_pixels,omitempty" doc:"Maximum total decoded image pixels, width times height"`
	VideoExclusive         bool     `json:"video_exclusive,omitempty" doc:"A video must be the only attachment in a segment"`
	MinCount               int      `json:"min_count"`
	MaxCount               int      `json:"max_count"`
	AllowedMIMEs           []string `json:"allowed_mimes"`
	AspectRatios           []string `json:"aspect_ratios,omitempty"`
	MinVideoAspectRatio    string   `json:"min_video_aspect_ratio,omitempty"`
	MaxVideoAspectRatio    string   `json:"max_video_aspect_ratio,omitempty"`
	MaxDurationSeconds     int      `json:"max_duration_seconds,omitempty"`
	MaxSizeBytes           int64    `json:"max_size_bytes,omitempty"`
	MaxImageSizeBytes      int64    `json:"max_image_size_bytes,omitempty"`
	MinWidth               int      `json:"min_width,omitempty"`
	MaxWidth               int      `json:"max_width,omitempty"`
	MinHeight              int      `json:"min_height,omitempty"`
	MaxHeight              int      `json:"max_height,omitempty"`
	MaxShortSide           int      `json:"max_short_side,omitempty" doc:"Maximum image dimension on its shorter side"`
	AllowedVideoCodecs     []string `json:"allowed_video_codecs,omitempty"`
	AllowedAudioCodecs     []string `json:"allowed_audio_codecs,omitempty"`
	MaxFrameRate           float64  `json:"max_frame_rate,omitempty"`
	AudioPolicy            string   `json:"audio_policy,omitempty" enum:"optional,required,forbidden"`
	RequiresPublicURL      bool     `json:"requires_public_url"`
	RequiresHTTPSFetchable bool     `json:"requires_https_fetchable"`
}

type Capability struct {
	Provider             string              `json:"provider"`
	Profile              string              `json:"profile"`
	OutputProfile        string              `json:"output_profile"`
	Intents              []string            `json:"intents"`
	MediaShapes          []string            `json:"media_shapes"`
	Label                string              `json:"label"`
	ValidationCategories []string            `json:"validation_categories,omitempty"`
	TextLimit            int                 `json:"text_limit,omitempty"`
	TitleRequired        bool                `json:"title_required,omitempty"`
	DescriptionRequired  bool                `json:"description_required,omitempty"`
	NativeScheduling     bool                `json:"native_scheduling"`
	OpenPostQueued       bool                `json:"openpost_queued"`
	RequiresAppReview    bool                `json:"requires_app_review"`
	RequiresPublicMedia  bool                `json:"requires_public_media"`
	Media                MediaConstraint     `json:"media"`
	Content              ContentConstraint   `json:"content"`
	Settings             []SettingDefinition `json:"settings,omitempty"`
	Notices              []SettingNotice     `json:"notices,omitempty"`
	Caveats              []string            `json:"caveats,omitempty"`
	Metadata             map[string]string   `json:"metadata,omitempty"`
	CapabilityRevision   string              `json:"capability_revision"`
	ExpiresAt            string              `json:"expires_at,omitempty"`
	UnavailableReason    string              `json:"unavailable_reason,omitempty"`
}

type MediaItem struct {
	ID              string
	MimeType        string
	Size            int64
	Width           int
	Height          int
	DurationMS      int64
	FrameRate       float64
	VideoCodec      string
	AudioCodec      string
	AudioChannels   int
	AltText         string
	AnalysisStatus  string
	AnalysisError   string
	PublicURLReady  bool
	PublicURLStatus int
	PublicURLError  string
	URL             string
}

type ValidationIssue struct {
	Severity        string         `json:"severity"`
	Code            string         `json:"code"`
	Message         string         `json:"message"`
	FallbackMessage string         `json:"fallback_message"`
	Parameters      map[string]any `json:"parameters,omitempty"`
	Provider        string         `json:"provider,omitempty"`
	SocialAccountID string         `json:"social_account_id,omitempty" doc:"The account whose version of the post has this problem"`
	Profile         string         `json:"profile,omitempty"`
	OutputProfile   string         `json:"output_profile,omitempty"`
	SegmentID       string         `json:"segment_id,omitempty"`
	Scope           string         `json:"scope,omitempty"`
	ScopeID         string         `json:"scope_id,omitempty"`
	MediaID         string         `json:"media_id,omitempty"`
	Field           string         `json:"field,omitempty"`
}

type ResolveInput struct {
	// Shared source segments may be joined. Explicit destination segments
	// are stored separately and must fit the connection’s output limit.
	DestinationSegmentCount int
	Intent                  string
	CreationPreset          string
	RequestedOutputProfile  string
	Context                 ResolveContext
	SourceURL               string
	Segments                []ResolveSegment
	Settings                map[string]any
}

type ResolveContext string

const ResolveContextSocialSetDefaults ResolveContext = "social_set_defaults"

type ResolveSegment struct {
	ID          string
	Body        string
	Title       string
	URL         string
	Media       []MediaItem
	Settings    map[string]any
	Description string
}

type ResolvedCapability struct {
	Capability
	Compatible              bool                   `json:"compatible"`
	FormatSelectionRequired bool                   `json:"format_selection_required"`
	SegmentStrategy         string                 `json:"segment_strategy" enum:"preserve,join"`
	AvailableFormats        []DestinationFormat    `json:"available_formats"`
	ActiveConstraints       map[string]any         `json:"active_constraints"`
	SettingGroups           []ResolvedSettingGroup `json:"setting_groups"`
	DynamicOptions          map[string][]Option    `json:"dynamic_options,omitempty"`
	CompleteOptionSources   []string               `json:"-"`
	PostingAs               string                 `json:"posting_as,omitempty" doc:"Provider-reported name of the account this destination posts to"`
	Issues                  []ValidationIssue      `json:"issues"`
}

type DestinationFormat struct {
	OutputProfile string `json:"output_profile"`
	Profile       string `json:"profile"`
	Label         string `json:"label"`
	Compatible    bool   `json:"compatible"`
}

type Option struct {
	Value string `json:"value"`
	Label string `json:"label"`
}

type ResolvedSettingGroup struct {
	Key      string              `json:"key"`
	Settings []SettingDefinition `json:"settings"`
}

func Profiles() []Profile {
	return []Profile{
		{Key: models.ContentProfileShortText, Name: "Short text", Description: "Fast text-first posts for timelines and feeds."},
		{Key: models.ContentProfileThread, Name: "Thread", Description: "Ordered multi-segment posts and reply chains."},
		{Key: models.ContentProfileLinkShare, Name: "Link share", Description: "URL-driven posts with platform link metadata."},
		{Key: models.ContentProfileImagePost, Name: "Image post", Description: "Single image or simple media feed posts."},
		{Key: models.ContentProfileCarousel, Name: "Carousel", Description: "Multi-image or mixed media swipes."},
		{Key: models.ContentProfileStory, Name: "Story", Description: "Ephemeral vertical story publishing."},
		{Key: models.ContentProfileShortVideo, Name: "Short video", Description: "Reels, Shorts, TikTok, and short-form video."},
		{Key: models.ContentProfileLongVideo, Name: "Long video", Description: "YouTube and feed video uploads with metadata."},
	}
}

// All returns the process-wide publishing capability catalog. The catalog is
// built once and must be treated as immutable: do not assign to a returned
// Capability's fields and do not mutate its nested slices or metadata. Resolve
// and FindOutput copy the fields that callers modify.
func All() []Capability {
	return buildCatalogOnce()
}

var buildCatalogOnce = sync.OnceValue(buildCatalog)

func buildCatalog() []Capability {
	text := MediaConstraint{MinCount: 0, MaxCount: 0}
	linkedinImage := MediaConstraint{MinCount: 1, MaxCount: 1, AllowedMIMEs: []string{"image/jpeg", "image/png", "image/gif"}}
	feedImages := MediaConstraint{MinCount: 1, MaxCount: 10, AllowedMIMEs: []string{"image/jpeg", "image/png", "image/webp"}}
	document := MediaConstraint{MinCount: 1, MaxCount: 1, AllowedMIMEs: []string{
		"application/pdf",
		"application/msword",
		"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
		"application/vnd.ms-powerpoint",
		"application/vnd.openxmlformats-officedocument.presentationml.presentation",
	}, MaxSizeBytes: 100 * 1024 * 1024}
	feedImage := feedImages
	feedImage.MaxCount = 1
	feedCarousel := feedImages
	feedCarousel.MinCount = 2
	publicImage := feedImage
	publicImage.RequiresPublicURL = true
	publicImage.RequiresHTTPSFetchable = true
	story := MediaConstraint{
		MinCount: 1, MaxCount: 1,
		AllowedMIMEs: []string{"image/jpeg", "image/png", "image/webp", "video/mp4", "video/quicktime"},
	}
	publicStory := story
	publicStory.RequiresPublicURL = true
	publicStory.RequiresHTTPSFetchable = true
	publicMedia := publicStory
	publicMedia.MaxCount = 10
	publicMediaCarousel := publicMedia
	publicMediaCarousel.MinCount = 2
	instagramCarousel := publicMediaCarousel
	instagramCarousel.MaxCount = providerlimits.InstagramCarouselMaxItems
	threadsThreadMedia := publicMedia
	threadsThreadMedia.MinCount = 0
	threadsCarousel := MediaConstraint{
		MinCount:               2,
		MaxCount:               20,
		AllowedMIMEs:           []string{"image/jpeg", "image/png", "image/webp", "video/mp4", "video/quicktime"},
		RequiresPublicURL:      true,
		RequiresHTTPSFetchable: true,
	}
	devnullImages := MediaConstraint{MinCount: 1, MaxCount: providerlimits.DevNullMaxImages, AllowedMIMEs: []string{"image/jpeg", "image/png", "image/webp"}, MaxSizeBytes: providerlimits.DevNullMaxImageBytes, MaxWidth: providerlimits.DevNullMaxImageDimension, MaxHeight: providerlimits.DevNullMaxImageDimension}
	video := MediaConstraint{MinCount: 1, MaxCount: 1, AllowedMIMEs: []string{"video/mp4", "video/quicktime"}, MaxSizeBytes: 2 * 1024 * 1024 * 1024}
	shortVideo := video
	shortVideo.MaxDurationSeconds = 180
	shortVideo.AspectRatios = []string{"9:16", "1:1"}
	blueskyVideo := MediaConstraint{MinCount: 1, MaxCount: 1, AllowedMIMEs: []string{"video/mp4"}, MaxSizeBytes: providerlimits.BlueskyVideoMaxBytes, MaxDurationSeconds: providerlimits.BlueskyVideoMaxDurationSeconds}
	xVideo := MediaConstraint{
		MinCount: 1, MaxCount: 1, AllowedMIMEs: []string{"video/mp4"},
		MinVideoAspectRatio: xMinVideoAspectRatio, MaxVideoAspectRatio: xMaxVideoAspectRatio,
		MaxSizeBytes: providerlimits.XPostVideoMaxBytes, MaxDurationSeconds: providerlimits.XPostVideoMaxDurationSeconds,
	}
	mastodonVideo := MediaConstraint{MinCount: 1, MaxCount: 1, AllowedMIMEs: []string{"video/mp4", "video/quicktime", "video/webm"}, MaxSizeBytes: providerlimits.MastodonDefaultMaxVideoBytes}
	linkedinVideo := MediaConstraint{MinCount: 1, MaxCount: 1, AllowedMIMEs: []string{"video/mp4"}, MaxSizeBytes: 500 * 1024 * 1024, MaxDurationSeconds: 30 * 60}
	tiktokVideo := MediaConstraint{MinCount: 1, MaxCount: 1, AllowedMIMEs: []string{"video/mp4", "video/quicktime", "video/webm"}, MaxSizeBytes: providerlimits.TikTokVideoMaxBytes, MaxDurationSeconds: providerlimits.TikTokVideoMaxDurationSeconds, AspectRatios: []string{"9:16", "1:1"}}
	tiktokVideo.RequiresPublicURL = true
	tiktokVideo.RequiresHTTPSFetchable = true
	discordVideo := MediaConstraint{MinCount: 1, MaxCount: 1, AllowedMIMEs: []string{"video/mp4", "video/quicktime", "video/webm"}, MaxSizeBytes: providerlimits.DiscordAttachmentMaxBytes}
	pinterestImage := MediaConstraint{
		MinCount: 1, MaxCount: 1, AllowedMIMEs: []string{"image/jpeg", "image/png", "image/webp"},
		MaxSizeBytes: 20 * 1024 * 1024, RequiresPublicURL: true, RequiresHTTPSFetchable: true,
	}
	pinterestCarousel := pinterestImage
	pinterestCarousel.MinCount = 2
	pinterestCarousel.MaxCount = 5
	pinterestVideo := MediaConstraint{MinCount: 1, MaxCount: 1, AllowedMIMEs: []string{"video/mp4"}, MaxSizeBytes: 2 * 1024 * 1024 * 1024, MaxDurationSeconds: 15 * 60}
	googlebusinessPhoto := MediaConstraint{
		MinCount: 1, MaxCount: 1, AllowedMIMEs: []string{"image/jpeg", "image/png"},
		RequiresPublicURL: true, RequiresHTTPSFetchable: true,
	}
	telegramMedia := MediaConstraint{MinCount: 1, MaxCount: 10, AllowedMIMEs: []string{"image/jpeg", "image/png", "image/webp", "image/gif", "video/mp4", "video/quicktime", "application/pdf"}}
	publicShortVideo := shortVideo
	publicShortVideo.RequiresPublicURL = true
	publicShortVideo.RequiresHTTPSFetchable = true
	tiktokPhotos := MediaConstraint{
		MinCount:               1,
		MaxCount:               providerlimits.TikTokPhotoMaxCount,
		AllowedMIMEs:           []string{"image/jpeg", "image/webp"},
		MaxSizeBytes:           20 * 1024 * 1024,
		MaxShortSide:           providerlimits.TikTokPhotoMaxShortSidePixels,
		RequiresPublicURL:      true,
		RequiresHTTPSFetchable: true,
	}
	longVideo := video
	longVideo.MaxDurationSeconds = 43200
	xThreadMedia := MediaConstraint{
		VideoExclusive:      true,
		MinCount:            0,
		MaxCount:            4,
		AllowedMIMEs:        []string{"image/jpeg", "image/png", "image/webp", "image/gif", "video/mp4", "video/quicktime"},
		MinVideoAspectRatio: xMinVideoAspectRatio,
		MaxVideoAspectRatio: xMaxVideoAspectRatio,
		MaxSizeBytes:        providerlimits.XPostVideoMaxBytes,
		MaxDurationSeconds:  providerlimits.XPostVideoMaxDurationSeconds,
	}

	defaultQueued := func(c Capability) Capability {
		c.OpenPostQueued = true
		if c.OutputProfile == "" {
			c.OutputProfile = outputProfileFor(c.Provider, c.Profile, c.Media)
		}
		c.Intents = intentsFor(c.Profile)
		if len(c.MediaShapes) == 0 {
			c.MediaShapes = mediaShapesFor(c.Profile, c.Media)
		}
		if textcards.Supported(c.Provider, "") {
			c.Settings = append(c.Settings, TextCardSettings()...)
		}
		c.Settings = normalizeSettingDefinitions(c)
		c.ValidationCategories = validationCategories(c)
		c.CapabilityRevision = capabilityRevision
		return c
	}

	return []Capability{
		defaultQueued(Capability{Provider: ProviderX, Profile: models.ContentProfileShortText, Label: "X post", TextLimit: providerlimits.XPremiumTextLimit, Media: text, Settings: xSettings(), Caveats: []string{"Text limits are reduced unless the connected account reports an active X subscription."}}),
		defaultQueued(Capability{Provider: ProviderX, Profile: models.ContentProfileThread, Label: "X thread", TextLimit: providerlimits.XPremiumTextLimit, Media: xThreadMedia, Settings: optionalLinkSettings(xSettings()), Caveats: []string{"Text and video limits are reduced unless the connected account reports an active X subscription."}}),
		defaultQueued(Capability{Provider: ProviderX, Profile: models.ContentProfileLinkShare, Label: "X link", TextLimit: providerlimits.XPremiumTextLimit, Media: text, Settings: append(linkSettings(), xSettings()...), Caveats: []string{"Text limits are reduced unless the connected account reports an active X subscription."}}),
		defaultQueued(Capability{Provider: ProviderX, Profile: models.ContentProfileImagePost, Label: "X image post", TextLimit: providerlimits.XPremiumTextLimit, Media: MediaConstraint{MinCount: 1, MaxCount: 4, AllowedMIMEs: []string{"image/jpeg", "image/png", "image/webp", "image/gif"}}, Settings: xSettings(), Caveats: []string{"Text limits are reduced unless the connected account reports an active X subscription."}}),
		defaultQueued(Capability{Provider: ProviderX, Profile: models.ContentProfileShortVideo, Label: "X video", TextLimit: providerlimits.XPremiumTextLimit, Media: xVideo, Settings: xSettings(), Caveats: []string{"Text and video limits are reduced unless the connected account reports an active X subscription."}}),
		defaultQueued(Capability{Provider: ProviderX, Profile: models.ContentProfileLongVideo, Label: "X video", TextLimit: providerlimits.XPremiumTextLimit, Media: xVideo, Settings: xSettings(), Caveats: []string{"Text and video limits are expanded only when the connected account reports an active X subscription."}}),

		defaultQueued(Capability{Provider: ProviderBluesky, Profile: models.ContentProfileShortText, Label: "Bluesky post", TextLimit: providerlimits.BlueskyPostMaxGraphemes, Media: text, Settings: blueskySettings()}),
		defaultQueued(Capability{Provider: ProviderBluesky, Profile: models.ContentProfileThread, Label: "Bluesky thread", TextLimit: providerlimits.BlueskyPostMaxGraphemes, Media: MediaConstraint{VideoExclusive: true, MinCount: 0, MaxCount: providerlimits.BlueskyImageMaxCount, AllowedMIMEs: []string{"image/jpeg", "image/png", "image/webp", "image/gif", "video/mp4"}, MaxImageSizeBytes: blueskyImageMaxBytes, MaxSizeBytes: providerlimits.BlueskyVideoMaxBytes, MaxDurationSeconds: providerlimits.BlueskyVideoMaxDurationSeconds}, Settings: blueskySettings()}),
		defaultQueued(Capability{Provider: ProviderBluesky, Profile: models.ContentProfileLinkShare, Label: "Bluesky link", TextLimit: providerlimits.BlueskyPostMaxGraphemes, Media: text, Settings: blueskySettings()}),
		defaultQueued(Capability{Provider: ProviderBluesky, Profile: models.ContentProfileImagePost, Label: "Bluesky images", TextLimit: providerlimits.BlueskyPostMaxGraphemes, Media: MediaConstraint{MinCount: 1, MaxCount: providerlimits.BlueskyImageMaxCount, AllowedMIMEs: []string{"image/jpeg", "image/png", "image/webp", "image/gif"}, MaxImageSizeBytes: blueskyImageMaxBytes, MaxSizeBytes: providerlimits.BlueskyVideoMaxBytes}, Settings: blueskySettings()}),
		defaultQueued(Capability{Provider: ProviderBluesky, Profile: models.ContentProfileShortVideo, Label: "Bluesky video", TextLimit: providerlimits.BlueskyPostMaxGraphemes, Media: blueskyVideo, Settings: blueskySettings()}),

		defaultQueued(Capability{Provider: ProviderDevNull, Profile: models.ContentProfileShortText, Label: "dev/null commit", TextLimit: providerlimits.DevNullMaxBodyCharacters, Media: text, Settings: devnullSettings()}),
		defaultQueued(Capability{Provider: ProviderDevNull, Profile: models.ContentProfileThread, Label: "dev/null thread", TextLimit: providerlimits.DevNullMaxBodyCharacters, Media: text, Settings: devnullSettings()}),
		defaultQueued(Capability{Provider: ProviderDevNull, Profile: models.ContentProfileLinkShare, Label: "dev/null link", TextLimit: providerlimits.DevNullMaxBodyCharacters, Media: text, Settings: devnullSettings()}),
		defaultQueued(Capability{Provider: ProviderDevNull, Profile: models.ContentProfileImagePost, Label: "dev/null images", TextLimit: providerlimits.DevNullMaxBodyCharacters, Media: devnullImages, Settings: devnullSettings()}),

		defaultQueued(Capability{Provider: ProviderMastodon, Profile: models.ContentProfileShortText, Label: "Mastodon post", TextLimit: 500, Media: text, Settings: mastodonSettings()}),
		defaultQueued(Capability{Provider: ProviderMastodon, Profile: models.ContentProfileThread, Label: "Mastodon thread", TextLimit: 500, Media: MediaConstraint{MinCount: 0, MaxCount: 4, AllowedMIMEs: []string{"image/jpeg", "image/png", "image/webp", "image/gif", "video/mp4"}}, Settings: optionalLinkSettings(mastodonSettings())}),
		defaultQueued(Capability{Provider: ProviderMastodon, Profile: models.ContentProfileLinkShare, Label: "Mastodon link", TextLimit: 500, Media: text, Settings: append(linkSettings(), mastodonSettings()...)}),
		defaultQueued(Capability{Provider: ProviderMastodon, Profile: models.ContentProfileImagePost, Label: "Mastodon media", TextLimit: 500, Media: MediaConstraint{MinCount: 1, MaxCount: 4, AllowedMIMEs: []string{"image/jpeg", "image/png", "image/webp", "image/gif", "video/mp4"}}, Settings: mastodonSettings()}),
		defaultQueued(Capability{Provider: ProviderMastodon, Profile: models.ContentProfileShortVideo, Label: "Mastodon video", TextLimit: 500, Media: mastodonVideo, Settings: mastodonSettings()}),
		defaultQueued(Capability{Provider: ProviderMastodon, Profile: models.ContentProfileLongVideo, Label: "Mastodon video", TextLimit: 500, Media: mastodonVideo, Settings: mastodonSettings()}),

		defaultQueued(Capability{Provider: ProviderPixelfed, Profile: models.ContentProfileShortText, Label: "Pixelfed post", TextLimit: 500, Media: text, Settings: pixelfedSettings()}),
		defaultQueued(Capability{Provider: ProviderPixelfed, Profile: models.ContentProfileThread, Label: "Pixelfed thread", TextLimit: 500, Media: MediaConstraint{MinCount: 0, MaxCount: 4, AllowedMIMEs: []string{"image/jpeg", "image/png", "image/webp", "image/gif"}}, Settings: optionalLinkSettings(pixelfedSettings())}),
		defaultQueued(Capability{Provider: ProviderPixelfed, Profile: models.ContentProfileLinkShare, Label: "Pixelfed link", TextLimit: 500, Media: text, Settings: append(linkSettings(), pixelfedSettings()...)}),
		defaultQueued(Capability{Provider: ProviderPixelfed, Profile: models.ContentProfileImagePost, Label: "Pixelfed photo", TextLimit: 500, Media: MediaConstraint{MinCount: 1, MaxCount: 4, AllowedMIMEs: []string{"image/jpeg", "image/png", "image/webp"}}, Settings: pixelfedSettings()}),
		defaultQueued(Capability{Provider: ProviderPixelfed, Profile: models.ContentProfileCarousel, Label: "Pixelfed album", TextLimit: 500, Media: MediaConstraint{MinCount: 2, MaxCount: 4, AllowedMIMEs: []string{"image/jpeg", "image/png", "image/webp"}}, Settings: pixelfedSettings()}),

		defaultQueued(Capability{Provider: ProviderPeerTube, Profile: models.ContentProfileShortVideo, Label: "PeerTube video", TextLimit: 5000, TitleRequired: true, Media: MediaConstraint{MinCount: 1, MaxCount: 1, AllowedMIMEs: []string{"video/mp4", "video/quicktime", "video/webm", "video/x-matroska"}}, Settings: peertubeSettings()}),
		defaultQueued(Capability{Provider: ProviderPeerTube, Profile: models.ContentProfileLongVideo, Label: "PeerTube video", TextLimit: 5000, TitleRequired: true, Media: MediaConstraint{MinCount: 1, MaxCount: 1, AllowedMIMEs: []string{"video/mp4", "video/quicktime", "video/webm", "video/x-matroska"}}, Settings: peertubeSettings()}),

		defaultQueued(Capability{Provider: ProviderLemmy, Profile: models.ContentProfileShortText, Label: "Lemmy discussion", TextLimit: 50000, TitleRequired: true, Media: text, Settings: lemmySettings()}),
		defaultQueued(Capability{Provider: ProviderLemmy, Profile: models.ContentProfileLinkShare, Label: "Lemmy link", TextLimit: 50000, TitleRequired: true, Media: text, Settings: lemmySettings()}),
		defaultQueued(Capability{Provider: ProviderLemmy, Profile: models.ContentProfileImagePost, Label: "Lemmy image", TextLimit: 50000, TitleRequired: true, Media: MediaConstraint{MinCount: 1, MaxCount: 1, AllowedMIMEs: []string{"image/jpeg", "image/png", "image/webp", "image/gif"}}, Settings: lemmySettings()}),
		defaultQueued(Capability{Provider: ProviderPieFed, Profile: models.ContentProfileShortText, Label: "PieFed discussion", TextLimit: 50000, TitleRequired: true, Media: text, Settings: piefedSettings()}),
		defaultQueued(Capability{Provider: ProviderPieFed, Profile: models.ContentProfileLinkShare, Label: "PieFed link", TextLimit: 50000, TitleRequired: true, Media: text, Settings: piefedSettings()}),
		defaultQueued(Capability{Provider: ProviderPieFed, Profile: models.ContentProfileImagePost, Label: "PieFed image", TextLimit: 50000, TitleRequired: true, Media: MediaConstraint{MinCount: 1, MaxCount: 1, AllowedMIMEs: []string{"image/jpeg", "image/png", "image/webp", "image/gif"}}, Settings: piefedSettings()}),

		defaultQueued(Capability{Provider: ProviderThreads, Profile: models.ContentProfileShortText, Label: "Threads post", TextLimit: 500, Media: text, Settings: threadsSettings()}),
		defaultQueued(Capability{Provider: ProviderThreads, Profile: models.ContentProfileThread, Label: "Threads thread", TextLimit: 500, Media: threadsThreadMedia, RequiresPublicMedia: true, Settings: optionalLinkSettings(threadsSettings())}),
		defaultQueued(Capability{Provider: ProviderThreads, Profile: models.ContentProfileLinkShare, Label: "Threads link", TextLimit: 500, Media: text, Settings: append(linkSettings(), threadsSettings()...)}),
		defaultQueued(Capability{Provider: ProviderThreads, Profile: models.ContentProfileImagePost, Label: "Threads media", TextLimit: 500, Media: publicImage, RequiresPublicMedia: true, Settings: threadsSettings()}),
		defaultQueued(Capability{Provider: ProviderThreads, Profile: models.ContentProfileCarousel, Label: "Threads carousel", TextLimit: 500, Media: threadsCarousel, RequiresPublicMedia: true, Settings: threadsSettings()}),
		defaultQueued(Capability{Provider: ProviderThreads, Profile: models.ContentProfileShortVideo, Label: "Threads video", TextLimit: 500, Media: publicShortVideo, RequiresPublicMedia: true, Settings: threadsSettings()}),

		defaultQueued(Capability{Provider: ProviderLinkedIn, Profile: models.ContentProfileShortText, Label: "LinkedIn post", TextLimit: 3000, Media: text, MediaShapes: []string{MediaShapeText, MediaShapeLink}, Settings: optionalLinkSettings(linkedinSettings())}),
		defaultQueued(Capability{Provider: ProviderLinkedIn, Profile: models.ContentProfileThread, Label: "LinkedIn root plus comments", TextLimit: 1250, Media: text, MediaShapes: []string{MediaShapeText, MediaShapeLink}, Settings: optionalLinkSettings(linkedinSettings())}),
		defaultQueued(Capability{Provider: ProviderLinkedIn, Profile: models.ContentProfileLinkShare, Label: "LinkedIn article", TextLimit: 3000, Media: text, Settings: append(linkSettings(), linkedinSettings()...)}),
		defaultQueued(Capability{Provider: ProviderLinkedIn, Profile: models.ContentProfileImagePost, Label: "LinkedIn image", TextLimit: 3000, Media: linkedinImage, Settings: linkedinSettings()}),
		defaultQueued(Capability{Provider: ProviderLinkedIn, Profile: models.ContentProfileCarousel, Label: "LinkedIn document", TextLimit: 3000, Media: document, Settings: append([]SettingDefinition{{Key: "document_title", Label: "Document title", Type: "text", Required: true}}, linkedinSettings()...)}),
		defaultQueued(Capability{Provider: ProviderLinkedIn, Profile: models.ContentProfileCarousel, OutputProfile: "linkedin.multi_image", Label: "LinkedIn multi-image post", TextLimit: 3000, Media: MediaConstraint{MinCount: 2, MaxCount: 20, AllowedMIMEs: []string{"image/jpeg", "image/png", "image/gif"}}, Settings: linkedinSettings()}),
		defaultQueued(Capability{Provider: ProviderLinkedIn, Profile: models.ContentProfileShortVideo, Label: "LinkedIn video", TextLimit: 3000, Media: linkedinVideo, Settings: linkedinSettings()}),
		defaultQueued(Capability{Provider: ProviderLinkedIn, Profile: models.ContentProfileLongVideo, Label: "LinkedIn video", TextLimit: 3000, Media: linkedinVideo, Settings: linkedinSettings()}),

		defaultQueued(Capability{Provider: ProviderFacebook, Profile: models.ContentProfileShortText, Label: "Facebook Page post", TextLimit: 63206, Media: text, Settings: facebookSettings()}),
		defaultQueued(Capability{Provider: ProviderFacebook, Profile: models.ContentProfileLinkShare, Label: "Facebook Page link", TextLimit: 63206, Media: text, Settings: facebookSettings()}),
		defaultQueued(Capability{Provider: ProviderFacebook, Profile: models.ContentProfileImagePost, Label: "Facebook Page photo", TextLimit: 63206, Media: feedImage, Settings: facebookSettings()}),
		defaultQueued(Capability{Provider: ProviderFacebook, Profile: models.ContentProfileCarousel, Label: "Facebook multi-photo", TextLimit: 63206, Media: feedCarousel, Settings: facebookSettings()}),
		defaultQueued(Capability{Provider: ProviderFacebook, Profile: models.ContentProfileStory, Label: "Facebook Page Story", Media: story, RequiresAppReview: true, Settings: facebookSettings()}),
		defaultQueued(Capability{Provider: ProviderFacebook, Profile: models.ContentProfileShortVideo, Label: "Facebook Reel/video", TextLimit: 63206, Media: shortVideo, Settings: facebookSettings()}),
		defaultQueued(Capability{Provider: ProviderFacebook, Profile: models.ContentProfileLongVideo, Label: "Facebook video", TextLimit: 63206, Media: longVideo, Settings: facebookSettings()}),

		defaultQueued(Capability{Provider: ProviderInstagram, Profile: models.ContentProfileImagePost, Label: "Instagram feed", TextLimit: providerlimits.InstagramCaptionMaxCharacters, Media: publicImage, RequiresPublicMedia: true, Settings: instagramSettings(models.ContentProfileImagePost), Content: instagramAltTextConstraint()}),
		defaultQueued(Capability{Provider: ProviderInstagram, Profile: models.ContentProfileCarousel, Label: "Instagram carousel", TextLimit: providerlimits.InstagramCaptionMaxCharacters, Media: instagramCarousel, RequiresPublicMedia: true, Settings: instagramSettings(models.ContentProfileCarousel), Content: instagramAltTextConstraint()}),
		defaultQueued(Capability{Provider: ProviderInstagram, Profile: models.ContentProfileStory, Label: "Instagram Story", Media: publicStory, RequiresPublicMedia: true, RequiresAppReview: true, Settings: instagramSettings(models.ContentProfileStory)}),
		defaultQueued(Capability{Provider: ProviderInstagram, Profile: models.ContentProfileShortVideo, Label: "Instagram Reel", TextLimit: providerlimits.InstagramCaptionMaxCharacters, Media: publicShortVideo, RequiresPublicMedia: true, Settings: instagramSettings(models.ContentProfileShortVideo)}),

		defaultQueued(Capability{Provider: ProviderYouTube, Profile: models.ContentProfileShortVideo, Label: "YouTube Short", TextLimit: providerlimits.YouTubeDescriptionMaxBytes, TitleRequired: true, DescriptionRequired: false, Media: shortVideo, Settings: youtubeSettings(), Caveats: []string{"Unaudited Google projects can force uploads private."}}),
		defaultQueued(Capability{Provider: ProviderYouTube, Profile: models.ContentProfileLongVideo, Label: "YouTube video", TextLimit: providerlimits.YouTubeDescriptionMaxBytes, TitleRequired: true, DescriptionRequired: false, Media: longVideo, Settings: youtubeSettings(), Caveats: []string{"Unaudited Google projects can force uploads private."}}),

		defaultQueued(Capability{Provider: ProviderTikTok, Profile: models.ContentProfileShortVideo, Label: "TikTok video", TextLimit: providerlimits.TikTokCaptionMaxUTF16, Media: tiktokVideo, RequiresPublicMedia: true, RequiresAppReview: true, Settings: tiktokSettings(), Notices: tiktokNotices(tiktokVideoNoun)}),
		defaultQueued(Capability{Provider: ProviderTikTok, Profile: models.ContentProfileCarousel, Label: "TikTok photo post", TextLimit: providerlimits.TikTokPhotoDescriptionMaxUTF16, Media: tiktokPhotos, RequiresPublicMedia: true, RequiresAppReview: true, Settings: tiktokSettings(), Notices: tiktokNotices(tiktokPhotoNoun)}),

		defaultQueued(Capability{Provider: ProviderSnapchat, Profile: models.ContentProfileStory, Label: "Snapchat Story", RequiresAppReview: true, Media: MediaConstraint{
			MinCount: 1, MaxCount: 1, AllowedMIMEs: []string{"image/jpeg"}, MaxSizeBytes: providerlimits.SnapchatStoryMaxBytes, AspectRatios: []string{"9:16"},
		}}),
		defaultQueued(Capability{Provider: ProviderPinterest, Profile: models.ContentProfileImagePost, Label: "Pinterest Pin", TextLimit: 800, Media: pinterestImage, RequiresPublicMedia: true, Settings: pinterestSettings(), RequiresAppReview: true, UnavailableReason: "Pinterest delivery is not enabled until provider access and certification are complete."}),
		defaultQueued(Capability{Provider: ProviderPinterest, Profile: models.ContentProfileCarousel, Label: "Pinterest multi-image Pin", TextLimit: 800, Media: pinterestCarousel, RequiresPublicMedia: true, Settings: pinterestSettings(), RequiresAppReview: true, UnavailableReason: "Pinterest delivery is not enabled until provider access and certification are complete."}),
		defaultQueued(Capability{Provider: ProviderPinterest, Profile: models.ContentProfileShortVideo, Label: "Pinterest video Pin", TextLimit: 800, Media: pinterestVideo, Settings: pinterestSettings(), RequiresAppReview: true, UnavailableReason: "Pinterest delivery is not enabled until provider access and certification are complete."}),

		defaultQueued(Capability{Provider: ProviderGoogleBusiness, Profile: models.ContentProfileShortText, Label: "Google Business update", TextLimit: 1500, Media: text, Settings: googlebusinessSettings(), RequiresAppReview: true, UnavailableReason: "Google Business delivery is not enabled until Google API access and live certification are complete."}),
		defaultQueued(Capability{Provider: ProviderGoogleBusiness, Profile: models.ContentProfileImagePost, Label: "Google Business photo update", TextLimit: 1500, Media: googlebusinessPhoto, RequiresPublicMedia: true, Settings: googlebusinessSettings(), RequiresAppReview: true, UnavailableReason: "Google Business delivery is not enabled until Google API access and live certification are complete."}),

		defaultQueued(Capability{Provider: ProviderTelegram, Profile: models.ContentProfileShortText, Label: "Telegram message", TextLimit: 4096, Media: text, MediaShapes: []string{MediaShapeText, MediaShapeLink}, Settings: telegramSettings()}),
		defaultQueued(Capability{Provider: ProviderTelegram, Profile: models.ContentProfileImagePost, Label: "Telegram media", TextLimit: 1024, Media: telegramMedia, Settings: telegramSettings()}),
		defaultQueued(Capability{Provider: ProviderTelegram, Profile: models.ContentProfileShortVideo, Label: "Telegram video", TextLimit: 1024, Media: telegramMedia, Settings: telegramSettings()}),

		defaultQueued(Capability{Provider: ProviderSlack, Profile: models.ContentProfileShortText, Label: "Slack channel message", TextLimit: providerlimits.SlackTextLimit, Media: text, MediaShapes: []string{MediaShapeText, MediaShapeLink}}),
		defaultQueued(Capability{Provider: ProviderDiscord, Profile: models.ContentProfileShortText, Label: "Discord message", TextLimit: providerlimits.DiscordMessageMaxRunes, Media: text, MediaShapes: []string{MediaShapeText, MediaShapeLink}, Settings: discordSettings()}),
		defaultQueued(Capability{Provider: ProviderDiscord, Profile: models.ContentProfileImagePost, Label: "Discord attachment", TextLimit: providerlimits.DiscordMessageMaxRunes, Media: MediaConstraint{MinCount: 1, MaxCount: providerlimits.DiscordAttachmentMaxCount, AllowedMIMEs: []string{"image/jpeg", "image/png", "image/webp", "image/gif"}, MaxSizeBytes: providerlimits.DiscordAttachmentMaxBytes}, Settings: discordSettings()}),
		defaultQueued(Capability{Provider: ProviderDiscord, Profile: models.ContentProfileShortVideo, Label: "Discord video", TextLimit: providerlimits.DiscordMessageMaxRunes, Media: discordVideo, Settings: discordSettings()}),
		defaultQueued(Capability{Provider: ProviderDiscord, Profile: models.ContentProfileLongVideo, Label: "Discord video", TextLimit: providerlimits.DiscordMessageMaxRunes, Media: discordVideo, Settings: discordSettings()}),
	}
}

// A required checkbox label states what the person confirms, so it reads as an
// instruction rather than as a field name.
func requiredSettingMessage(field SettingDefinition) string {
	if field.Type == "boolean" {
		return fmt.Sprintf("Confirm %q", field.Label)
	}
	return fmt.Sprintf("%s is required", field.Label)
}

//nolint:gocyclo
func outputProfileFor(provider, profile string, media MediaConstraint) string {
	suffix := "post"
	switch profile {
	case models.ContentProfileThread:
		suffix = "thread"
	case models.ContentProfileStory:
		suffix = "story"
	case models.ContentProfileShortVideo:
		switch provider {
		case ProviderInstagram, ProviderFacebook:
			suffix = "reel"
		case ProviderYouTube:
			suffix = "short"
		default:
			suffix = "video"
		}
	case models.ContentProfileLongVideo:
		suffix = "video"
	case models.ContentProfileCarousel:
		switch {
		case provider == ProviderLinkedIn && acceptsDocument(media.AllowedMIMEs):
			suffix = "document"
		case provider == ProviderTikTok:
			suffix = "photo"
		default:
			suffix = "carousel"
		}
	case models.ContentProfileImagePost:
		switch provider {
		case ProviderFacebook:
			suffix = "photo"
		case ProviderInstagram:
			suffix = "feed"
		}
	case models.ContentProfileLinkShare:
		switch provider {
		case ProviderLinkedIn:
			suffix = "article"
		default:
			suffix = "post"
		}
	}
	return provider + "." + suffix
}

func intentsFor(profile string) []string {
	switch profile {
	case models.ContentProfileThread:
		return []string{IntentThread}
	case models.ContentProfileStory:
		return []string{IntentStory}
	case models.ContentProfileShortVideo:
		return []string{IntentShortVideo}
	case models.ContentProfileLongVideo:
		return []string{IntentVideo}
	default:
		return []string{IntentPost}
	}
}

func mediaShapesFor(profile string, media MediaConstraint) []string {
	if profile == models.ContentProfileLinkShare {
		return []string{MediaShapeLink}
	}
	if media.MaxCount == 0 {
		return []string{MediaShapeText}
	}
	if acceptsDocument(media.AllowedMIMEs) {
		return []string{MediaShapeDocument}
	}
	hasImage := false
	hasVideo := false
	for _, mimeType := range media.AllowedMIMEs {
		hasImage = hasImage || strings.HasPrefix(mimeType, "image/")
		hasVideo = hasVideo || strings.HasPrefix(mimeType, "video/")
	}
	shapes := []string{}
	if hasImage {
		shapes = append(shapes, MediaShapeSingleImage)
		if media.MaxCount > 1 {
			shapes = append(shapes, MediaShapeMultipleImage)
		}
	}
	if hasVideo {
		shapes = append(shapes, MediaShapeVideo)
	}
	if hasImage && hasVideo && media.MaxCount > 1 && !media.VideoExclusive {
		shapes = append(shapes, MediaShapeMixedMedia)
	}
	if media.MinCount == 0 {
		shapes = append(shapes, MediaShapeText, MediaShapeLink)
	}
	return uniqueStrings(shapes)
}

func normalizeSettingDefinitions(capability Capability) []SettingDefinition {
	out := make([]SettingDefinition, 0, len(capability.Settings)+2)
	for _, raw := range capability.Settings {
		definition := raw
		if definition.Control == "" {
			definition.Control = legacyControl(definition.Type)
		}
		if definition.Type == "" {
			definition.Type = definition.Control
		}
		if definition.Scope == "" {
			definition.Scope = SettingScopeDestination
		}
		if definition.Group == "" {
			definition.Group = settingGroup(definition.Key)
		}
		if definition.MessageKey == "" {
			definition.MessageKey = "publishing.setting." + strings.ReplaceAll(definition.Key, "_", ".")
		}
		if len(definition.Intents) == 0 {
			definition.Intents = append([]string(nil), capability.Intents...)
		}
		if len(definition.OutputProfiles) == 0 {
			definition.OutputProfiles = []string{capability.OutputProfile}
		}
		if len(definition.MediaShapes) == 0 {
			definition.MediaShapes = append([]string(nil), capability.MediaShapes...)
		}
		if definition.Required && definition.RequiredPolicy == "" {
			definition.RequiredPolicy = "always"
		} else if definition.RequiredPolicy == "" {
			definition.RequiredPolicy = "never"
		}
		out = append(out, definition)
	}
	if altShapes := altTextMediaShapes(capability); len(altShapes) > 0 {
		definition := SettingDefinition{
			Key:            "alt_text",
			MessageKey:     "publishing.setting.alt.text",
			Label:          "Alt text",
			Group:          "media_accessibility",
			Control:        "alt_text",
			Type:           "textarea",
			Scope:          SettingScopeMediaItem,
			Intents:        append([]string(nil), capability.Intents...),
			OutputProfiles: []string{capability.OutputProfile},
			MediaShapes:    altShapes,
			RequiredPolicy: "never",
		}
		if capability.Provider == ProviderInstagram {
			// Meta accepts alt_text on image containers only, up to
			// InstagramAltTextMaxCharacters; Reels and Stories are not
			// supported.
			definition.Constraints = SettingConstraint{MaxLength: providerlimits.InstagramAltTextMaxCharacters}
			definition.Help = fmt.Sprintf("Instagram accepts alt text up to %d characters.", providerlimits.InstagramAltTextMaxCharacters)
		}
		out = append(out, definition)
	}
	return out
}

// instagramAltTextConstraint declares the alt_text maximum Meta documents for
// image containers on the feed and carousel profiles. Reels and Stories never
// receive alt text, and validateMediaItem skips non-image items there.
func instagramAltTextConstraint() ContentConstraint {
	return ContentConstraint{AltText: TextConstraint{MaxLength: providerlimits.InstagramAltTextMaxCharacters}}
}

func altTextMediaShapes(capability Capability) []string {
	switch capability.Provider {
	case ProviderX, ProviderMastodon, ProviderBluesky, ProviderPixelfed:
		return filterMediaShapes(capability.MediaShapes, MediaShapeSingleImage, MediaShapeMultipleImage, MediaShapeMixedMedia, MediaShapeVideo)
	case ProviderLemmy:
		return filterMediaShapes(capability.MediaShapes, MediaShapeSingleImage)
	case ProviderLinkedIn, ProviderInstagram, ProviderThreads:
		return filterMediaShapes(capability.MediaShapes, MediaShapeSingleImage, MediaShapeMultipleImage, MediaShapeMixedMedia)
	default:
		return nil
	}
}

func filterMediaShapes(shapes []string, allowed ...string) []string {
	out := []string{}
	for _, shape := range shapes {
		if slices.Contains(allowed, shape) {
			out = append(out, shape)
		}
	}
	return out
}

func legacyControl(fieldType string) string {
	switch fieldType {
	case "textarea":
		return "long_text"
	case "media":
		return "media_picker"
	case "json":
		return "structured"
	default:
		return fieldType
	}
}

func settingGroup(key string) string {
	switch key {
	case "poll_options", "poll_duration_minutes", "poll_expires_in_seconds", "poll_multiple", "poll_hide_totals",
		"reply_settings", "reply_control", "reply_approvals", "visibility", "reshare_disabled", "first_comment":
		return "conversation"
	case "paid_partnership", "made_with_ai", "commercial_content", "brand_content_toggle", "brand_organic_toggle",
		"is_aigc", "is_ai_generated", "contains_synthetic_media", "self_declared_made_for_kids", "paid_placement":
		return "disclosure"
	case "thumbnail_media_id", "cover_media_id", "thumbnail_timestamp_ms", "cover_timestamp_ms",
		"caption_tracks", "caption_language", "caption_media_id", "collaborators", "user_tags", "product_tags", "location_id":
		return "media_accessibility"
	case "privacy", "privacy_level", "playlist_id", "category_id", "notify_subscribers", "publish_at",
		"content_posting_method", "community_id", "topic_tag", "text_format_preset_id":
		return "distribution"
	default:
		return "content"
	}
}

func uniqueStrings(values []string) []string {
	seen := map[string]struct{}{}
	out := make([]string, 0, len(values))
	for _, value := range values {
		if value == "" {
			continue
		}
		if _, ok := seen[value]; ok {
			continue
		}
		seen[value] = struct{}{}
		out = append(out, value)
	}
	return out
}

// Resolve selects a destination format from source shape and an optional creation
// preset. A requested output profile always wins so explicit user choices are never
// silently replaced when the source changes.
func Resolve(provider string, input ResolveInput) ResolvedCapability {
	return ResolveCatalog(provider, All(), input)
}

// ResolveCatalog applies the canonical destination selection and validation
// rules to a caller-supplied capability catalog. Operator-installed connectors
// use it so their signed manifest data follows the same composer rules as the
// built-in catalog.
func ResolveCatalog(provider string, catalog []Capability, input ResolveInput) ResolvedCapability {
	provider = strings.ToLower(strings.TrimSpace(provider))
	preset := normalizeIntent(textutil.FirstNonEmpty(input.CreationPreset, input.Intent))
	var textCardApplied bool
	var textCardIssues []ValidationIssue
	input.Segments, textCardApplied, textCardIssues = resolveInputTextCards(provider, preset, input)
	inputShape := resolveMediaShape(input.Segments, input.SourceURL)
	shape := intendedMediaShape(preset, inputShape)
	if input.Context == ResolveContextSocialSetDefaults && input.RequestedOutputProfile != "" {
		// A preset has no post media. Select metadata from its format, then
		// expose only fields shared by every shape of that format below.
		if candidate, ok := bestOutputCapability(catalog, provider, input.RequestedOutputProfile, MediaShapeText); ok && len(candidate.MediaShapes) > 0 {
			shape = candidate.MediaShapes[0]
			if slices.Contains(candidate.MediaShapes, MediaShapeText) {
				shape = MediaShapeText
			}
			inputShape = shape
		}
	}
	issues := append([]ValidationIssue{}, textCardIssues...)
	selected := selectDestinationCapability(catalog, provider, input, shape, preset)
	availableFormats := destinationFormats(catalog, provider, input, shape, preset)
	formatSelectionRequired := destinationFormatSelectionRequired(catalog, provider, input, shape)
	if textCardApplied {
		formatSelectionRequired = false
	}
	if selected == nil {
		message := fmt.Sprintf("OpenPost can't publish this kind of post to %s", ProviderDisplayName(provider))
		issues = append(issues, validationIssue("unsupported_destination", message, provider, "", "output_profile"))
		return ResolvedCapability{
			Capability: Capability{
				Provider:           provider,
				Intents:            []string{preset},
				MediaShapes:        []string{shape},
				CapabilityRevision: capabilityRevision,
			},
			Compatible:       false,
			SegmentStrategy:  "preserve",
			AvailableFormats: availableFormats,
			ActiveConstraints: map[string]any{
				"creation_preset":   preset,
				"media_shape":       shape,
				"input_media_shape": inputShape,
			},
			Issues: issues,
		}
	}

	intent := firstCapabilityIntent(*selected)
	if formatSelectionRequired {
		message := fmt.Sprintf("Choose a format for %s", ProviderDisplayName(provider))
		issues = append(issues, validationIssue("format_selection_required", message, provider, selected.Profile, "output_profile"))
	}
	segmentStrategy := destinationSegmentStrategy(*selected, len(input.Segments))
	if textCardApplied {
		segmentStrategy = "join"
	}
	effectiveSegments := destinationSegments(input.Segments, segmentStrategy)
	activeSettings := make([]SettingDefinition, 0, len(selected.Settings))
	for _, setting := range selected.Settings {
		if resolvedSettingApplies(setting, intent, selected.OutputProfile, shape, input, effectiveSegments) {
			activeSettings = append(activeSettings, setting)
		}
	}
	if input.Context == ResolveContextSocialSetDefaults {
		activeSettings = commonDefaultSettings(catalog, provider, selected.OutputProfile, activeSettings)
	}
	selected.Settings = activeSettings
	effectiveSettings := NormalizeResolvedSettings(provider, selected.Profile, input.Settings)
	for _, segment := range effectiveSegments {
		segmentIssues := validateCapability(
			*selected,
			segment.Body,
			segment.Title,
			segment.Description,
			segment.Media,
			mergeSegmentSettings(effectiveSettings, segment.Settings),
		)
		for index := range segmentIssues {
			segmentIssues[index].SegmentID = segment.ID
			segmentIssues[index].Scope = SettingScopeSegment
			segmentIssues[index].ScopeID = segment.ID
			segmentIssues[index].OutputProfile = selected.OutputProfile
		}
		issues = append(issues, segmentIssues...)
	}
	return ResolvedCapability{
		Capability:              *selected,
		Compatible:              !hasErrorIssues(issues),
		FormatSelectionRequired: formatSelectionRequired,
		SegmentStrategy:         segmentStrategy,
		AvailableFormats:        availableFormats,
		ActiveConstraints: map[string]any{
			"creation_preset":   preset,
			"intent":            intent,
			"media_shape":       shape,
			"input_media_shape": inputShape,
			"text_limit":        selected.TextLimit,
			"media":             selected.Media,
			"segment_count":     len(effectiveSegments),
		},
		SettingGroups: groupSettings(activeSettings),
		Issues:        issues,
	}
}

func resolvedSettingApplies(setting SettingDefinition, intent, outputProfile, shape string, input ResolveInput, segments []ResolveSegment) bool {
	if setting.Scope != SettingScopeSegment || input.Context == ResolveContextSocialSetDefaults || len(segments) == 0 {
		return settingApplies(setting, intent, outputProfile, shape)
	}
	// Preserved posts own their media independently. Joined destinations have
	// one effective segment, so its combined media still determines eligibility.
	preset := normalizeIntent(textutil.FirstNonEmpty(input.CreationPreset, input.Intent))
	for _, segment := range segments {
		if settingApplies(setting, intent, outputProfile, intendedMediaShape(preset, resolveMediaShape([]ResolveSegment{segment}, input.SourceURL))) {
			return true
		}
	}
	return false
}

func commonDefaultSettings(catalog []Capability, provider, outputProfile string, selected []SettingDefinition) []SettingDefinition {
	common := make([]SettingDefinition, 0, len(selected))
	for _, field := range selected {
		if !field.PostOnly {
			common = append(common, field)
		}
	}
	for _, candidate := range catalog {
		if candidate.Provider != provider || candidate.OutputProfile != outputProfile {
			continue
		}
		shapes := candidate.MediaShapes
		if len(shapes) == 0 {
			shapes = []string{MediaShapeText}
		}
		for _, shape := range shapes {
			common = sharedDefaultSettingsForShape(common, candidate, shape)
		}
	}
	return defaultSettingsWithDependencies(common)
}

func sharedDefaultSettingsForShape(common []SettingDefinition, candidate Capability, shape string) []SettingDefinition {
	fields := common[:0]
	for _, field := range common {
		for _, other := range candidate.Settings {
			if field.Key == other.Key && settingApplies(other, firstCapabilityIntent(candidate), candidate.OutputProfile, shape) && sameDefaultSetting(field, other) {
				fields = append(fields, field)
				break
			}
		}
	}
	return fields
}

func defaultSettingsWithDependencies(common []SettingDefinition) []SettingDefinition {
	for {
		keys := make(map[string]struct{}, len(common))
		for _, field := range common {
			keys[field.Key] = struct{}{}
		}
		fields := common[:0]
		for _, field := range common {
			valid := true
			for _, dependency := range field.Dependencies {
				if _, ok := keys[dependency.Key]; !ok {
					valid = false
					break
				}
			}
			if valid {
				fields = append(fields, field)
			}
		}
		if len(fields) == len(common) {
			return fields
		}
		common = fields
	}
}

func sameDefaultSetting(left, right SettingDefinition) bool {
	left.Intents, right.Intents = nil, nil
	left.OutputProfiles, right.OutputProfiles = nil, nil
	left.MediaShapes, right.MediaShapes = nil, nil
	return reflect.DeepEqual(left, right)
}

var providerDisplayNames = map[string]string{
	ProviderX:              "X",
	ProviderLinkedIn:       "LinkedIn",
	ProviderTikTok:         "TikTok",
	ProviderYouTube:        "YouTube",
	ProviderFacebook:       "Facebook",
	ProviderGoogleBusiness: "Google Business",
	ProviderInstagram:      "Instagram",
	ProviderMastodon:       "Mastodon",
	ProviderPixelfed:       "Pixelfed",
	ProviderPeerTube:       "PeerTube",
	ProviderLemmy:          "Lemmy",
	ProviderPieFed:         "PieFed",
	ProviderSnapchat:       "Snapchat",
	ProviderPinterest:      "Pinterest",
	ProviderTelegram:       "Telegram",
	ProviderBluesky:        "Bluesky",
	ProviderDevNull:        "dev/null",
	ProviderThreads:        "Threads",
	ProviderSlack:          "Slack", ProviderWhatsApp: "WhatsApp",
	ProviderDiscord: "Discord",
}

// ProviderDisplayName returns the human-readable display name for a provider key,
// or the normalized key itself if unknown.
func ProviderDisplayName(provider string) string {
	normalized := strings.ToLower(strings.TrimSpace(provider))
	if name := providerDisplayNames[normalized]; name != "" {
		return name
	}
	return provider
}

// TakesOnePost reports whether a network has no way to continue a post, so a
// second one would be refused after the first is already public.
func TakesOnePost(provider string) bool {
	switch provider {
	case ProviderGoogleBusiness, ProviderSlack, ProviderSnapchat, ProviderYouTube:
		return true
	}
	return false
}

// TakesReplies reports whether OpenPost can send a reply from an account, under
// its own post or under a comment on it. Accounts connected through another
// service only publish there. Callers ask before they queue a reply.
func TakesReplies(account models.SocialAccount, underComment bool) bool {
	if account.PublishingConnectionID != "" {
		return false
	}
	switch strings.ToLower(strings.TrimSpace(account.Platform)) {
	case ProviderInstagram:
		return underComment
	case ProviderGoogleBusiness, ProviderLemmy, ProviderPeerTube, ProviderPieFed, ProviderPinterest,
		ProviderSlack, ProviderSnapchat, ProviderTelegram, ProviderTikTok, ProviderYouTube:
		return false
	}
	return true
}

func selectDestinationCapability(catalog []Capability, provider string, input ResolveInput, shape, preset string) *Capability {
	requested := strings.TrimSpace(input.RequestedOutputProfile)
	if requested != "" {
		if candidate, ok := bestOutputCapability(catalog, provider, requested, shape); ok {
			return &candidate
		}
		return nil
	}
	var selected *Capability
	bestScore := -1 << 30
	for _, candidate := range catalog {
		if candidate.Provider != provider {
			continue
		}
		score := destinationCapabilityScore(candidate, input, shape, preset)
		if score <= bestScore {
			continue
		}
		candidateCopy := candidate
		selected = &candidateCopy
		bestScore = score
	}
	return selected
}

func destinationCapabilityScore(candidate Capability, input ResolveInput, shape, preset string) int {
	return destinationMediaFitScore(candidate, input.Segments) +
		destinationMediaShapeScore(candidate, shape) +
		destinationThreadScore(candidate, len(input.Segments)) +
		destinationPresetScore(candidate, preset, len(input.Segments)) +
		destinationSourceShapeScore(candidate, input, shape)
}

// destinationMediaFitScore rules out formats that cannot take the attached
// media. Shapes are coarse (one video and a video carousel share a shape), so
// the other scores can tie between a format that fits and one that fails
// validation on media count or type. A segment without media is skipped:
// missing media is something to add, not a reason to pick another format.
func destinationMediaFitScore(candidate Capability, segments []ResolveSegment) int {
	const unfit = -400
	for _, segment := range destinationSegments(segments, destinationSegmentStrategy(candidate, len(segments))) {
		if len(segment.Media) == 0 {
			continue
		}
		if !mediaFits(candidate.Media, segment.Media) {
			return unfit
		}
	}
	return 0
}

func mediaFits(constraint MediaConstraint, media []MediaItem) bool {
	return len(media) >= constraint.MinCount && len(media) <= constraint.MaxCount && mediaTypesAccepted(constraint, media)
}

func mediaTypesAccepted(constraint MediaConstraint, media []MediaItem) bool {
	return constraint.MaxCount > 0 && (len(constraint.AllowedMIMEs) == 0 || !slices.ContainsFunc(media, func(item MediaItem) bool {
		return !mimeAllowed(item.MimeType, constraint.AllowedMIMEs)
	}))
}

func destinationMediaShapeScore(candidate Capability, shape string) int {
	if slices.Contains(candidate.MediaShapes, shape) {
		return 120
	}
	return -80
}

func destinationThreadScore(candidate Capability, segmentCount int) int {
	threadPreferred := destinationThreadPreferred(candidate, segmentCount)
	if candidate.Profile == models.ContentProfileThread {
		if threadPreferred {
			return 90
		}
		return -35
	}
	if segmentCount > 1 && !threadPreferred {
		return 35
	}
	return 0
}

func destinationPresetScore(candidate Capability, preset string, segmentCount int) int {
	score := 0
	if candidate.Profile == models.ContentProfileStory && preset != IntentStory {
		score -= 160
	}
	switch preset {
	case IntentThread:
		if candidate.Profile == models.ContentProfileThread && destinationThreadPreferred(candidate, segmentCount) {
			score += 45
		}
	case IntentStory:
		if candidate.Profile == models.ContentProfileStory {
			score += 180
		}
	case IntentShortVideo:
		if candidate.Profile == models.ContentProfileShortVideo {
			score += 150
		}
	case IntentVideo:
		if candidate.Profile == models.ContentProfileLongVideo {
			score += 150
		}
	}
	return score
}

func destinationThreadPreferred(candidate Capability, segmentCount int) bool {
	return segmentCount > 1 && slices.Contains(
		[]string{ProviderX, ProviderThreads, ProviderBluesky, ProviderMastodon, ProviderPixelfed},
		candidate.Provider,
	)
}

func destinationSourceShapeScore(candidate Capability, input ResolveInput, shape string) int {
	switch shape {
	case MediaShapeDocument:
		if candidate.OutputProfile == ProviderLinkedIn+".document" {
			return 120
		}
	case MediaShapeMultipleImage, MediaShapeMixedMedia:
		if candidate.Profile == models.ContentProfileCarousel {
			return 80
		}
	case MediaShapeSingleImage:
		if candidate.Profile == models.ContentProfileImagePost {
			return 70
		}
	case MediaShapeLink:
		if candidate.Profile == models.ContentProfileLinkShare {
			return 70
		}
	case MediaShapeText:
		if candidate.Profile == models.ContentProfileShortText {
			return 60
		}
	case MediaShapeVideo:
		return destinationVideoShapeScore(candidate, input.Segments)
	}
	return 0
}

func destinationVideoShapeScore(candidate Capability, segments []ResolveSegment) int {
	score := 0
	// A video goes to the provider's video format rather than a media post
	// that merely accepts video, such as Telegram media.
	if candidate.Profile == models.ContentProfileShortVideo || candidate.Profile == models.ContentProfileLongVideo {
		score += 30
	}
	shortForm := sourceLooksShortForm(segments)
	if candidate.Profile == models.ContentProfileShortVideo && shortForm {
		score += 45
	}
	if candidate.Provider == ProviderYouTube && candidate.Profile == models.ContentProfileLongVideo && !shortForm {
		score += 45
	}
	return score
}

func sourceLooksShortForm(segments []ResolveSegment) bool {
	for _, segment := range segments {
		for _, media := range segment.Media {
			if !strings.HasPrefix(strings.ToLower(media.MimeType), "video/") {
				continue
			}
			// Shorts are inferred only when both facts needed for a certain
			// classification are available. A short landscape video is still a
			// regular YouTube video, and incomplete media analysis must not guess.
			return media.Width > 0 && media.Height > 0 && media.Height >= media.Width &&
				media.DurationMS > 0 && media.DurationMS <= 180_000
		}
	}
	return false
}

func destinationFormatSelectionRequired(catalog []Capability, provider string, input ResolveInput, shape string) bool {
	if strings.TrimSpace(input.RequestedOutputProfile) != "" {
		return false
	}
	if !slices.Contains([]string{ProviderInstagram, ProviderFacebook, ProviderTikTok}, provider) {
		return false
	}

	presetStory := normalizeIntent(textutil.FirstNonEmpty(input.CreationPreset, input.Intent)) == IntentStory
	profiles := map[string]struct{}{}
	for _, candidate := range catalog {
		if candidate.Provider != provider || !slices.Contains(candidate.MediaShapes, shape) {
			continue
		}
		// One photo is a feed post unless someone chooses otherwise: a Story
		// disappears after a day and a carousel is for several items.
		if shape == MediaShapeSingleImage && !presetStory &&
			(candidate.Profile == models.ContentProfileStory || candidate.Profile == models.ContentProfileCarousel) {
			continue
		}
		profiles[candidate.OutputProfile] = struct{}{}
	}
	return len(profiles) > 1
}

func destinationFormats(catalog []Capability, provider string, input ResolveInput, shape, preset string) []DestinationFormat {
	seen := map[string]struct{}{}
	formats := []DestinationFormat{}
	for _, candidate := range catalog {
		if candidate.Provider != provider {
			continue
		}
		if _, exists := seen[candidate.OutputProfile]; exists {
			continue
		}
		selected, ok := bestOutputCapability(catalog, provider, candidate.OutputProfile, shape)
		if !ok {
			continue
		}
		formats = append(formats, DestinationFormat{
			OutputProfile: selected.OutputProfile,
			Profile:       selected.Profile,
			Label:         selected.Label,
			// Compatibility here describes whether the current source shape can
			// become this format. Missing provider settings and unfinished media
			// processing remain validation issues, but must not hide a valid format
			// from the user's explicit Instagram or Facebook choice.
			Compatible: slices.Contains(selected.MediaShapes, shape),
		})
		seen[selected.OutputProfile] = struct{}{}
	}
	sort.SliceStable(formats, func(i, j int) bool {
		left := Capability{Provider: provider, Profile: formats[i].Profile, OutputProfile: formats[i].OutputProfile}
		right := Capability{Provider: provider, Profile: formats[j].Profile, OutputProfile: formats[j].OutputProfile}
		return destinationCapabilityScore(left, input, shape, preset) > destinationCapabilityScore(right, input, shape, preset)
	})
	return formats
}

func bestOutputCapability(catalog []Capability, provider, outputProfile, shape string) (Capability, bool) {
	var fallback *Capability
	for _, candidate := range catalog {
		if candidate.Provider != provider || candidate.OutputProfile != outputProfile {
			continue
		}
		candidateCopy := candidate
		if slices.Contains(candidate.MediaShapes, shape) {
			return candidateCopy, true
		}
		if fallback == nil {
			fallback = &candidateCopy
		}
	}
	if fallback != nil {
		return *fallback, true
	}
	return Capability{}, false
}

func destinationSegmentStrategy(capability Capability, segmentCount int) string {
	if segmentCount > 1 && capability.Profile != models.ContentProfileThread {
		return "join"
	}
	return "preserve"
}

func destinationSegments(segments []ResolveSegment, strategy string) []ResolveSegment {
	if strategy != "join" || len(segments) < 2 {
		return segments
	}
	joined := ResolveSegment{ID: segments[0].ID, Title: segments[0].Title, URL: segments[0].URL, Description: segments[0].Description, Settings: segments[0].Settings}
	bodies := make([]string, 0, len(segments))
	for _, segment := range segments {
		if body := strings.TrimSpace(segment.Body); body != "" {
			bodies = append(bodies, body)
		}
		joined.Media = append(joined.Media, segment.Media...)
	}
	joined.Body = strings.Join(bodies, "\n\n")
	return []ResolveSegment{joined}
}

func firstCapabilityIntent(capability Capability) string {
	if len(capability.Intents) == 0 {
		return IntentPost
	}
	return capability.Intents[0]
}

type AccountConstraintInput struct {
	Segments    []ResolveSegment
	Settings    map[string]any
	Constraints map[string]any
}

// ApplyAccountConstraints replaces account-varying text and media limits, then
// revalidates every segment against the effective connected-account capability.
func ApplyAccountConstraints(resolved *ResolvedCapability, input AccountConstraintInput) {
	if resolved == nil {
		return
	}
	applyResolvedConstraintValues(resolved, input.Constraints)
	if projected, applied, _ := projectTextCards(resolved.Provider, resolved.OutputProfile, input.Segments, input.Settings); applied {
		input.Segments = projected
	}

	issues := make([]ValidationIssue, 0, len(resolved.Issues))
	missingSettings := map[string]bool{}
	for _, issue := range resolved.Issues {
		if issue.Scope != SettingScopeSegment {
			issues = append(issues, issue)
			if issue.Code == "setting_required" {
				missingSettings[issue.Field] = true
			}
		}
	}
	for _, segment := range input.Segments {
		for _, issue := range validateAccountConstraintSegment(*resolved, segment, input.Settings, input.Constraints) {
			// The destination already reports this setting, so each segment would only repeat it.
			if issue.Code == "setting_required" && missingSettings[issue.Field] {
				continue
			}
			issues = append(issues, issue)
		}
	}
	resolved.Issues = issues
	resolved.Compatible = !hasErrorIssues(issues)
}

func applyResolvedConstraintValues(resolved *ResolvedCapability, constraints map[string]any) {
	if value, ok := constraintInt64(constraints["max_image_size_bytes"]); ok && value > 0 {
		clamped := clampRemoteLimit(value, providerlimits.RemoteMaxImageBytes)
		resolved.Media.MaxImageSizeBytes = clamped
		setActiveConstraint(resolved, "max_image_size_bytes", clamped)
	}
	if value, ok := constraintInt64(constraints["max_image_pixels"]); ok && value > 0 {
		clamped := clampRemoteLimit(value, providerlimits.RemoteMaxImagePixels)
		resolved.Media.MaxPixels = clamped
		setActiveConstraint(resolved, "max_image_pixels", clamped)
	}
	if value, ok := constraintInt(constraints["text_limit"]); ok && value > 0 {
		clamped := clampRemoteLimit(value, providerlimits.RemoteMaxTextLimit)
		resolved.TextLimit = clamped
		setActiveConstraint(resolved, "text_limit", clamped)
	}
	if value, ok := constraintInt(constraints["media_max_count"]); ok && value > 0 {
		clamped := clampRemoteLimit(value, providerlimits.RemoteMaxMediaCount)
		resolved.Media.MaxCount = clamped
		setActiveConstraint(resolved, "media_max_count", clamped)
	}
	if value, ok := constraintInt(constraints["max_video_duration_seconds"]); ok && value > 0 {
		clamped := clampRemoteLimit(value, providerlimits.RemoteMaxVideoDuration)
		resolved.Media.MaxDurationSeconds = clamped
		setActiveConstraint(resolved, "max_video_duration_seconds", clamped)
	}
	if value, ok := constraintInt64(constraints["max_video_size_bytes"]); ok && value > 0 {
		clamped := clampRemoteLimit(value, providerlimits.RemoteMaxVideoBytes)
		resolved.Media.MaxSizeBytes = clamped
		setActiveConstraint(resolved, "max_video_size_bytes", clamped)
	}
	if values := constraintStrings(constraints["allowed_mimes"]); len(values) > 0 {
		resolved.Media.AllowedMIMEs = values
		resolved.MediaShapes = mediaShapesFor(resolved.Profile, resolved.Media)
	}
}

func setActiveConstraint(resolved *ResolvedCapability, key string, value any) {
	if resolved.ActiveConstraints == nil {
		return
	}
	if _, exists := resolved.ActiveConstraints[key]; exists {
		resolved.ActiveConstraints[key] = value
	}
}

func clampRemoteLimit[T ~int | ~int64](reported, ceiling T) T {
	if ceiling > 0 && reported > ceiling {
		return ceiling
	}
	return reported
}

func constraintStrings(value any) []string {
	switch typed := value.(type) {
	case []string:
		return uniqueStrings(typed)
	case []any:
		values := make([]string, 0, len(typed))
		for _, item := range typed {
			if text, ok := item.(string); ok && strings.TrimSpace(text) != "" {
				values = append(values, text)
			}
		}
		return uniqueStrings(values)
	default:
		return nil
	}
}

func validateAccountConstraintSegment(resolved ResolvedCapability, segment ResolveSegment, settings, constraints map[string]any) []ValidationIssue {
	segmentIssues := validateCapability(
		resolved.Capability,
		segment.Body,
		segment.Title,
		segment.Description,
		segment.Media,
		mergeSegmentSettings(settings, segment.Settings),
	)
	for index := range segmentIssues {
		segmentIssues[index].SegmentID = segment.ID
		segmentIssues[index].Scope = SettingScopeSegment
		segmentIssues[index].ScopeID = segment.ID
		segmentIssues[index].OutputProfile = resolved.OutputProfile
	}
	if maxVideoSizeBytes, ok := constraintInt64(constraints["max_video_size_bytes"]); ok && maxVideoSizeBytes > 0 {
		maxVideoSizeBytes = clampRemoteLimit(maxVideoSizeBytes, providerlimits.RemoteMaxVideoBytes)
		for _, media := range segment.Media {
			if strings.HasPrefix(strings.ToLower(media.MimeType), "video/") &&
				media.Size > maxVideoSizeBytes &&
				!hasMediaValidationIssue(segmentIssues, media.ID, "media_size") {
				segmentIssues = append(segmentIssues, ValidationIssue{
					Severity:        "error",
					Code:            "media_size",
					Message:         "This video is too large for this account. Use a smaller file.",
					FallbackMessage: "This video is too large for this account. Use a smaller file.",
					Provider:        resolved.Provider,
					Profile:         resolved.Profile,
					OutputProfile:   resolved.OutputProfile,
					SegmentID:       segment.ID,
					Scope:           SettingScopeSegment,
					ScopeID:         segment.ID,
					MediaID:         media.ID,
					Field:           "media",
				})
			}
		}
	}
	return segmentIssues
}

func hasMediaValidationIssue(issues []ValidationIssue, mediaID, code string) bool {
	for _, issue := range issues {
		if issue.MediaID == mediaID && issue.Code == code {
			return true
		}
	}
	return false
}

func constraintInt(value any) (int, bool) {
	switch typed := value.(type) {
	case int:
		return typed, true
	case int64:
		return int(typed), true
	case float64:
		return int(typed), true
	case json.Number:
		parsed, err := typed.Int64()
		return int(parsed), err == nil
	default:
		return 0, false
	}
}

func constraintInt64(value any) (int64, bool) {
	switch typed := value.(type) {
	case int:
		return int64(typed), true
	case int64:
		return typed, true
	case float64:
		return int64(typed), true
	case json.Number:
		parsed, err := typed.Int64()
		return parsed, err == nil
	default:
		return 0, false
	}
}

func intendedMediaShape(intent, inputShape string) string {
	if inputShape != MediaShapeText {
		return inputShape
	}
	switch intent {
	case IntentShortVideo, IntentVideo:
		return MediaShapeVideo
	case IntentStory:
		return MediaShapeSingleImage
	default:
		return inputShape
	}
}

func normalizeIntent(intent string) string {
	switch strings.TrimSpace(intent) {
	case "", models.ContentProfileShortText, models.ContentProfileLinkShare, models.ContentProfileImagePost, models.ContentProfileCarousel:
		return IntentPost
	case models.ContentProfileLongVideo:
		return IntentVideo
	default:
		return strings.TrimSpace(intent)
	}
}

func resolveMediaShape(segments []ResolveSegment, sourceURL string) string {
	media := []MediaItem{}
	for _, segment := range segments {
		media = append(media, segment.Media...)
		if sourceURL == "" {
			sourceURL = segment.URL
		}
	}
	if len(media) == 0 {
		if strings.TrimSpace(sourceURL) != "" {
			return MediaShapeLink
		}
		return MediaShapeText
	}
	hasImage := false
	hasVideo := false
	hasDocument := false
	for _, item := range media {
		hasImage = hasImage || strings.HasPrefix(strings.ToLower(item.MimeType), "image/")
		hasVideo = hasVideo || strings.HasPrefix(strings.ToLower(item.MimeType), "video/")
		hasDocument = hasDocument || strings.HasPrefix(strings.ToLower(item.MimeType), "application/")
	}
	switch {
	case hasDocument:
		return MediaShapeDocument
	case hasImage && hasVideo:
		return MediaShapeMixedMedia
	case hasVideo:
		return MediaShapeVideo
	case len(media) > 1:
		return MediaShapeMultipleImage
	default:
		return MediaShapeSingleImage
	}
}

func settingApplies(setting SettingDefinition, intent, outputProfile, shape string) bool {
	return (len(setting.Intents) == 0 || slices.Contains(setting.Intents, intent)) &&
		(len(setting.OutputProfiles) == 0 || slices.Contains(setting.OutputProfiles, outputProfile)) &&
		(len(setting.MediaShapes) == 0 || slices.Contains(setting.MediaShapes, shape))
}

func groupSettings(settings []SettingDefinition) []ResolvedSettingGroup {
	order := []string{"content", "conversation", "distribution", "disclosure", "media_accessibility"}
	groups := make([]ResolvedSettingGroup, 0, len(order))
	for _, key := range order {
		group := ResolvedSettingGroup{Key: key}
		for _, setting := range settings {
			if setting.Group == key {
				group.Settings = append(group.Settings, setting)
			}
		}
		if len(group.Settings) > 0 {
			groups = append(groups, group)
		}
	}
	return groups
}

func hasErrorIssues(issues []ValidationIssue) bool {
	for _, issue := range issues {
		if issue.Severity == "error" {
			return true
		}
	}
	return false
}

func validationIssue(code, message, provider, profile, field string) ValidationIssue {
	return ValidationIssue{
		Severity:        "error",
		Code:            code,
		Message:         message,
		FallbackMessage: message,
		Provider:        provider,
		Profile:         profile,
		Field:           field,
	}
}

// ProviderTextLimit returns the provider's generic post limit when short text is
// supported, otherwise the conservative limit across its publication profiles.
func ProviderTextLimit(provider string) (int, bool) {
	provider = strings.ToLower(strings.TrimSpace(provider))
	if provider == ProviderX {
		// Legacy post validation has no connected-account context, so it must
		// keep X's standard limit. Account-aware publications use the resolver.
		return providerlimits.XStandardTextLimit, true
	}
	limit := 0
	for _, capability := range All() {
		if capability.Provider != provider || capability.TextLimit <= 0 {
			continue
		}
		if capability.Profile == models.ContentProfileShortText {
			return capability.TextLimit, true
		}
		if limit == 0 || capability.TextLimit < limit {
			limit = capability.TextLimit
		}
	}
	return limit, limit > 0
}

func Find(provider, profile string) (Capability, bool) {
	provider = strings.ToLower(strings.TrimSpace(provider))
	profile = strings.TrimSpace(profile)
	for _, capability := range All() {
		if capability.Provider == provider && capability.Profile == profile {
			return capability, true
		}
	}
	return Capability{}, false
}

func FindOutput(provider, outputProfile string) (Capability, bool) {
	provider = strings.ToLower(strings.TrimSpace(provider))
	outputProfile = strings.TrimSpace(outputProfile)
	for _, capability := range All() {
		if capability.Provider == provider && capability.OutputProfile == outputProfile {
			return capability, true
		}
	}
	return Capability{}, false
}

// DestinationTitle keeps internal post names out of image-only Stories.
// Explicit titles still reach validation so unsupported text isn't silently lost.
func DestinationTitle(provider, postName string, titles ...string) string {
	if provider == ProviderSnapchat {
		postName = ""
	}
	return textutil.FirstNonEmptyRaw(append(titles, postName)...)
}

func Validate(provider, profile, body, title, description string, media []MediaItem, settings map[string]any) []ValidationIssue {
	capability, ok := Find(provider, profile)
	if !ok {
		message := fmt.Sprintf("%s doesn't support this format. Choose another one.", ProviderDisplayName(provider))
		return []ValidationIssue{validationIssue("unsupported_profile", message, provider, profile, "profile")}
	}
	return validateCapability(capability, body, title, description, media, settings)
}

// NormalizeMediaTextLinkSettings removes native link fields that cannot be
// combined with media on providers that accept a URL in post text instead.
// It also keeps existing publications with stale settings publishable.
func NormalizeMediaTextLinkSettings(provider string, mediaCount int, settings map[string]any) map[string]any {
	if mediaCount == 0 || len(settings) == 0 {
		return settings
	}
	if !providerlimits.NativeLinkRuleFor(provider).StripStaleFields {
		return settings
	}
	if _, hasURL := settings["url"]; !hasURL {
		if _, hasLinkURL := settings["link_url"]; !hasLinkURL {
			return settings
		}
	}
	normalized := maps.Clone(settings)
	delete(normalized, "url")
	delete(normalized, "link_url")
	return normalized
}

// NormalizeResolvedSettings keeps stale native link fields from a previous
// destination format from failing capability resolution.
func NormalizeResolvedSettings(provider, profile string, settings map[string]any) map[string]any {
	if len(settings) == 0 || profile == models.ContentProfileLinkShare || !providerlimits.NativeLinkRuleFor(provider).StripStaleFields {
		return settings
	}
	var normalized map[string]any
	for _, key := range []string{"url", "link_url", "link_title", "link_description"} {
		if _, ok := settings[key]; !ok {
			continue
		}
		if normalized == nil {
			normalized = maps.Clone(settings)
		}
		delete(normalized, key)
	}
	if normalized != nil {
		return normalized
	}
	return settings
}

// ValidateSegmentOutput validates one segment of a destination whose segments
// together carry destinationMedia. Destination-scoped settings belong to the
// whole rendition, so they apply when the destination's combined media shape
// supports them, the same rule Resolve uses to offer them. Segment and media
// settings follow the segment's own shape. Adapters apply a media-only
// destination setting to the segments that carry media.
func ValidateSegmentOutput(provider, outputProfile, fallbackProfile, body, title, description string, media, destinationMedia []MediaItem, settings map[string]any) []ValidationIssue {
	if textcards.Supported(provider, outputProfile) {
		style, err := textcards.Parse(settings)
		if err == nil && style.Applies(provider, outputProfile, body, len(media)) {
			err = textcards.ValidateText(body)
		}
		if err != nil {
			return []ValidationIssue{validationIssue("text_card_invalid", err.Error(), provider, fallbackProfile, "text_card")}
		}
	}
	settings = NormalizeMediaTextLinkSettings(provider, len(media), settings)
	if capability, ok := segmentOutputCapability(provider, outputProfile, fallbackProfile, media, destinationMedia, settings); ok {
		return validateCapability(capability, body, title, description, media, settings)
	}
	return Validate(provider, fallbackProfile, body, title, description, media, settings)
}

// NormalizeSegmentOutputSettings returns the settings ValidateSegmentOutput
// judges for this segment, without the hidden ones. Publishing sends exactly
// these, so a value the composer hides is never validated away and then
// delivered to the provider anyway.
func NormalizeSegmentOutputSettings(provider, outputProfile, fallbackProfile string, media, destinationMedia []MediaItem, settings map[string]any) map[string]any {
	settings = NormalizeMediaTextLinkSettings(provider, len(media), settings)
	if capability, ok := segmentOutputCapability(provider, outputProfile, fallbackProfile, media, destinationMedia, settings); ok {
		return NormalizeSettings(capability, settings, len(media))
	}
	// A legacy rendition has no output profile to select a format from, so
	// settings for other formats cannot be told apart from ones the publisher
	// adds (such as a resolved link url). Settings whose dependencies are
	// unmet are still hidden for every format, so they are dropped.
	if capability, ok := Find(provider, fallbackProfile); ok {
		return withoutUnmetDependencies(capability.Settings, settings, len(media))
	}
	return settings
}

// segmentOutputCapability selects the output capability for a segment and
// keeps only the settings that apply to its content. Destination-scoped
// settings follow the destination's combined media shape; segment and media
// settings follow the segment's own shape.
func segmentOutputCapability(provider, outputProfile, fallbackProfile string, media, destinationMedia []MediaItem, settings map[string]any) (Capability, bool) {
	shape := resolveMediaShape([]ResolveSegment{{Media: media}}, settingsValue(settings, "url"))
	destinationShape := resolveMediaShape([]ResolveSegment{{Media: destinationMedia}}, settingsValue(settings, "url"))
	capability, ok := findOutputForValidation(provider, outputProfile, fallbackProfile, shape)
	if !ok {
		return Capability{}, false
	}
	intent := ""
	if len(capability.Intents) > 0 {
		intent = capability.Intents[0]
	}
	active := make([]SettingDefinition, 0, len(capability.Settings))
	for _, setting := range capability.Settings {
		settingShape := destinationShape
		if setting.Scope == SettingScopeSegment || setting.Scope == SettingScopeMediaItem {
			settingShape = shape
		}
		if settingApplies(setting, intent, capability.OutputProfile, settingShape) {
			active = append(active, setting)
		}
	}
	capability.Settings = active
	return capability, true
}

// providerSettingKeys lists every setting key any format of a provider
// declares, so normalization can tell a value left from another format or
// mode apart from a key the provider never offers.
var providerSettingKeys = sync.OnceValue(func() map[string]map[string]struct{} {
	keys := map[string]map[string]struct{}{}
	for _, capability := range All() {
		if keys[capability.Provider] == nil {
			keys[capability.Provider] = map[string]struct{}{}
		}
		for _, setting := range capability.Settings {
			keys[capability.Provider][setting.Key] = struct{}{}
		}
	}
	return keys
})

// NormalizeSettings drops provider settings the composer does not show for
// this content: keys the provider declares for another format, mode or media
// shape, and settings whose dependencies are unmet (for example TikTok Direct
// Post options in Upload mode). capability.Settings must hold only the
// settings that apply to the content. The user cannot see or change hidden
// values, so they must never block a post or reach the provider. Keys no
// format of the provider declares are kept and reported as unsupported.
func NormalizeSettings(capability Capability, settings map[string]any, mediaCount int) map[string]any {
	if len(settings) == 0 {
		return settings
	}
	active := make(map[string]SettingDefinition, len(capability.Settings))
	for _, setting := range capability.Settings {
		active[setting.Key] = setting
	}
	known := providerSettingKeys()[capability.Provider]
	var out map[string]any
	drop := func(key string) {
		if out == nil {
			out = make(map[string]any, len(settings))
			for existing, value := range settings {
				out[existing] = value
			}
		}
		delete(out, key)
	}
	for key := range settings {
		if _, ok := active[key]; ok {
			continue
		}
		// A format change must block an enabled disclosure, never publish without it.
		if capability.Provider == ProviderInstagram && (key == "paid_partnership" || key == "is_ai_generated") && settingBooleanValue(settings, key) {
			continue
		}
		if _, ok := known[key]; ok {
			drop(key)
		}
	}
	if out == nil {
		out = settings
	}
	return withoutUnmetDependencies(capability.Settings, out, mediaCount)
}

// withoutUnmetDependencies drops settings whose dependencies are unmet,
// repeating because dropping one can leave another's dependency unmet. The
// input map is not modified.
func withoutUnmetDependencies(definitions []SettingDefinition, settings map[string]any, mediaCount int) map[string]any {
	byKey := make(map[string]SettingDefinition, len(definitions))
	for _, setting := range definitions {
		byKey[setting.Key] = setting
	}
	current := settings
	copied := false
	for changed := true; changed; {
		changed = false
		for key := range current {
			if setting, ok := byKey[key]; ok && !settingDependenciesMet(setting, current, mediaCount) {
				if !copied {
					current = maps.Clone(current)
					copied = true
				}
				delete(current, key)
				changed = true
				break
			}
		}
	}
	return current
}

// mediaItemCapability selects the capability for one media item, keeping only
// the media-item settings that apply to that item's own shape.
func mediaItemCapability(provider, outputProfile, fallbackProfile string, media MediaItem) (Capability, bool) {
	shape := resolveMediaShape([]ResolveSegment{{Media: []MediaItem{media}}}, "")
	capability, ok := findOutputForValidation(provider, outputProfile, fallbackProfile, shape)
	if !ok {
		capability, ok = Find(provider, fallbackProfile)
	}
	if !ok {
		return Capability{}, false
	}
	intent := ""
	if len(capability.Intents) > 0 {
		intent = capability.Intents[0]
	}
	active := make([]SettingDefinition, 0, len(capability.Settings))
	for _, field := range capability.Settings {
		if field.Scope == SettingScopeMediaItem && settingApplies(field, intent, capability.OutputProfile, shape) {
			active = append(active, field)
		}
	}
	capability.Settings = active
	return capability, true
}

// NormalizeMediaItemSettings drops the media-item settings the composer hides
// for this item, such as image tags left on a video, before they are resolved
// or sent to the provider.
func NormalizeMediaItemSettings(provider, outputProfile, fallbackProfile string, media MediaItem, settings map[string]any) map[string]any {
	if capability, ok := mediaItemCapability(provider, outputProfile, fallbackProfile, media); ok {
		return NormalizeSettings(capability, settings, 1)
	}
	return settings
}

func ValidateMediaSettings(provider, outputProfile, fallbackProfile string, media MediaItem, settings map[string]any) []ValidationIssue {
	capability, ok := mediaItemCapability(provider, outputProfile, fallbackProfile, media)
	if !ok {
		return []ValidationIssue{validationIssue("unsupported_profile", fmt.Sprintf("%s does not support %s", provider, fallbackProfile), provider, fallbackProfile, "profile")}
	}
	active := capability.Settings
	settings = NormalizeSettings(capability, settings, 1)
	issues := validateUnsupportedSettings(capability, settings)
	for _, field := range active {
		value := settingsValue(settings, field.Key)
		if field.Required && settingDependenciesMet(field, settings, 1) && (value == "" || (field.Type == "boolean" && !settingBooleanValue(settings, field.Key))) {
			issues = append(issues, settingValidationIssue(capability, field, "setting_required", requiredSettingMessage(field)))
			continue
		}
		if value == "" || (field.Type == "boolean" && !settingBooleanValue(settings, field.Key)) {
			continue
		}
		issues = append(issues, validateSettingDefinition(capability, field, settings, 1)...)
	}
	for index := range issues {
		issues[index].MediaID = media.ID
		issues[index].Scope = SettingScopeMediaItem
		issues[index].ScopeID = media.ID
		if issues[index].FallbackMessage == "" {
			issues[index].FallbackMessage = issues[index].Message
		}
	}
	return issues
}

// findOutputForValidation resolves historical output-profile collisions using
// the content that is being validated. LinkedIn text and single-image
// renditions both used linkedin.post, so selecting the first catalog match
// incorrectly applied the text-only media limit to image posts.
func findOutputForValidation(provider, outputProfile, fallbackProfile, shape string) (Capability, bool) {
	provider = strings.ToLower(strings.TrimSpace(provider))
	outputProfile = strings.TrimSpace(outputProfile)
	fallbackProfile = strings.TrimSpace(fallbackProfile)

	var shapeMatch *Capability
	for _, candidate := range All() {
		if candidate.Provider != provider || candidate.OutputProfile != outputProfile {
			continue
		}
		if !slices.Contains(candidate.MediaShapes, shape) {
			continue
		}
		candidateCopy := candidate
		if candidate.Profile == fallbackProfile {
			return candidateCopy, true
		}
		if shapeMatch == nil {
			shapeMatch = &candidateCopy
		}
	}
	if shapeMatch != nil {
		return *shapeMatch, true
	}
	return Capability{}, false
}

// ValidateTextContent applies native content limits without requiring media or
// provider settings that the author will choose when completing the draft.
func ValidateTextContent(capability Capability, body, title, description string, settings map[string]any) []ValidationIssue {
	provider := capability.Provider
	profile := capability.Profile
	authoredDescription := description
	title = textutil.FirstNonEmpty(settingsValue(settings, "title"), title)
	description = textutil.FirstNonEmpty(description, settingsValue(settings, "description"))
	issues := []ValidationIssue{}
	if provider == ProviderSnapchat && strings.TrimSpace(body+title+description) != "" {
		return []ValidationIssue{validationIssue("text_unsupported", "Remove the text to publish a Snapchat image Story.", provider, profile, "body")}
	}
	if provider == ProviderYouTube {
		if err := providerlimits.ValidateYouTubeTitleCharacters(title); err != nil {
			issues = append(issues, ValidationIssue{Severity: "error", Code: "title_invalid", Message: err.Error(), Provider: provider, Profile: profile, Field: "title"})
		}
		value, field := body, "body"
		if setting := settingsValue(settings, "description"); setting != "" {
			value, field = setting, "settings.description"
		}
		if strings.TrimSpace(authoredDescription) != "" {
			value, field = authoredDescription, "description"
		}
		if err := providerlimits.ValidateYouTubeDescription(value); err != nil {
			issues = append(issues, ValidationIssue{Severity: "error", Code: "description_invalid", Message: err.Error(), Provider: provider, Profile: profile, Field: field})
		}
	} else if label, length := PostTextLength(provider, body, settings); capability.TextLimit > 0 && length > capability.TextLimit {
		issues = append(issues, ValidationIssue{Severity: "error", Code: "text_too_long", Message: OverTextLimit(label, length, capability.TextLimit), Provider: provider, Profile: profile, Field: "body"})
	}
	if capability.TitleRequired && strings.TrimSpace(title) == "" {
		issues = append(issues, ValidationIssue{Severity: "error", Code: "title_required", Message: "Title is required", Provider: provider, Profile: profile, Field: "title"})
	}
	if capability.DescriptionRequired && strings.TrimSpace(description) == "" {
		issues = append(issues, ValidationIssue{Severity: "error", Code: "description_required", Message: "Description is required", Provider: provider, Profile: profile, Field: "description"})
	}
	issues = append(issues, validateTextConstraint(capability, "body", body, capability.Content.Body)...)
	issues = append(issues, validateTextConstraint(capability, "title", title, capability.Content.Title)...)
	issues = append(issues, validateTextConstraint(capability, "description", description, capability.Content.Description)...)
	return append(issues, validateTitleDescriptionSettings(capability, title, description)...)
}

func validateTitleDescriptionSettings(capability Capability, title, description string) []ValidationIssue {
	issues := []ValidationIssue{}
	for _, field := range capability.Settings {
		var value string
		var requiredByContent bool
		switch field.Key {
		case "title":
			value = title
			requiredByContent = capability.TitleRequired
		case "description":
			value = description
			requiredByContent = capability.DescriptionRequired
		default:
			continue
		}
		if value == "" {
			if field.Required && !requiredByContent {
				issues = append(issues, settingValidationIssue(capability, field, "setting_required", requiredSettingMessage(field)))
			}
			continue
		}
		// Validate the effective authored text, rather than rereading a missing
		// setting when the value came from a canonical title or description.
		field.Dependencies, field.Conflicts = nil, nil
		issues = append(issues, validateSettingDefinition(capability, field, map[string]any{field.Key: value}, 0)...)
	}
	return issues
}

//nolint:gocyclo
func validateCapability(capability Capability, body, title, description string, media []MediaItem, settings map[string]any) []ValidationIssue {
	provider := capability.Provider
	profile := capability.Profile
	settings = NormalizeSettings(capability, settings, len(media))
	issues := ValidateAttachmentRequirement(provider, profile, media, settings)
	issues = append(issues, ValidateTextContent(capability, body, title, description, settings)...)
	if len(media) < capability.Media.MinCount {
		issues = append(issues, ValidationIssue{
			Severity: "error",
			Code:     "media_required",
			Message:  missingMediaMessage(capability),
			Provider: provider,
			Profile:  profile,
			Field:    "media",
		})
	} else if len(media) > capability.Media.MaxCount {
		issues = append(issues, ValidationIssue{
			Severity: "error",
			Code:     "media_count",
			Message:  mediaCountMessage(capability, media),
			Provider: provider,
			Profile:  profile,
			Field:    "media",
		})
	}
	if capability.Media.VideoExclusive && len(media) > 1 {
		for _, item := range media {
			if strings.HasPrefix(item.MimeType, "video/") {
				issues = append(issues, ValidationIssue{Severity: "error", Code: "video_exclusive", Message: "A video must be the only attachment in its post.", Provider: provider, Profile: profile, Field: "media", MediaID: item.ID})
				break
			}
		}
	}
	if provider == ProviderBluesky && len(media) > 1 {
		for _, item := range media {
			if strings.EqualFold(strings.TrimSpace(item.MimeType), "image/gif") {
				issues = append(issues, ValidationIssue{Severity: "error", Code: "gif_exclusive", Message: "A GIF must be the only attachment for Bluesky.", Provider: provider, Profile: profile, Field: "media", MediaID: item.ID})
				break
			}
		}
	}
	for _, item := range media {
		issues = append(issues, validateMediaItem(capability, item)...)
	}
	issues = append(issues, validateUnsupportedSettings(capability, settings)...)
	for _, field := range capability.Settings {
		if field.Key == "title" || field.Key == "description" {
			continue
		}
		value := settingsValue(settings, field.Key)
		if field.Required && settingDependenciesMet(field, settings, len(media)) && (value == "" || (field.Type == "boolean" && !settingBooleanValue(settings, field.Key))) {
			issues = append(issues, settingValidationIssue(capability, field, "setting_required", requiredSettingMessage(field)))
			continue
		}
		if value == "" || (field.Type == "boolean" && !settingBooleanValue(settings, field.Key)) {
			continue
		}
		issues = append(issues, validateSettingDefinition(capability, field, settings, len(media))...)
	}
	issues = append(issues, validateProviderSettings(provider, profile, len(media), settings)...)
	for index := range issues {
		if issues[index].FallbackMessage == "" {
			issues[index].FallbackMessage = issues[index].Message
		}
		if issues[index].OutputProfile == "" {
			issues[index].OutputProfile = capability.OutputProfile
		}
	}
	return issues
}

func acceptedMediaKinds(capability Capability) (hasImage, hasVideo bool) {
	for _, mimeType := range capability.Media.AllowedMIMEs {
		hasImage = hasImage || strings.HasPrefix(mimeType, "image/")
		hasVideo = hasVideo || strings.HasPrefix(mimeType, "video/")
	}
	return hasImage, hasVideo
}

func missingMediaMessage(capability Capability) string {
	hasImage, hasVideo := acceptedMediaKinds(capability)
	switch {
	case hasVideo && !hasImage && capability.Media.MinCount == 1:
		return "Add a video."
	case hasImage && !hasVideo && capability.Media.MinCount == 1:
		return "Add an image."
	case hasImage && hasVideo && capability.Media.MinCount == 1:
		return "Add an image or video."
	default:
		return fmt.Sprintf("Add at least %d images or videos.", capability.Media.MinCount)
	}
}

// mediaTypeName is the short name people know a file type by, such as WEBP.
func mediaTypeName(mimeType string) string {
	_, name, found := strings.Cut(strings.TrimSpace(mimeType), "/")
	if !found || name == "" {
		return "these"
	}
	name = strings.TrimPrefix(name, "x-")
	switch name {
	case "quicktime":
		name = "mov"
	case "svg+xml":
		name = "svg"
	}
	return strings.ToUpper(name)
}

func mediaCountMessage(capability Capability, media []MediaItem) string {
	if capability.Media.MaxCount > 0 {
		one, many := "image or video", "images or videos"
		if hasImage, hasVideo := acceptedMediaKinds(capability); hasImage && !hasVideo {
			one, many = "image", "images"
		} else if hasVideo && !hasImage {
			one, many = "video", "videos"
		}
		name := ProviderDisplayName(capability.Provider)
		if capability.Media.MaxCount == 1 {
			return fmt.Sprintf("%s takes one %s here. Remove the others.", name, one)
		}
		return fmt.Sprintf("%s takes up to %d %s here. Remove the extra ones.", name, capability.Media.MaxCount, many)
	}
	// Name the gap only when the built-in catalog proves no format of this
	// provider accepts the media. Connector catalogs are not known here.
	builtIn, supported := false, false
	for _, candidate := range All() {
		if candidate.Provider != capability.Provider {
			continue
		}
		builtIn = true
		supported = supported || mediaTypesAccepted(candidate.Media, media)
	}
	if supported || !builtIn {
		return "This format is text only. Remove the media or choose a format that supports it."
	}
	kind := "this media"
	if slices.ContainsFunc(media, func(item MediaItem) bool { return strings.HasPrefix(item.MimeType, "video/") }) {
		kind = "video"
	}
	return fmt.Sprintf("%s does not support %s. Remove it for this account.", ProviderDisplayName(capability.Provider), kind)
}

//nolint:gocyclo
func validateSettingDefinition(capability Capability, field SettingDefinition, settings map[string]any, mediaCount int) []ValidationIssue {
	issues := []ValidationIssue{}
	if field.UnavailableReason != "" {
		return []ValidationIssue{settingValidationIssue(capability, field, "setting_unavailable", field.UnavailableReason)}
	}
	for _, dependency := range field.Dependencies {
		if !settingConditionMatches(dependency, settings, mediaCount) {
			issues = append(issues, settingValidationIssue(capability, field, "setting_dependency", fmt.Sprintf("%s needs %s first", field.Label, settingLabel(dependency.Key))))
		}
	}
	for _, conflict := range field.Conflicts {
		if settingConditionMatches(conflict, settings, mediaCount) {
			issues = append(issues, settingValidationIssue(capability, field, "setting_conflict", fmt.Sprintf("%s can't be combined with %s. Remove one of them", field.Label, settingLabel(conflict.Key))))
		}
	}
	issues = append(issues, validateSettingRules(capability, field, settings, mediaCount)...)
	value := settingsValue(settings, field.Key)
	if field.Control == "media_tags" {
		return validateMediaTagsSetting(capability, field, value)
	}
	if len(field.Options) > 0 && !slices.Contains(field.Options, value) {
		issues = append(issues, settingValidationIssue(capability, field, "setting_option_invalid", fmt.Sprintf("Choose another option for %s", field.Label)))
	}
	if field.Control == "poll" || field.Type == "tags" {
		items := splitSettingItems(value)
		if field.Control == "poll" {
			items = strings.Split(value, "\n")
			for i := range items {
				items[i] = strings.TrimSpace(items[i])
			}
		}
		if field.Constraints.MinItems > 0 && len(items) < field.Constraints.MinItems {
			issues = append(issues, settingValidationIssue(capability, field, "setting_min_items", fmt.Sprintf("%s needs at least %d entries", field.Label, field.Constraints.MinItems)))
		}
		if field.Constraints.MaxItems > 0 && len(items) > field.Constraints.MaxItems {
			issues = append(issues, settingValidationIssue(capability, field, "setting_max_items", fmt.Sprintf("%s can have at most %d entries", field.Label, field.Constraints.MaxItems)))
		}
		for _, item := range items {
			if field.Constraints.MinLength > 0 && len([]rune(item)) < field.Constraints.MinLength {
				issues = append(issues, settingValidationIssue(capability, field, "setting_item_too_short", fmt.Sprintf("An entry in %s is too short", field.Label)))
				break
			}
			if field.Constraints.MaxLength > 0 && len([]rune(item)) > field.Constraints.MaxLength {
				issues = append(issues, settingValidationIssue(capability, field, "setting_item_too_long", fmt.Sprintf("An entry in %s is too long", field.Label)))
				break
			}
		}
		return issues
	}
	if field.Constraints.MinLength > 0 && len([]rune(value)) < field.Constraints.MinLength {
		issues = append(issues, settingValidationIssue(capability, field, "setting_too_short", fmt.Sprintf("%s is too short", field.Label)))
	}
	if field.Constraints.MaxLength > 0 && settingValueLength(capability.Provider, field.Key, value) > field.Constraints.MaxLength {
		issues = append(issues, settingValidationIssue(capability, field, "setting_too_long", fmt.Sprintf("%s is too long", field.Label)))
	}
	if field.Constraints.Minimum != nil || field.Constraints.Maximum != nil {
		number, err := strconv.ParseFloat(value, 64)
		if err != nil {
			issues = append(issues, settingValidationIssue(capability, field, "setting_number_invalid", fmt.Sprintf("%s must be a number", field.Label)))
		} else {
			if field.Constraints.Minimum != nil && number < *field.Constraints.Minimum {
				issues = append(issues, settingValidationIssue(capability, field, "setting_below_minimum", fmt.Sprintf("%s must be at least %v", field.Label, *field.Constraints.Minimum)))
			}
			if field.Constraints.Maximum != nil && number > *field.Constraints.Maximum {
				issues = append(issues, settingValidationIssue(capability, field, "setting_above_maximum", fmt.Sprintf("%s must be at most %v", field.Label, *field.Constraints.Maximum)))
			}
		}
	}
	if field.Constraints.Pattern != "" {
		// Pattern enforcement is intentionally limited to URL controls here;
		// catalog patterns are otherwise consumed by generated clients.
		if field.Type == "url" {
			parsed, err := url.Parse(value)
			if err != nil || parsed.Scheme == "" || parsed.Host == "" {
				issues = append(issues, settingValidationIssue(capability, field, "setting_url_invalid", fmt.Sprintf("Enter a full web address for %s, starting with https://", field.Label)))
			}
		}
	} else if field.Type == "url" {
		parsed, err := url.Parse(value)
		if err != nil || parsed.Scheme == "" || parsed.Host == "" {
			issues = append(issues, settingValidationIssue(capability, field, "setting_url_invalid", fmt.Sprintf("Enter a full web address for %s, starting with https://", field.Label)))
		}
	}
	if field.Constraints.LocalDateTime {
		if strings.ContainsAny(value, "Zz+") {
			issues = append(issues, settingValidationIssue(capability, field, "setting_local_datetime_invalid", fmt.Sprintf("Choose a date and time for %s", field.Label)))
		} else if _, err := time.Parse("2006-01-02T15:04", value); err != nil {
			issues = append(issues, settingValidationIssue(capability, field, "setting_local_datetime_invalid", fmt.Sprintf("Choose a date and time for %s", field.Label)))
		}
	}
	if field.Constraints.DateTime {
		if _, err := time.Parse(time.RFC3339, value); err != nil {
			issues = append(issues, settingValidationIssue(capability, field, "setting_datetime_invalid", fmt.Sprintf("Choose a date and time for %s", field.Label)))
		}
	}
	return issues
}

func settingValueLength(provider, key, value string) int {
	if provider == ProviderTikTok && key == "photo_title" {
		return providerlimits.UTF16Length(value)
	}
	return len([]rune(value))
}

// ValidateDefaultSettings checks only values supplied for a reusable preset.
// Missing required fields remain a decision for the publication that uses it.
// Null values clear stored settings and do not request a provider feature.
func ValidateDefaultSettings(capability Capability, scope string, values, context map[string]any) []ValidationIssue {
	fields := make(map[string]SettingDefinition, len(capability.Settings))
	for _, field := range capability.Settings {
		fields[field.Key] = field
	}
	issues := []ValidationIssue{}
	keys := make([]string, 0, len(values))
	for key := range values {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		value := values[key]
		if value == nil {
			continue
		}
		field, ok := fields[key]
		if !ok || field.Scope != scope {
			issues = append(issues, ValidationIssue{Severity: "error", Code: "unsupported_setting", Field: key, Message: settingLabel(key) + " can't be a default for this account"})
			continue
		}
		if field.PostOnly {
			issues = append(issues, settingValidationIssue(capability, field, "setting_requires_post", "Choose this setting on the post."))
			continue
		}
		if attachmentDependentDefault(field) {
			issues = append(issues, settingValidationIssue(capability, field, "setting_requires_post_media", "Choose media-specific settings on the post."))
			continue
		}
		if text, ok := value.(string); ok && text == "" {
			continue
		}
		if !validDefaultSettingType(field, value) {
			issues = append(issues, settingValidationIssue(capability, field, "setting_type_invalid", "Choose another value for "+field.Label))
			continue
		}
		validated := field
		validated.Dependencies = knownSettingConditions(field.Dependencies, fields)
		validated.Conflicts = knownSettingConditions(field.Conflicts, fields)
		issues = append(issues, validateSettingDefinition(capability, validated, context, 0)...)
	}
	return issues
}

func knownSettingConditions(conditions []SettingCondition, fields map[string]SettingDefinition) []SettingCondition {
	var known []SettingCondition
	for _, condition := range conditions {
		if _, exists := fields[condition.Key]; exists {
			known = append(known, condition)
		}
	}
	return known
}

func attachmentDependentDefault(field SettingDefinition) bool {
	if field.Type == "media" || strings.HasSuffix(field.Key, "_media_id") {
		return true
	}
	switch field.Control {
	case "media_picker", "captions_file", "cover_frame", "cover_index", "video_thumbnail":
		return true
	}
	for _, dependency := range field.Dependencies {
		if strings.HasSuffix(dependency.Key, "_media_id") {
			return true
		}
	}
	return false
}

func validDefaultSettingType(field SettingDefinition, value any) bool {
	switch field.Type {
	case "boolean":
		_, ok := value.(bool)
		return ok
	case "number":
		switch typed := value.(type) {
		case float64:
			return !math.IsNaN(typed) && !math.IsInf(typed, 0)
		case int, int64, json.Number:
			return true
		case string:
			number, err := strconv.ParseFloat(typed, 64)
			return err == nil && !math.IsNaN(number) && !math.IsInf(number, 0)
		default:
			return false
		}
	case "json":
		switch typed := value.(type) {
		case string:
			return json.Valid([]byte(typed))
		case map[string]any, []any:
			return true
		default:
			return false
		}
	default:
		_, ok := value.(string)
		return ok
	}
}

func validateTextConstraint(capability Capability, field, value string, constraint TextConstraint) []ValidationIssue {
	length := providerlimits.TextLength(capability.Provider, value)
	if capability.Provider == ProviderYouTube && (field == "title" || field == "alt_text") {
		length = len([]rune(value))
	}
	if constraint.Required && strings.TrimSpace(value) == "" {
		return []ValidationIssue{{Severity: "error", Code: field + "_required", Message: capabilityFieldLabel(field) + " is required", Provider: capability.Provider, Profile: capability.Profile, Field: field}}
	}
	if constraint.MinLength > 0 && length < constraint.MinLength {
		return []ValidationIssue{{Severity: "error", Code: field + "_too_short", Message: fmt.Sprintf("%s needs at least %d characters", capabilityFieldLabel(field), constraint.MinLength), Provider: capability.Provider, Profile: capability.Profile, Field: field}}
	}
	if constraint.MaxLength > 0 && length > constraint.MaxLength {
		return []ValidationIssue{{Severity: "error", Code: field + "_too_long", Message: OverTextLimit(capabilityFieldLabel(field), length, constraint.MaxLength), Provider: capability.Provider, Profile: capability.Profile, Field: field}}
	}
	if constraint.RecommendedMaxLength > 0 && length > constraint.RecommendedMaxLength {
		return []ValidationIssue{{Severity: "warning", Code: field + "_recommended_length", Message: fmt.Sprintf("%s works best at %d characters or fewer", capabilityFieldLabel(field), constraint.RecommendedMaxLength), Provider: capability.Provider, Profile: capability.Profile, Field: field}}
	}
	return nil
}

// PostTextLength is what counts against the network's text limit, with the name
// a message gives it. Mastodon measures the content warning together with the text.
func PostTextLength(provider, body string, settings map[string]any) (string, int) {
	length := providerlimits.TextLength(provider, body)
	if provider == ProviderMastodon {
		if warning := settingsValue(settings, "spoiler_text"); warning != "" {
			return "Text with its content warning", length + providerlimits.TextLength(provider, warning)
		}
	}
	return "Text", length
}

// OverTextLimit says how much to cut, not only that something has to go.
func OverTextLimit(label string, length, limit int) string {
	unit := "characters"
	if length-limit == 1 {
		unit = "character"
	}
	return fmt.Sprintf("%s is %s %s over the limit of %s", label, groupThousands(length-limit), unit, groupThousands(limit))
}

func groupThousands(value int) string {
	digits := strconv.Itoa(value)
	for i := len(digits) - 3; i > 0; i -= 3 {
		digits = digits[:i] + "," + digits[i:]
	}
	return digits
}

func capabilityFieldLabel(field string) string {
	field = strings.ReplaceAll(field, "_", " ")
	if field == "" {
		return "Field"
	}
	return strings.ToUpper(field[:1]) + field[1:]
}

// settingLabels names every setting key in the catalog the way the composer
// does. The first label in catalog order wins when networks word it differently.
var settingLabels = sync.OnceValue(func() map[string]string {
	labels := map[string]string{}
	for _, capability := range All() {
		for _, field := range capability.Settings {
			if labels[field.Key] == "" {
				labels[field.Key] = field.Label
			}
		}
	}
	return labels
})

// settingLabel turns a stored setting key into the words people see for it.
func settingLabel(key string) string {
	if label := settingLabels()[key]; label != "" {
		return label
	}
	return capabilityFieldLabel(key)
}

func unsupportedSettingMessage(provider, key string) string {
	return fmt.Sprintf("%s isn't available for this %s post. Remove it to continue.", settingLabel(key), ProviderDisplayName(provider))
}

func validateMediaTagsSetting(capability Capability, field SettingDefinition, value string) []ValidationIssue {
	var tags []map[string]interface{}
	if err := json.Unmarshal([]byte(value), &tags); err != nil {
		return []ValidationIssue{settingValidationIssue(capability, field, "setting_json_invalid", fmt.Sprintf("Add the tags for %s again", field.Label))}
	}
	if field.Constraints.MaxItems > 0 && len(tags) > field.Constraints.MaxItems {
		return []ValidationIssue{settingValidationIssue(capability, field, "setting_max_items", fmt.Sprintf("%s can have at most %d entries", field.Label, field.Constraints.MaxItems))}
	}
	requiredKey, requiredName := "username", "a username"
	if field.Key == "product_tags" {
		requiredKey, requiredName = "product_id", "a product"
	}
	issues := []ValidationIssue{}
	for _, tag := range tags {
		if strings.TrimSpace(fmt.Sprint(tag[requiredKey])) == "" {
			issues = append(issues, settingValidationIssue(capability, field, "setting_tag_value_required", fmt.Sprintf("Every tag in %s needs %s", field.Label, requiredName)))
			break
		}
		for _, coordinate := range []string{"x", "y"} {
			raw, exists := tag[coordinate]
			if !exists {
				if field.Key == "user_tags" {
					issues = append(issues, settingValidationIssue(capability, field, "setting_tag_coordinate_required", fmt.Sprintf("Place every tag in %s on the image", field.Label)))
				}
				continue
			}
			value, ok := raw.(float64)
			if !ok || value < 0 || value > 1 {
				issues = append(issues, settingValidationIssue(capability, field, "setting_tag_coordinate_invalid", fmt.Sprintf("Move every tag in %s inside the image", field.Label)))
			}
		}
	}
	return issues
}

func settingValidationIssue(capability Capability, field SettingDefinition, code, message string) ValidationIssue {
	return ValidationIssue{
		Severity:        "error",
		Code:            code,
		Message:         message,
		FallbackMessage: message,
		Parameters:      map[string]any{"setting": field.Key},
		Provider:        capability.Provider,
		Profile:         capability.Profile,
		OutputProfile:   capability.OutputProfile,
		Scope:           field.Scope,
		Field:           field.Key,
	}
}

func settingConditionMatches(condition SettingCondition, settings map[string]any, mediaCount int) bool {
	var value any
	present := false
	if condition.Key == "media" {
		value = mediaCount
		present = mediaCount > 0
	} else {
		value, present = settings[condition.Key]
		present = present && value != nil && strings.TrimSpace(fmt.Sprint(value)) != ""
	}
	switch condition.Operator {
	case "present":
		return present
	case "absent":
		return !present
	case "equals":
		return present && fmt.Sprint(value) == fmt.Sprint(condition.Value)
	case "not_equals":
		return !present || fmt.Sprint(value) != fmt.Sprint(condition.Value)
	case "in":
		expected, ok := condition.Value.([]string)
		return ok && slices.Contains(expected, fmt.Sprint(value))
	default:
		return false
	}
}

// validateSettingRules enforces the interaction rules a setting declares for
// clients: a setting that cannot be turned on, a choice that cannot be
// selected, and a toggle that needs at least one of its options. The caller
// only validates settings that hold a value, so each rule applies to an
// explicit choice.
func validateSettingRules(capability Capability, field SettingDefinition, settings map[string]any, mediaCount int) []ValidationIssue {
	issues := []ValidationIssue{}
	if anySettingConditionMatches(field.DisabledWhen, settings, mediaCount) {
		message := field.DisabledReason
		if message == "" {
			message = fmt.Sprintf("%s is not available with the current settings", field.Label)
		}
		issues = append(issues, settingValidationIssue(capability, field, "setting_disabled", message))
	}
	value := settingsValue(settings, field.Key)
	for _, rule := range field.OptionRules {
		if rule.Value == value && anySettingConditionMatches(rule.DisabledWhen, settings, mediaCount) {
			issues = append(issues, settingValidationIssue(capability, field, "setting_option_disabled", rule.Reason))
		}
	}
	if len(field.RequiresAnyOf) > 0 && field.Type == "boolean" {
		satisfied := false
		for _, key := range field.RequiresAnyOf {
			satisfied = satisfied || settingBooleanValue(settings, key)
		}
		if !satisfied {
			message := field.RequiresAnyOfMessage
			if message == "" {
				labels := make([]string, 0, len(field.RequiresAnyOf))
				for _, key := range field.RequiresAnyOf {
					labels = append(labels, settingLabel(key))
				}
				message = fmt.Sprintf("%s needs one of these: %s", field.Label, strings.Join(labels, ", "))
			}
			issues = append(issues, settingValidationIssue(capability, field, "setting_requires_any_of", message))
		}
	}
	return issues
}

func anySettingConditionMatches(conditions []SettingCondition, settings map[string]any, mediaCount int) bool {
	for _, condition := range conditions {
		if settingConditionMatches(condition, settings, mediaCount) {
			return true
		}
	}
	return false
}

func settingDependenciesMet(field SettingDefinition, settings map[string]any, mediaCount int) bool {
	for _, dependency := range field.Dependencies {
		if !settingConditionMatches(dependency, settings, mediaCount) {
			return false
		}
	}
	return true
}

func settingBooleanValue(settings map[string]any, key string) bool {
	// Issue #414: delegate to the shared settingx.Bool owner so the
	// capability preview agrees with what the provider adapters already
	// send for the same stored value. This deliberately changes two edge
	// cases versus the previous strconv.ParseBool rule: "yes"/"on" now
	// read true (adapters already sent them as enabled) and "t" now reads
	// false (adapters already sent it as disabled).
	return settingx.Bool(settings, key)
}

func splitSettingItems(value string) []string {
	items := strings.FieldsFunc(value, func(r rune) bool { return r == ',' || r == '\n' })
	out := make([]string, 0, len(items))
	for _, item := range items {
		if item = strings.TrimSpace(item); item != "" {
			out = append(out, item)
		}
	}
	return out
}

// validateUnsupportedSettings flags provider settings that are not in the
// capability catalog. Mention metadata is validated by the publication text
// owners, not the provider settings catalog. Null values clear stored settings
// and do not request a provider feature.
func validateUnsupportedSettings(capability Capability, settings map[string]any) []ValidationIssue {
	if len(settings) == 0 {
		return nil
	}
	known := map[string]struct{}{}
	for _, field := range capability.Settings {
		known[field.Key] = struct{}{}
	}
	issues := []ValidationIssue{}
	for key, value := range settings {
		key = strings.TrimSpace(key)
		if value == nil || key == "" || key == "attachment_requirement" || key == "mentions" || key == "caption_mentions" {
			continue
		}
		if _, ok := known[key]; ok {
			continue
		}
		if legacySettingSupported(capability.Provider, capability.Profile, key) {
			continue
		}
		if strings.TrimSpace(fmt.Sprint(value)) == "" {
			continue
		}
		issues = append(issues, ValidationIssue{
			Severity: "error",
			Code:     "unsupported_setting",
			Message:  unsupportedSettingMessage(capability.Provider, key),
			Provider: capability.Provider,
			Profile:  capability.Profile,
			Field:    key,
		})
	}
	return issues
}

// legacySettingSupported reports whether a retained historical setting key is
// still accepted for the provider profile even when it is absent from the
// current capability catalog.
func legacySettingSupported(provider, profile, key string) bool {
	switch provider {
	case ProviderX:
		return key == "quote_tweet_id"
	case ProviderBluesky:
		return key == "quote_uri" || key == "quote_cid" || key == "mention_dids"
	case ProviderInstagram:
		return providerlimits.InstagramOmitsCollaborators(profile) && key == "collaborators"
	case ProviderTikTok:
		return tiktokLegacySettingSupported(key)
	default:
		return false
	}
}

func validateProviderSettings(provider, profile string, mediaCount int, settings map[string]any) []ValidationIssue {
	switch provider {
	case ProviderX:
		return validateXSettings(profile, mediaCount, settings)
	case ProviderMastodon:
		return validateMastodonSettings(profile, mediaCount, settings)
	case ProviderTikTok:
		return validateTikTokSettings(profile, mediaCount, settings)
	case ProviderInstagram:
		return validateInstagramSettings(profile, settings)
	case ProviderYouTube:
		if _, field, err := providerlimits.ParseYouTubeLanguages(settings); err != nil {
			return []ValidationIssue{{Severity: "error", Code: "youtube_language_invalid", Message: err.Error(), Provider: provider, Profile: profile, Field: field}}
		}
		return nil
	case ProviderGoogleBusiness:
		return validateGoogleBusinessSettings(settings)
	default:
		return nil
	}
}

func validateGoogleBusinessSettings(settings map[string]any) []ValidationIssue {
	topic := strings.ToLower(strings.TrimSpace(settingx.String(settings, "topic_type")))
	if topic == "" {
		topic = "standard"
	}
	issues := []ValidationIssue{}
	if topic == "event" || topic == "offer" {
		issues = append(issues, validateGoogleBusinessEventSettings(settings)...)
	}
	if topic == "offer" {
		issues = append(issues, validateGoogleBusinessOfferSettings(settings)...)
	}
	return issues
}

func validateGoogleBusinessEventSettings(settings map[string]any) []ValidationIssue {
	issues := []ValidationIssue{}
	title := strings.TrimSpace(settingx.String(settings, "event_title"))
	if title == "" {
		issues = append(issues, ValidationIssue{
			Severity: "error", Code: "googlebusiness_event_title_required", Field: "event_title",
			Message: "Google Business Event and Offer posts require an event name.",
		})
	} else if utf8.RuneCountInString(title) > 58 {
		issues = append(issues, ValidationIssue{
			Severity: "error", Code: "googlebusiness_event_title_too_long", Field: "event_title",
			Message: "Google Business event names support at most 58 characters.",
		})
	}
	issues = append(issues, validateGoogleBusinessScheduleDates(settings)...)
	for _, timeField := range []struct{ key, label string }{
		{"event_start_time", "Start time"},
		{"event_end_time", "End time"},
	} {
		if raw := strings.TrimSpace(settingx.String(settings, timeField.key)); raw != "" {
			if _, err := time.Parse("15:04", raw); err != nil {
				issues = append(issues, ValidationIssue{
					Severity: "error", Code: "googlebusiness_" + timeField.key + "_invalid", Field: timeField.key,
					Message: timeField.label + " must use HH:MM format.",
				})
			}
		}
	}
	return issues
}

func validateGoogleBusinessScheduleDates(settings map[string]any) []ValidationIssue {
	issues := []ValidationIssue{}
	startRaw := strings.TrimSpace(settingx.String(settings, "event_start_date"))
	var startDate time.Time
	var hasStart bool
	if startRaw == "" {
		issues = append(issues, ValidationIssue{
			Severity: "error", Code: "googlebusiness_event_start_date_required", Field: "event_start_date",
			Message: "Google Business Event and Offer posts require a start date.",
		})
	} else if parsed, err := time.Parse("2006-01-02", startRaw); err != nil {
		issues = append(issues, ValidationIssue{
			Severity: "error", Code: "googlebusiness_event_start_date_invalid", Field: "event_start_date",
			Message: "Start date must use YYYY-MM-DD format.",
		})
	} else {
		startDate = parsed
		hasStart = true
	}
	if endRaw := strings.TrimSpace(settingx.String(settings, "event_end_date")); endRaw != "" {
		if parsedEnd, err := time.Parse("2006-01-02", endRaw); err != nil {
			issues = append(issues, ValidationIssue{
				Severity: "error", Code: "googlebusiness_event_end_date_invalid", Field: "event_end_date",
				Message: "End date must use YYYY-MM-DD format.",
			})
		} else if hasStart && parsedEnd.Before(startDate) {
			issues = append(issues, ValidationIssue{
				Severity: "error", Code: "googlebusiness_event_end_before_start", Field: "event_end_date",
				Message: "End date must be on or after the start date.",
			})
		}
	}
	return issues
}

func validateGoogleBusinessOfferSettings(settings map[string]any) []ValidationIssue {
	issues := []ValidationIssue{}
	cta := strings.ToLower(strings.TrimSpace(settingx.String(settings, "call_to_action")))
	if cta != "" && cta != "none" {
		issues = append(issues, ValidationIssue{
			Severity: "error", Code: "googlebusiness_offer_cta_unsupported", Field: "call_to_action",
			Message: "Google Business Offer posts cannot include a call-to-action button.",
		})
	}
	coupon := strings.TrimSpace(settingx.String(settings, "offer_coupon_code"))
	redeemURL := strings.TrimSpace(settingx.String(settings, "offer_redeem_url"))
	if coupon == "" && redeemURL == "" {
		issues = append(issues, ValidationIssue{
			Severity: "error", Code: "googlebusiness_offer_redemption_required", Field: "offer_coupon_code",
			Message: "Google Business Offer posts require a coupon code or redemption link.",
		})
	}
	if redeemURL != "" {
		parsed, err := url.Parse(redeemURL)
		if err != nil || (!strings.EqualFold(parsed.Scheme, "http") && !strings.EqualFold(parsed.Scheme, "https")) || parsed.Hostname() == "" || parsed.User != nil {
			issues = append(issues, ValidationIssue{
				Severity: "error", Code: "googlebusiness_offer_redeem_url_invalid", Field: "offer_redeem_url",
				Message: "Redemption link must be an absolute HTTP or HTTPS URL.",
			})
		}
	}
	return issues
}

func validateInstagramSettings(profile string, settings map[string]any) []ValidationIssue {
	issues := []ValidationIssue{}
	collaborators := providerlimits.InstagramCollaborators(settingsValue(settings, "collaborators"))
	if providerlimits.InstagramOmitsCollaborators(profile) && len(collaborators) > 0 {
		issues = append(issues, ValidationIssue{
			Severity: "warning", Code: "instagram_story_collaborators_omitted",
			Message:  "Instagram Stories do not support collaborators. OpenPost will publish the Story without them.",
			Provider: ProviderInstagram, Profile: profile, Field: "collaborators",
		})
	}
	for _, violation := range providerlimits.ValidateInstagramSettings(profile, settingBooleanValue(settings, "is_trial_reel"), collaborators) {
		if violation.Code == providerlimits.InstagramCollaboratorLimitExceeded {
			// The setting constraint exposes and validates this shared limit.
			continue
		}
		issues = append(issues, ValidationIssue{
			Severity: "error", Code: violation.Code, Message: violation.Message,
			Provider: ProviderInstagram, Profile: profile, Field: violation.Field,
		})
	}
	return issues
}

func validateXSettings(profile string, mediaCount int, settings map[string]any) []ValidationIssue {
	attachmentKinds := 0
	if mediaCount > 0 {
		attachmentKinds++
	}
	if settingsValue(settings, "quote_url") != "" || settingsValue(settings, "quote_tweet_id") != "" {
		attachmentKinds++
	}
	if settingsValue(settings, "poll_options") != "" {
		attachmentKinds++
	}
	if attachmentKinds <= 1 {
		return nil
	}
	return []ValidationIssue{{
		Severity: "error",
		Code:     "x_mutually_exclusive_attachment",
		Message:  "X posts can include only one of media, poll, or quote post.",
		Provider: ProviderX,
		Profile:  profile,
		Field:    "settings",
	}}
}

func validateMastodonSettings(profile string, mediaCount int, settings map[string]any) []ValidationIssue {
	if mediaCount == 0 || settingsValue(settings, "poll_options") == "" {
		return nil
	}
	return []ValidationIssue{{
		Severity: "error",
		Code:     "mastodon_poll_media_conflict",
		Message:  "Mastodon polls cannot be combined with media attachments.",
		Provider: ProviderMastodon,
		Profile:  profile,
		Field:    "poll_options",
	}}
}

//nolint:gocyclo
func validateMediaItem(capability Capability, item MediaItem) []ValidationIssue {
	issues := []ValidationIssue{}
	if len(capability.Media.AllowedMIMEs) > 0 && !mimeAllowed(item.MimeType, capability.Media.AllowedMIMEs) {
		issues = append(issues, ValidationIssue{Severity: "error", Code: "media_mime", Message: fmt.Sprintf("%s doesn't accept %s files here. Use another format.", ProviderDisplayName(capability.Provider), mediaTypeName(item.MimeType)), Provider: capability.Provider, Profile: capability.Profile, MediaID: item.ID})
	}
	if capability.Media.MaxSizeBytes > 0 && item.Size > capability.Media.MaxSizeBytes {
		issues = append(issues, ValidationIssue{Severity: "error", Code: "media_size", Message: fmt.Sprintf("This file is too large for %s. Use a smaller one.", ProviderDisplayName(capability.Provider)), Provider: capability.Provider, Profile: capability.Profile, MediaID: item.ID})
	}
	isBlueskyGIF := capability.Provider == ProviderBluesky && strings.EqualFold(strings.TrimSpace(item.MimeType), "image/gif")
	if strings.HasPrefix(item.MimeType, "image/") && !isBlueskyGIF && capability.Media.MaxImageSizeBytes > 0 && item.Size > capability.Media.MaxImageSizeBytes {
		issues = append(issues, ValidationIssue{
			Severity: "error", Code: "media_size",
			Message:    fmt.Sprintf("Image is %.2f MB; the maximum is %.2f MB. Resize or replace this image.", float64(item.Size)/1_000_000, float64(capability.Media.MaxImageSizeBytes)/1_000_000),
			Parameters: map[string]any{"size_bytes": item.Size, "max_size_bytes": capability.Media.MaxImageSizeBytes},
			Provider:   capability.Provider, Profile: capability.Profile, MediaID: item.ID,
		})
	}
	if strings.HasPrefix(item.MimeType, "image/") && capability.Media.MaxPixels > 0 && item.Width > 0 && item.Height > 0 && int64(item.Width) > capability.Media.MaxPixels/int64(item.Height) {
		issues = append(issues, ValidationIssue{Severity: "error", Code: "media_pixels_max", Message: fmt.Sprintf("This image has too many pixels for %s. Resize it to %.0f megapixels or less.", ProviderDisplayName(capability.Provider), math.Floor(float64(capability.Media.MaxPixels)/1_000_000)), Parameters: map[string]any{"max_pixels": capability.Media.MaxPixels}, Provider: capability.Provider, Profile: capability.Profile, MediaID: item.ID})
	}
	for _, boundary := range []struct {
		invalid bool
		code    string
		message string
	}{
		{capability.Media.MinWidth > 0 && item.Width < capability.Media.MinWidth, "media_width_min", fmt.Sprintf("Media width must be at least %d pixels", capability.Media.MinWidth)},
		{capability.Media.MaxWidth > 0 && item.Width > capability.Media.MaxWidth, "media_width_max", fmt.Sprintf("Media width must be at most %d pixels", capability.Media.MaxWidth)},
		{capability.Media.MinHeight > 0 && item.Height < capability.Media.MinHeight, "media_height_min", fmt.Sprintf("Media height must be at least %d pixels", capability.Media.MinHeight)},
		{capability.Media.MaxHeight > 0 && item.Height > capability.Media.MaxHeight, "media_height_max", fmt.Sprintf("Media height must be at most %d pixels", capability.Media.MaxHeight)},
		{capability.Media.MaxShortSide > 0 && item.Width > 0 && item.Height > 0 && min(item.Width, item.Height) > capability.Media.MaxShortSide, "media_short_side_max", fmt.Sprintf("Media is %dx%d; images support at most %d pixels on the shorter side", item.Width, item.Height, capability.Media.MaxShortSide)},
	} {
		if boundary.invalid {
			issues = append(issues, ValidationIssue{Severity: "error", Code: boundary.code, Message: boundary.message, Provider: capability.Provider, Profile: capability.Profile, MediaID: item.ID})
		}
	}
	if len(capability.Media.AllowedVideoCodecs) > 0 && !stringSliceContainsFold(capability.Media.AllowedVideoCodecs, item.VideoCodec) {
		issues = append(issues, ValidationIssue{Severity: "error", Code: "media_video_codec", Message: fmt.Sprintf("%s can't play this video format. Export it as an H.264 MP4.", ProviderDisplayName(capability.Provider)), Provider: capability.Provider, Profile: capability.Profile, MediaID: item.ID})
	}
	if len(capability.Media.AllowedAudioCodecs) > 0 && item.AudioCodec != "" && !stringSliceContainsFold(capability.Media.AllowedAudioCodecs, item.AudioCodec) {
		issues = append(issues, ValidationIssue{Severity: "error", Code: "media_audio_codec", Message: fmt.Sprintf("%s can't play this video's sound. Export it with AAC audio.", ProviderDisplayName(capability.Provider)), Provider: capability.Provider, Profile: capability.Profile, MediaID: item.ID})
	}
	if capability.Media.MaxFrameRate > 0 && item.FrameRate > capability.Media.MaxFrameRate {
		issues = append(issues, ValidationIssue{Severity: "error", Code: "media_frame_rate", Message: fmt.Sprintf("Export this video at %.4g frames per second or lower", capability.Media.MaxFrameRate), Provider: capability.Provider, Profile: capability.Profile, MediaID: item.ID})
	}
	if capability.Media.AudioPolicy == "required" && item.AudioChannels == 0 {
		issues = append(issues, ValidationIssue{Severity: "error", Code: "media_audio_required", Message: "This video needs sound", Provider: capability.Provider, Profile: capability.Profile, MediaID: item.ID})
	}
	if capability.Media.AudioPolicy == "forbidden" && item.AudioChannels > 0 {
		issues = append(issues, ValidationIssue{Severity: "error", Code: "media_audio_forbidden", Message: "Remove the sound from this video", Provider: capability.Provider, Profile: capability.Profile, MediaID: item.ID})
	}
	// Meta accepts alt_text on image containers only, so alt text on a
	// video carousel child is never projected to Instagram and stays
	// unvalidated there.
	if capability.Provider != ProviderInstagram || strings.HasPrefix(item.MimeType, "image/") {
		for _, issue := range validateTextConstraint(capability, "alt_text", item.AltText, capability.Content.AltText) {
			issue.MediaID = item.ID
			issues = append(issues, issue)
		}
	}
	if strings.HasPrefix(item.MimeType, "video/") && item.AnalysisStatus != "" && item.AnalysisStatus != "ready" && item.AnalysisStatus != "failed" {
		issues = append(issues, ValidationIssue{Severity: "error", Code: "media_analysis_pending", Message: "OpenPost is still checking this video. You can schedule it in a moment.", Provider: capability.Provider, Profile: capability.Profile, MediaID: item.ID})
	}
	if strings.HasPrefix(item.MimeType, "video/") && item.AnalysisStatus == "failed" {
		issues = append(issues, ValidationIssue{Severity: "error", Code: "media_analysis_failed", Message: textutil.FirstNonEmpty(item.AnalysisError, "OpenPost could not read this video. Upload it again or use another file."), Provider: capability.Provider, Profile: capability.Profile, MediaID: item.ID})
	}
	if capability.Media.MaxDurationSeconds > 0 && item.DurationMS > int64(capability.Media.MaxDurationSeconds)*1000 {
		issues = append(issues, ValidationIssue{Severity: "error", Code: "media_duration", Message: fmt.Sprintf("Video must be %d seconds or less", capability.Media.MaxDurationSeconds), Provider: capability.Provider, Profile: capability.Profile, MediaID: item.ID})
	}
	if capability.Provider == ProviderSnapchat {
		if !providerlimits.SnapchatStoryDimensions(item.Width, item.Height) {
			issues = append(issues, ValidationIssue{Severity: "error", Code: "media_aspect", Message: "Use a 9:16 JPEG for a Snapchat Story.", Provider: capability.Provider, Profile: capability.Profile, MediaID: item.ID})
		}
	} else if len(capability.Media.AspectRatios) > 0 && item.Width > 0 && item.Height > 0 && !ratioAllowed(item.Width, item.Height, capability.Media.AspectRatios) {
		issues = append(issues, ValidationIssue{Severity: "warning", Code: "media_aspect", Message: "Vertical or square media looks best here", Provider: capability.Provider, Profile: capability.Profile, MediaID: item.ID})
	}
	if shape := instagramFeedImageShape(capability, item); shape != "" {
		issues = append(issues, ValidationIssue{
			Severity: "error", Code: "media_image_aspect_range",
			Message:  fmt.Sprintf("This picture is too %s for Instagram. Crop it to a shape from %s to %s.", shape, providerlimits.InstagramTallestImage, providerlimits.InstagramWidestImage),
			Provider: capability.Provider, Profile: capability.Profile, MediaID: item.ID,
		})
	}
	if strings.HasPrefix(item.MimeType, "video/") && videoAspectRatioConstrained(capability.Media) {
		switch {
		case item.Width <= 0 || item.Height <= 0:
			issues = append(issues, ValidationIssue{
				Severity: "error", Code: "media_video_dimensions_missing",
				Message:  "OpenPost could not read this video's size. Upload it again.",
				Provider: capability.Provider, Profile: capability.Profile, MediaID: item.ID,
			})
		case !videoAspectRatioAllowed(item.Width, item.Height, capability.Media):
			issues = append(issues, ValidationIssue{
				Severity: "error", Code: "media_video_aspect_range",
				Message:  videoAspectRatioMessage(capability.Media),
				Provider: capability.Provider, Profile: capability.Profile, MediaID: item.ID,
			})
		}
	}
	if capability.Media.RequiresPublicURL && !item.PublicURLReady {
		issues = append(issues, ValidationIssue{Severity: "error", Code: "public_url_unreachable", Message: textutil.FirstNonEmpty(item.PublicURLError, "This account can only fetch media from a public web address. Ask your OpenPost admin to set OPENPOST_MEDIA_URL."), Provider: capability.Provider, Profile: capability.Profile, MediaID: item.ID})
	} else if !capability.Media.RequiresPublicURL && capability.Media.RequiresHTTPSFetchable && item.URL != "" {
		parsed, err := url.Parse(item.URL)
		if err != nil || parsed.Scheme != "https" || parsed.Host == "" {
			issues = append(issues, ValidationIssue{Severity: "error", Code: "https_media_required", Message: "This file's web address must start with https://", Provider: capability.Provider, Profile: capability.Profile, MediaID: item.ID})
		}
	}
	return issues
}

func stringSliceContainsFold(values []string, candidate string) bool {
	for _, value := range values {
		if strings.EqualFold(strings.TrimSpace(value), strings.TrimSpace(candidate)) {
			return true
		}
	}
	return false
}

func validationCategories(c Capability) []string {
	categories := []string{"media_count", "mime"}
	if c.Media.MaxDurationSeconds > 0 {
		categories = append(categories, "duration")
	}
	if len(c.Media.AspectRatios) > 0 {
		categories = append(categories, "aspect")
	}
	if c.Media.MinVideoAspectRatio != "" || c.Media.MaxVideoAspectRatio != "" {
		categories = append(categories, "video_aspect_range")
	}
	if acceptsDocument(c.Media.AllowedMIMEs) {
		categories = append(categories, "document")
	}
	if c.RequiresPublicMedia || c.Media.RequiresPublicURL {
		categories = append(categories, "public_url")
	}
	if c.TitleRequired {
		categories = append(categories, "title")
	}
	if c.DescriptionRequired {
		categories = append(categories, "description")
	}
	for _, setting := range c.Settings {
		if setting.Type == "media" && strings.Contains(setting.Key, "thumbnail") {
			categories = append(categories, "thumbnail")
			break
		}
	}
	if c.RequiresAppReview {
		categories = append(categories, "app_review")
	}
	return categories
}

func mimeAllowed(mimeType string, allowed []string) bool {
	mimeType = strings.ToLower(strings.TrimSpace(mimeType))
	for _, candidate := range allowed {
		candidate = strings.ToLower(candidate)
		if candidate == mimeType {
			return true
		}
		if strings.HasSuffix(candidate, "/*") && strings.HasPrefix(mimeType, strings.TrimSuffix(candidate, "*")) {
			return true
		}
	}
	return false
}

func ratioAllowed(width, height int, ratios []string) bool {
	actual := float64(width) / float64(height)
	for _, ratio := range ratios {
		switch ratio {
		case "9:16":
			if math.Abs(actual-(9.0/16.0)) < 0.08 {
				return true
			}
		case "1:1":
			if math.Abs(actual-1) < 0.08 {
				return true
			}
		case "16:9":
			if math.Abs(actual-(16.0/9.0)) < 0.08 {
				return true
			}
		}
	}
	return false
}

// instagramFeedImageShape says how a feed or carousel picture misses the shapes
// Instagram takes, or nothing when it fits. Stories take any shape.
func instagramFeedImageShape(capability Capability, item MediaItem) string {
	feed := capability.Profile == models.ContentProfileImagePost || capability.Profile == models.ContentProfileCarousel
	if capability.Provider != ProviderInstagram || !feed || !strings.HasPrefix(item.MimeType, "image/") {
		return ""
	}
	switch {
	case providerlimits.InstagramImageTooWide(item.Width, item.Height):
		return "wide"
	case providerlimits.InstagramImageTooTall(item.Width, item.Height):
		return "tall"
	}
	return ""
}

func videoAspectRatioAllowed(width, height int, constraint MediaConstraint) bool {
	actual := float64(width) / float64(height)
	if minimum, ok := parseAspectRatio(constraint.MinVideoAspectRatio); ok && actual < minimum {
		return false
	}
	if maximum, ok := parseAspectRatio(constraint.MaxVideoAspectRatio); ok && actual > maximum {
		return false
	}
	return true
}

func videoAspectRatioConstrained(constraint MediaConstraint) bool {
	return constraint.MinVideoAspectRatio != "" || constraint.MaxVideoAspectRatio != ""
}

func parseAspectRatio(value string) (float64, bool) {
	parts := strings.Split(value, ":")
	if len(parts) != 2 {
		return 0, false
	}
	width, widthErr := strconv.ParseFloat(parts[0], 64)
	height, heightErr := strconv.ParseFloat(parts[1], 64)
	if widthErr != nil || heightErr != nil || width <= 0 || height <= 0 {
		return 0, false
	}
	return width / height, true
}

func videoAspectRatioMessage(constraint MediaConstraint) string {
	if constraint.MinVideoAspectRatio != "" && constraint.MaxVideoAspectRatio != "" {
		return fmt.Sprintf("Video aspect ratio must be between %s and %s", constraint.MinVideoAspectRatio, constraint.MaxVideoAspectRatio)
	}
	if constraint.MinVideoAspectRatio != "" {
		return fmt.Sprintf("Video aspect ratio must be at least %s", constraint.MinVideoAspectRatio)
	}
	return fmt.Sprintf("Video aspect ratio must be at most %s", constraint.MaxVideoAspectRatio)
}

func acceptsDocument(allowed []string) bool {
	for _, mimeType := range allowed {
		switch strings.ToLower(strings.TrimSpace(mimeType)) {
		case "application/pdf",
			"application/msword",
			"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
			"application/vnd.ms-powerpoint",
			"application/vnd.openxmlformats-officedocument.presentationml.presentation":
			return true
		}
	}
	return false
}

func settingsValue(settings map[string]any, key string) string {
	if settings == nil {
		return ""
	}
	if value, ok := settings[key]; ok {
		return strings.TrimSpace(fmt.Sprint(value))
	}
	return ""
}

func linkSettings() []SettingDefinition {
	return []SettingDefinition{{Key: "url", Label: "URL", Type: "url", Control: "url", Required: true}}
}

func optionalLinkSettings(settings []SettingDefinition) []SettingDefinition {
	// Text posts may carry a link without requiring one or changing their format.
	return append([]SettingDefinition{{Key: "url", Label: "URL", Type: "url", Control: "url", MediaShapes: []string{MediaShapeText, MediaShapeLink}}}, settings...)
}

func xSettings() []SettingDefinition {
	return []SettingDefinition{
		{Key: "quote_url", Label: "Quote post", Type: "url", Control: "quote_url", MediaShapes: []string{MediaShapeText, MediaShapeLink}, Conflicts: []SettingCondition{{Key: "poll_options", Operator: "present"}}, Capability: "enterprise_quote", UnavailableReason: "Quote publishing requires X Enterprise API access."},
		{Key: "poll_options", Label: "Poll", Type: "textarea", Control: "poll", Scope: SettingScopeSegment, MediaShapes: []string{MediaShapeText}, Constraints: SettingConstraint{MinItems: 2, MaxItems: 4, MinLength: 1, MaxLength: 25}, Conflicts: []SettingCondition{{Key: "media", Operator: "present"}, {Key: "quote_url", Operator: "present"}}, Help: "Add 2–4 options. Polls cannot include media or a quote."},
		{Key: "poll_duration_minutes", Label: "Poll duration", Type: "number", Scope: SettingScopeSegment, Constraints: SettingConstraint{Minimum: float64Pointer(5), Maximum: float64Pointer(10080)}, Dependencies: []SettingCondition{{Key: "poll_options", Operator: "present"}}},
		{Key: "reply_settings", Label: "Who can reply", Type: "select", Options: []string{"following", "mentionedUsers", "subscribers", "verified"}},
		{Key: "community_id", Label: "Community", Type: "select", Control: "remote_picker", OptionsSource: "x_communities", Capability: "communities", UnavailableReason: "X has not granted this account access to Community publishing options."},
		{Key: "location_id", Label: "Location", Type: "select", Control: "remote_picker", OptionsSource: "x_locations", Capability: "geo", UnavailableReason: "X has not granted this account access to location publishing options."},
		{Key: "paid_partnership", Label: "Paid partnership", Type: "boolean"},
		{Key: "made_with_ai", Label: "Made with AI", Type: "boolean"},
		{Key: "tagged_users", Label: "Tag people", Type: "tags", Control: "user_picker", Scope: SettingScopeMediaItem, MediaShapes: []string{MediaShapeSingleImage, MediaShapeMultipleImage}, Constraints: SettingConstraint{MaxItems: providerlimits.XPostMaxTaggedUsers}, Help: "Tag up to 10 people per post. Enter X handles or numeric X user IDs, separated by commas; handles are resolved when publishing."},
	}
}

func fediverseStatusSettings(pollUnavailableReason, pollHelp string) []SettingDefinition {
	return []SettingDefinition{
		{Key: "visibility", Label: "Visibility", Type: "select", Options: []string{"public", "unlisted", "private", "direct"}},
		{Key: "spoiler_text", Label: "Content warning", Type: "text"},
		{Key: "sensitive", Label: "Sensitive media", Type: "boolean"},
		{Key: "language", Label: "Language", Type: "tags", Control: "language", Help: "BCP 47 language tag."},
		{Key: "poll_options", Label: "Poll", Type: "textarea", Control: "poll", Scope: SettingScopeSegment, MediaShapes: []string{MediaShapeText}, Constraints: SettingConstraint{MinItems: 2, MaxItems: 4}, Conflicts: []SettingCondition{{Key: "media", Operator: "present"}}, UnavailableReason: pollUnavailableReason, Help: pollHelp},
		{Key: "poll_expires_in_seconds", Label: "Poll duration", Type: "number", Scope: SettingScopeSegment, Dependencies: []SettingCondition{{Key: "poll_options", Operator: "present"}}},
		{Key: "poll_multiple", Label: "Allow multiple choices", Type: "boolean", Scope: SettingScopeSegment, Dependencies: []SettingCondition{{Key: "poll_options", Operator: "present"}}},
		{Key: "poll_hide_totals", Label: "Hide totals until the poll ends", Type: "boolean", Scope: SettingScopeSegment, Dependencies: []SettingCondition{{Key: "poll_options", Operator: "present"}}},
	}
}

func mastodonSettings() []SettingDefinition {
	return append(fediverseStatusSettings("", "Poll limits come from the connected Mastodon server."),
		SettingDefinition{Key: "quote_url", Label: "Quote post", Type: "url", Control: "quote_url", Capability: "quote_policy", UnavailableReason: "The connected instance has not advertised a compatible quote-post API."},
		SettingDefinition{Key: "interaction_policy", Label: "Who can interact", Type: "select", Capability: "interaction_policy", UnavailableReason: "The connected instance has not advertised interaction policies."},
		SettingDefinition{Key: "focal_point", Label: "Focal point", Type: "text", Control: "focal_point", Scope: SettingScopeMediaItem},
	)
}

func pixelfedSettings() []SettingDefinition {
	return fediverseStatusSettings("Poll publishing is not verified for Pixelfed.", "Choose a text version or post without the poll.")
}

func peertubeSettings() []SettingDefinition {
	return []SettingDefinition{
		{Key: "channel", Label: "Channel", Type: "select", Control: "remote_picker", OptionsSource: "peertube_channels", Required: true, Help: "The PeerTube channel this video is published to."},
		{Key: "title", Label: "Title", Type: "text", MediaShapes: []string{MediaShapeVideo}, Required: true},
		{Key: "description", Label: "Description", Type: "textarea", MediaShapes: []string{MediaShapeVideo}},
		{Key: "privacy", Label: "Privacy", Type: "select", Options: []string{"public", "unlisted", "private", "internal"}},
		{Key: "language", Label: "Language", Type: "tags", Control: "language", Help: "ISO 639 language code."},
		{Key: "category", Label: "Category", Type: "select", Control: "remote_picker", OptionsSource: "peertube_categories"},
		{Key: "licence", Label: "Licence", Type: "select", Control: "remote_picker", OptionsSource: "peertube_licences"},
		{Key: "tags", Label: "Tags", Type: "tags", Help: "Up to 5 tags, 2-30 characters each."},
		{Key: "nsfw", Label: "Sensitive content", Type: "boolean"},
		{Key: "nsfw_summary", Label: "Sensitivity details", Type: "text", Dependencies: []SettingCondition{{Key: "nsfw", Operator: "equals", Value: true}}},
		{Key: "comments_policy", Label: "Comments", Type: "select", Options: []string{"enabled", "disabled", "approval"}},
		{Key: "download_enabled", Label: "Allow downloads", Type: "boolean"},
		{Key: "support", Label: "Support text", Type: "text"},
		{Key: "caption_language", Label: "Caption language", Type: "tags", Control: "language", MediaShapes: []string{MediaShapeVideo}},
	}
}

func communitySettings(optionsSource string) []SettingDefinition {
	return []SettingDefinition{
		{Key: "community", Label: "Community", Type: "select", Control: "remote_picker", OptionsSource: optionsSource, Required: true, Help: "Required. Search, paste a community address (!name@host), or choose a saved destination."},
		{Key: "title", Label: "Title", Type: "text", Required: true, Help: "Required. Write a title for that community."},
		{Key: "body", Label: "Body", Type: "textarea", Help: "Markdown-capable discussion text."},
		{Key: "url", Label: "Link", Type: "url", Help: "Optional link for link and image posts."},
		{Key: "nsfw", Label: "NSFW", Type: "boolean"},
		{Key: "language_id", Label: "Language ID", Type: "number", Help: "Numeric language ID on the connected instance, when the community requires one."},
	}
}

func lemmySettings() []SettingDefinition {
	return communitySettings("lemmy_communities")
}

func piefedSettings() []SettingDefinition {
	return communitySettings("piefed_communities")
}

// devnullSettings returns the composer settings for dev/null. The CLI commit
// contract takes only body text, an optional reply reference, and images:
// link cards unfurl server-side from the first URL. A first comment uses the
// same signed reply contract after the parent commit has been published.
func devnullSettings() []SettingDefinition {
	return []SettingDefinition{
		{Key: "first_comment", Label: "First comment", Type: "textarea", Control: "follow_up", Scope: SettingScopeSegment},
	}
}

func blueskySettings() []SettingDefinition {
	return []SettingDefinition{
		{Key: "link_url", Label: "Link card URL", Type: "url"},
		{Key: "link_title", Label: "Link card title", Type: "text"},
		{Key: "link_description", Label: "Link card description", Type: "textarea"},
		{Key: "quote_url", Label: "Quote post", Type: "url", Control: "quote_url"},
		{Key: "languages", Label: "Languages", Type: "tags", Control: "language"},
		{Key: "self_labels", Label: "Content labels", Type: "tags", Control: "chips", Options: []string{"porn", "sexual", "nudity", "graphic-media"}},
		{Key: "reply_gate", Label: "Who can reply", Type: "select", Options: []string{"everyone", "mentioned", "following", "followers", "nobody"}},
		{Key: "thread_gate", Label: "Thread replies", Type: "select", Scope: SettingScopeSegment, Options: []string{"inherit", "everyone", "mentioned", "following", "followers", "nobody"}},
	}
}

func linkedinSettings() []SettingDefinition {
	return []SettingDefinition{
		{Key: "visibility", Label: "Visibility", Type: "select", Options: []string{"PUBLIC", "CONNECTIONS"}},
		{Key: "reshare_disabled", Label: "Disable reshares", Type: "boolean"},
		{Key: "poll_options", Label: "Poll", Type: "textarea", Control: "poll", Scope: SettingScopeSegment, MediaShapes: []string{MediaShapeText}, Constraints: SettingConstraint{MinItems: 2, MaxItems: 4, MaxLength: 30}, Conflicts: []SettingCondition{{Key: "media", Operator: "present"}}, Capability: "polls"},
		{Key: "poll_question", Label: "Poll question", Type: "text", Scope: SettingScopeSegment, Constraints: SettingConstraint{MaxLength: 140}, Dependencies: []SettingCondition{{Key: "poll_options", Operator: "present"}}},
		{Key: "poll_duration", Label: "Poll duration", Type: "select", Scope: SettingScopeSegment, Options: providerlimits.LinkedInPollDurationOptions(), Dependencies: []SettingCondition{{Key: "poll_options", Operator: "present"}}},
		{Key: "article_title", Label: "Article title", Type: "text"},
		{Key: "article_description", Label: "Article description", Type: "textarea"},
		{Key: "thumbnail_media_id", Label: "Video thumbnail", Type: "media", Control: "media_picker", MediaShapes: []string{MediaShapeVideo}, UnavailableReason: "LinkedIn does not expose thumbnail upload for this publishing flow."},
		{Key: "caption_media_id", Label: "Caption file", Type: "media", Control: "captions_file", MediaShapes: []string{MediaShapeVideo}, UnavailableReason: "LinkedIn does not expose caption upload for this publishing flow."},
		{Key: "first_comment", Label: "First comment", Type: "textarea", Control: "follow_up", Scope: SettingScopeSegment},
	}
}

func facebookSettings() []SettingDefinition {
	return []SettingDefinition{
		{Key: "url", Label: "URL", Type: "url"},
		{Key: "text_format_preset_id", Label: "Text background", Type: "select", Control: "remote_picker", OptionsSource: "facebook_text_presets", MediaShapes: []string{MediaShapeText}, UnavailableReason: "The connected Page has not returned text background presets."},
		{Key: "video_title", Label: "Video title", Type: "text", MediaShapes: []string{MediaShapeVideo}},
		{Key: "video_description", Label: "Video description", Type: "textarea", MediaShapes: []string{MediaShapeVideo}},
		{Key: "thumbnail_media_id", Label: "Thumbnail", Type: "media", Control: "media_picker", MediaShapes: []string{MediaShapeVideo}, Intents: []string{IntentShortVideo, IntentVideo}, Constraints: SettingConstraint{Accept: []string{"image/jpeg", "image/png"}}},
		{Key: "first_comment", Label: "First comment", Type: "textarea", Control: "follow_up", Scope: SettingScopeSegment},
		{Key: "share_to_feed", Label: "Share Reel to feed", Type: "boolean", Intents: []string{IntentShortVideo}},
		{Key: "is_ai_generated", Label: "AI-generated content", Type: "boolean", Intents: []string{IntentShortVideo}},
	}
}

func instagramSettings(profile string) []SettingDefinition {
	settings := []SettingDefinition{
		{Key: "is_trial_reel", Label: "Trial Reel", Type: "boolean", Intents: []string{IntentShortVideo}},
		{Key: "graduation_strategy", Label: "Trial graduation", Type: "select", Required: true, Intents: []string{IntentShortVideo}, Options: []string{"MANUAL", "SS_PERFORMANCE"}, Dependencies: []SettingCondition{{Key: "is_trial_reel", Operator: "equals", Value: true}}},
	}
	if providerlimits.InstagramPaidPartnershipSupported(profile) {
		settings = append(settings, SettingDefinition{Key: "paid_partnership", Label: "Paid partnership", Type: "boolean", PostOnly: true})
	}
	if providerlimits.InstagramAIGeneratedSupported(profile) {
		settings = append(settings, SettingDefinition{Key: "is_ai_generated", Label: "AI-generated content", Type: "boolean", PostOnly: true})
	}
	if !providerlimits.InstagramOmitsCollaborators(profile) {
		settings = append(settings, SettingDefinition{
			Key: "collaborators", Label: "Collaborators", Type: "tags", Control: "user_picker",
			Constraints: SettingConstraint{MaxItems: providerlimits.InstagramMaxCollaborators},
		})
	}
	settings = append(settings,
		SettingDefinition{Key: "location_id", Label: "Location", Type: "select", Control: "remote_picker", OptionsSource: "instagram_locations"},
		SettingDefinition{Key: "user_tags", Label: "Tag people", Type: "json", Control: "media_tags", Scope: SettingScopeMediaItem, MediaShapes: []string{MediaShapeSingleImage, MediaShapeMultipleImage}, Constraints: SettingConstraint{MaxItems: 20}},
		SettingDefinition{Key: "product_tags", Label: "Tag products", Type: "json", Control: "media_tags", Scope: SettingScopeMediaItem, MediaShapes: []string{MediaShapeSingleImage, MediaShapeMultipleImage}, Constraints: SettingConstraint{MaxItems: 5}, Capability: "product_tags", UnavailableReason: "Product tags require an eligible Instagram Shopping account."},
		SettingDefinition{Key: "cover_media_id", Label: "Cover image", Type: "media", Control: "media_picker", Intents: []string{IntentShortVideo}},
		SettingDefinition{Key: "thumbnail_timestamp_ms", Label: "Cover frame", Type: "number", Control: "cover_frame", Intents: []string{IntentShortVideo}},
		SettingDefinition{Key: "share_to_feed", Label: "Share Reel to feed", Type: "boolean", Intents: []string{IntentShortVideo}},
		SettingDefinition{Key: "first_comment", Label: "First comment", Type: "textarea", Control: "follow_up", Scope: SettingScopeSegment},
	)
	return settings
}

func threadsSettings() []SettingDefinition {
	return []SettingDefinition{
		{Key: "poll_options", Label: "Poll", Type: "textarea", Control: "poll", Scope: SettingScopeSegment, MediaShapes: []string{MediaShapeText}, Constraints: SettingConstraint{MinItems: 2, MaxItems: 4, MinLength: 1, MaxLength: 25}, Conflicts: []SettingCondition{{Key: "url", Operator: "present"}}},
		{Key: "text_attachment_plaintext", Label: "Text attachment", Type: "textarea", Control: "long_text", MediaShapes: []string{MediaShapeText}, Constraints: SettingConstraint{MaxLength: 10000}, Conflicts: []SettingCondition{{Key: "poll_options", Operator: "present"}, {Key: "url", Operator: "present"}, {Key: "gif_id", Operator: "present"}}, Help: "Add up to 10,000 characters as a long-form text attachment."},
		{Key: "text_attachment_link_url", Label: "Text attachment link", Type: "url", Control: "quote_url", MediaShapes: []string{MediaShapeText}, Dependencies: []SettingCondition{{Key: "text_attachment_plaintext", Operator: "present"}}, Conflicts: []SettingCondition{{Key: "url", Operator: "present"}}},
		{Key: "gif_id", Label: "GIF", Type: "select", Control: "gif_picker", MediaShapes: []string{MediaShapeText}, Conflicts: []SettingCondition{{Key: "poll_options", Operator: "present"}, {Key: "url", Operator: "present"}, {Key: "text_attachment_plaintext", Operator: "present"}}, Capability: "gif_search", UnavailableReason: "GIF attachments require a configured GIPHY search provider."},
		{Key: "reply_control", Label: "Who can reply", Type: "select", Options: []string{"everyone", "accounts_you_follow", "mentioned_only", "parent_post_author_only", "followers_only"}},
		{Key: "topic_tag", Label: "Topic", Type: "text"},
		{Key: "location_id", Label: "Location", Type: "select", Control: "remote_picker", OptionsSource: "threads_locations"},
		{Key: "spoiler", Label: "Mark media as a spoiler", Type: "boolean", MediaShapes: []string{MediaShapeSingleImage, MediaShapeMultipleImage, MediaShapeVideo, MediaShapeMixedMedia}},
		{Key: "ghost_post", Label: "Ghost post", Type: "boolean", Capability: "ghost_posts", UnavailableReason: "Ghost posts are not available for this connected account."},
		{Key: "reply_approvals", Label: "Require reply approval", Type: "boolean", Capability: "reply_approvals", UnavailableReason: "Reply approvals are not available for this connected account."},
	}
}

func pinterestSettings() []SettingDefinition {
	return []SettingDefinition{
		{Key: "board_id", Label: "Board", Type: "select", Control: "remote_picker", Required: true, OptionsSource: "pinterest_boards"},
		{Key: "section_id", Label: "Board section", Type: "select", Control: "remote_picker", OptionsSource: "pinterest_sections", Dependencies: []SettingCondition{{Key: "board_id", Operator: "present"}}},
		{Key: "pin_title", Label: "Pin title", Type: "text", Constraints: SettingConstraint{MaxLength: 100}},
		{Key: "destination_link", Label: "Destination link", Type: "url"},
		{Key: "cover_media_id", Label: "Cover image", Type: "media", Control: "media_picker", Intents: []string{IntentShortVideo}, MediaShapes: []string{MediaShapeVideo}, Required: true, Constraints: SettingConstraint{Accept: []string{"image/jpeg", "image/png"}}},
		{Key: "alt_text", Label: "Alt text", Type: "textarea", Scope: SettingScopeMediaItem, Constraints: SettingConstraint{MaxLength: 500}},
		{Key: "is_ai_generated", Label: "AI-generated content", Type: "boolean"},
	}
}

func googlebusinessSettings() []SettingDefinition {
	eventOrOffer := []SettingCondition{{Key: "topic_type", Operator: "in", Value: []string{"event", "offer"}}}
	return []SettingDefinition{
		{Key: "location_id", Label: "Location", Type: "select", Control: "remote_picker", Required: true, OptionsSource: "googlebusiness_locations"},
		{Key: "topic_type", Label: "Post type", Type: "select", Default: "standard", Options: []string{"standard", "event", "offer"}, Help: "Google accepts What's New, Event, and Offer local posts."},
		{Key: "language_code", Label: "Language", Type: "text", Control: "language", Default: "en-US"},
		{Key: "call_to_action", Label: "Button", Type: "select", Default: "none", Options: []string{"none", "book", "order", "shop", "learn_more", "sign_up", "call"}, Help: "Offer posts carry no button because Google ignores it on that type."},
		{Key: "action_url", Label: "Button link", Type: "url", Dependencies: []SettingCondition{{Key: "call_to_action", Operator: "present"}, {Key: "call_to_action", Operator: "not_equals", Value: "none"}, {Key: "call_to_action", Operator: "not_equals", Value: "call"}}},
		{Key: "event_title", Label: "Event name", Type: "text", Constraints: SettingConstraint{MaxLength: 58}, Dependencies: eventOrOffer},
		{Key: "event_start_date", Label: "Start date", Type: "date", Dependencies: eventOrOffer},
		{Key: "event_start_time", Label: "Start time", Type: "time", Dependencies: eventOrOffer},
		{Key: "event_end_date", Label: "End date", Type: "date", Dependencies: eventOrOffer},
		{Key: "event_end_time", Label: "End time", Type: "time", Dependencies: eventOrOffer},
		{Key: "offer_coupon_code", Label: "Coupon code", Type: "text", Dependencies: []SettingCondition{{Key: "topic_type", Operator: "equals", Value: "offer"}}},
		{Key: "offer_redeem_url", Label: "Redemption link", Type: "url", Dependencies: []SettingCondition{{Key: "topic_type", Operator: "equals", Value: "offer"}}},
		{Key: "offer_terms", Label: "Offer terms", Type: "textarea", Dependencies: []SettingCondition{{Key: "topic_type", Operator: "equals", Value: "offer"}}},
	}
}

func telegramSettings() []SettingDefinition {
	return []SettingDefinition{
		{Key: "chat_id", Label: "Chat", Type: "select", Control: "remote_picker", Required: true, OptionsSource: "telegram_chats"},
		{Key: "disable_notification", Label: "Send silently", Type: "boolean"},
		{Key: "protect_content", Label: "Protect forwarding", Type: "boolean"},
	}
}

func discordSettings() []SettingDefinition {
	return []SettingDefinition{
		{Key: "channel_id", Label: "Channel", Type: "select", Control: "remote_picker", OptionsSource: "discord_channels"},
		{Key: "embed", Label: "Embed", Type: "json", Control: "structured_editor", Help: "Add a title, description, image, or other details alongside your message."},
		{Key: "mention_policy", Label: "Mentions", Legacy: true, Type: "select", Default: "none", Options: []string{"none", "selected", "everyone"}, Dependencies: []SettingCondition{{Key: "channel_id", Operator: "present"}}},
		{Key: "mention_user_ids", Label: "Mention person", Legacy: true, Type: "select", Control: "remote_picker", OptionsSource: "discord_members", Dependencies: []SettingCondition{{Key: "mention_policy", Operator: "equals", Value: "selected"}, {Key: "channel_id", Operator: "present"}}},
		{Key: "mention_role_ids", Label: "Mention role", Legacy: true, Type: "select", Control: "remote_picker", OptionsSource: "discord_roles", Dependencies: []SettingCondition{{Key: "mention_policy", Operator: "equals", Value: "selected"}, {Key: "channel_id", Operator: "present"}}},
	}
}

func youtubeSettings() []SettingDefinition {
	return []SettingDefinition{
		{Key: "privacy", Label: "Privacy", Type: "select", Required: true, Options: []string{"public", "unlisted", "private"}},
		{Key: "title", Label: "Title", Type: "text", Required: true, Constraints: SettingConstraint{MaxLength: 100}},
		{Key: "description", Label: "Description", Type: "textarea", Help: "Up to 5,000 UTF-8 bytes. Cannot contain < or >."},
		{Key: "tags", Label: "Tags", Type: "tags", Help: "Add terms that help people find the video."},
		{Key: "category_id", Label: "Category", Type: "select", Control: "remote_picker", Required: true, OptionsSource: "youtube_categories"},
		{Key: "playlist_id", Label: "Playlist", Type: "select", Control: "remote_picker", OptionsSource: "youtube_playlists"},
		{Key: "thumbnail_media_id", Label: "Thumbnail", Type: "media", Control: "media_picker"},
		{Key: "default_language", Label: "Original language", Type: "text", Control: "language", PostOnly: true},
		{Key: "localizations", Label: "Translated titles and descriptions", Type: "json", Control: "structured_editor", PostOnly: true},
		{Key: "caption_tracks", Label: "Caption tracks", Type: "json", Control: "structured_editor", PostOnly: true, Constraints: SettingConstraint{Accept: []string{".vtt", ".srt"}}, Help: "Use timed VTT or SRT files up to 20 MB each."},
		{Key: "caption_media_id", Label: "Caption file", Type: "media", Control: "captions_file", Legacy: true, Constraints: SettingConstraint{Accept: []string{".vtt", ".srt"}}},
		{Key: "caption_language", Label: "Caption language", Type: "text", Control: "language", Dependencies: []SettingCondition{{Key: "caption_media_id", Operator: "present"}}},
		{Key: "publish_at", Label: "YouTube publish time", Type: "text", PostOnly: true, Constraints: SettingConstraint{DateTime: true}, Dependencies: []SettingCondition{{Key: "privacy", Operator: "equals", Value: "private"}}, Help: "RFC 3339 time with a timezone, for example 2030-10-12T12:00:00Z. YouTube makes the video public at this time. A past time publishes immediately. OpenPost's schedule controls when the upload starts."},
		{Key: "license", Label: "License", Type: "select", Default: "youtube", Options: []string{"youtube", "creativeCommon"}},
		{Key: "embeddable", Label: "Allow embedding", Type: "boolean", Default: true},
		{Key: "self_declared_made_for_kids", Label: "Made for kids", Type: "boolean", Control: "optional_boolean"},
		{Key: "contains_synthetic_media", Label: "Synthetic media", Type: "boolean", Control: "optional_boolean"},
		{Key: "paid_placement", Label: "Contains paid promotion", Type: "boolean"},
		{Key: "notify_subscribers", Label: "Notify subscribers", Type: "boolean"},
		{Key: "first_comment", Label: "First comment", Type: "textarea", Control: "follow_up", Scope: SettingScopeSegment},
	}
}

func float64Pointer(value float64) *float64 {
	return &value
}

func mergeSegmentSettings(destination, segment map[string]any) map[string]any {
	merged := make(map[string]any, len(destination))
	for key, value := range destination {
		merged[key] = value
	}
	for key, value := range segment {
		merged[key] = value
	}
	return merged
}
