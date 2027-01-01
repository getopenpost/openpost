package providerlimits

import "strings"

// MastodonMaxVideoBytes is OpenPost's fixed ceiling for Mastodon and Pixelfed
// video uploads. A connected instance may advertise a smaller video_size_limit,
// and never raise the effective limit past this ceiling.
const MastodonMaxVideoBytes int64 = 99 * 1024 * 1024

// Default ceilings applied when any remote server advertises account or
// instance publishing limits.
const (
	RemoteDefaultMaxTextLimit           = 50_000
	RemoteDefaultMaxMediaCount          = 20
	RemoteDefaultMaxImageBytes    int64 = 50 * 1024 * 1024
	RemoteDefaultMaxImagePixels   int64 = 64_000_000
	RemoteDefaultMaxVideoBytes    int64 = 100 * 1024 * 1024
	RemoteDefaultMaxVideoDuration       = 12 * 60 * 60
)

// RemoteConstraintLimits defines the fixed maximums that remote-reported
// provider constraints may reach. A remote server can lower OpenPost's limit
// and never raise it above these bounds.
type RemoteConstraintLimits struct {
	MaxTextLimit            int
	MaxMediaCount           int
	MaxImageSizeBytes       int64
	MaxImagePixels          int64
	MaxVideoSizeBytes       int64
	MaxVideoDurationSeconds int
}

// RemoteConstraintLimitsFor returns the fixed remote-constraint ceilings for
// provider. Unknown providers receive conservative default ceilings.
func RemoteConstraintLimitsFor(provider string) RemoteConstraintLimits {
	limits := RemoteConstraintLimits{
		MaxTextLimit:            RemoteDefaultMaxTextLimit,
		MaxMediaCount:           RemoteDefaultMaxMediaCount,
		MaxImageSizeBytes:       RemoteDefaultMaxImageBytes,
		MaxImagePixels:          RemoteDefaultMaxImagePixels,
		MaxVideoSizeBytes:       RemoteDefaultMaxVideoBytes,
		MaxVideoDurationSeconds: RemoteDefaultMaxVideoDuration,
	}
	switch strings.ToLower(strings.TrimSpace(provider)) {
	case "mastodon", "pixelfed":
		limits.MaxVideoSizeBytes = MastodonMaxVideoBytes
	case "x":
		limits.MaxTextLimit = XPremiumTextLimit
		limits.MaxMediaCount = 4
		limits.MaxVideoSizeBytes = XPremiumPostVideoMaxBytes
		limits.MaxVideoDurationSeconds = XPremiumPostVideoMaxDurationSeconds
	case "tiktok":
		limits.MaxTextLimit = TikTokCaptionMaxUTF16
		limits.MaxMediaCount = TikTokPhotoMaxCount
		limits.MaxImageSizeBytes = 20 * 1024 * 1024
		limits.MaxVideoSizeBytes = TikTokVideoMaxBytes
		limits.MaxVideoDurationSeconds = TikTokVideoMaxDurationSeconds
	case "discord":
		limits.MaxTextLimit = DiscordMessageMaxRunes
		limits.MaxMediaCount = DiscordAttachmentMaxCount
		limits.MaxImageSizeBytes = DiscordAttachmentMaxBytes
		limits.MaxVideoSizeBytes = DiscordAttachmentMaxBytes
	case "bluesky":
		limits.MaxTextLimit = BlueskyPostMaxGraphemes
		limits.MaxMediaCount = BlueskyImageMaxCount
		limits.MaxImageSizeBytes = BlueskyImageMaxBytes
		limits.MaxVideoSizeBytes = BlueskyVideoMaxBytes
		limits.MaxVideoDurationSeconds = BlueskyVideoMaxDurationSeconds
	}
	return limits
}
