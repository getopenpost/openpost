package platform

// TikTokPublishError identifies a failed creator limits check before submission.
// Only these local codes are safe to store and replay, never provider text.
type TikTokPublishError string

const (
	TikTokAudienceUnavailable      TikTokPublishError = "tiktok_audience_unavailable"
	TikTokPostingUnavailable       TikTokPublishError = "tiktok_posting_unavailable"
	TikTokVideoDurationUnavailable TikTokPublishError = "tiktok_video_duration_unavailable"
)

func (e TikTokPublishError) Valid() bool {
	switch e {
	case TikTokAudienceUnavailable, TikTokPostingUnavailable, TikTokVideoDurationUnavailable:
		return true
	}
	return false
}

func (e TikTokPublishError) Error() string {
	switch e {
	case TikTokAudienceUnavailable:
		return "This audience is unavailable for this TikTok account. Choose another audience."
	case TikTokPostingUnavailable:
		return "This account can’t post right now. Check its publishing limits in TikTok."
	case TikTokVideoDurationUnavailable:
		return "Check this TikTok account’s video length limit and choose a video within it."
	}
	return "TikTok publishing limits could not be verified."
}
