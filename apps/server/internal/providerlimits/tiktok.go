package providerlimits

import (
	"strings"

	"github.com/openpost/backend/internal/settingx"
)

// Verified 2026-10-17 against TikTok's Content Posting API media transfer guide:
// https://developers.tiktok.com/doc/content-posting-api-media-transfer-guide
//
// TikTok documents a maximum of 1080p without naming an image axis. OpenPost's
// shorter-side interpretation follows the 2172x2896 rejection and 1080x1440
// success recorded by Postiz in commit a15f6ea3023b. Keep unknown dimensions
// publishable until TikTok documents a stricter contract.
const (
	TikTokPhotoMaxShortSidePixels  = 1080
	TikTokCaptionMaxUTF16          = 2200
	TikTokPhotoTitleMaxUTF16       = 90
	TikTokPhotoDescriptionMaxUTF16 = 4000
	TikTokPhotoMaxCount            = 35
	TikTokVideoMaxBytes            = 4 * 1024 * 1024 * 1024
	TikTokVideoMaxDurationSeconds  = 10 * 60

	TikTokPostingMethodDirectPost = "DIRECT_POST"
	TikTokPostingMethodUpload     = "UPLOAD"
)

// TikTokPostingMethod normalizes the content_posting_method setting, treating
// both UPLOAD and legacy MEDIA_UPLOAD as TikTokPostingMethodUpload.
func TikTokPostingMethod(settings map[string]any) (string, bool) {
	mode := strings.ToUpper(strings.TrimSpace(settingx.String(settings, "content_posting_method")))
	switch mode {
	case TikTokPostingMethodDirectPost:
		return TikTokPostingMethodDirectPost, true
	case TikTokPostingMethodUpload, "MEDIA_UPLOAD":
		return TikTokPostingMethodUpload, true
	default:
		return "", false
	}
}

// IsTikTokUploadMode reports whether settings select TikTok's inbox upload mode.
func IsTikTokUploadMode(settings map[string]any) bool {
	method, ok := TikTokPostingMethod(settings)
	return ok && method == TikTokPostingMethodUpload
}
