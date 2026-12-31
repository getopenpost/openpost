package capabilities_test

import (
	"testing"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

// TikTok's Content Sharing Guidelines ("Required UX Implementation in Your
// App", sections 3a and 3b) define these disclosure rules. API, MCP and
// scheduled callers skip the composer, so the server must enforce them.
func TestTikTokDirectPostDisclosureRules(t *testing.T) {
	t.Parallel()
	video := []capabilities.MediaItem{{ID: "video", MimeType: "video/mp4", Size: 1024, Width: 1080, Height: 1920, DurationMS: 10_000, PublicURLReady: true, URL: "https://example.test/video.mp4", AnalysisStatus: "ready"}}
	validate := func(settings map[string]any) []string {
		base := map[string]any{"content_posting_method": "DIRECT_POST", "privacy_level": "PUBLIC_TO_EVERYONE"}
		for key, value := range settings {
			base[key] = value
		}
		issues := capabilities.Validate(capabilities.ProviderTikTok, models.ContentProfileShortVideo, "caption", "", "", video, base)
		messages := []string{}
		for _, issue := range issues {
			if issue.Severity == "error" {
				messages = append(messages, issue.Code+": "+issue.Message)
			}
		}
		return messages
	}

	require.Empty(t, validate(nil), "a plain Direct Post needs no disclosure")
	require.Equal(t, []string{
		"setting_requires_any_of: You need to indicate if your content promotes yourself, a third party, or both.",
	}, validate(map[string]any{"commercial_content": true}))
	require.Empty(t, validate(map[string]any{"commercial_content": true, "brand_organic_toggle": true}))
	require.Empty(t, validate(map[string]any{"commercial_content": true, "brand_content_toggle": true}))

	private := validate(map[string]any{"commercial_content": true, "brand_content_toggle": true, "privacy_level": "SELF_ONLY"})
	require.Contains(t, private, "setting_disabled: Branded content visibility cannot be set to private.")
	require.Contains(t, private, "setting_option_disabled: Branded content visibility cannot be set to private.")
	require.Empty(t, validate(map[string]any{"commercial_content": true, "brand_organic_toggle": true, "privacy_level": "SELF_ONLY"}),
		"promoting your own brand may stay private")

	require.Empty(t, validate(map[string]any{"brand_content_toggle": true}),
		"posts saved before the disclosure toggle keep their choice")
	require.Empty(t, validate(map[string]any{"commercial_content": false, "brand_content_toggle": true}),
		"composers store unset toggles as false; a chosen option still counts as disclosed")
	require.Empty(t, validate(map[string]any{"music_usage_confirmed": true}),
		"the retired music checkbox must not block existing posts")
}

func TestTikTokNoticesFollowDisclosureChoices(t *testing.T) {
	t.Parallel()
	capability, ok := capabilities.Find(capabilities.ProviderTikTok, models.ContentProfileShortVideo)
	require.True(t, ok)
	visible := func(placement string, settings map[string]any) []string {
		texts := []string{}
		for _, notice := range capability.Notices {
			if notice.Placement == placement && conditionsHold(notice.Dependencies, settings) {
				texts = append(texts, notice.Text)
			}
		}
		return texts
	}
	direct := map[string]any{"content_posting_method": "DIRECT_POST"}
	with := func(extra map[string]any) map[string]any {
		out := map[string]any{"content_posting_method": "DIRECT_POST"}
		for key, value := range extra {
			out[key] = value
		}
		return out
	}

	require.Equal(t, []string{"By posting, you agree to TikTok's Music Usage Confirmation."}, visible("publish", direct))
	require.Equal(t, []string{"By posting, you agree to TikTok's Branded Content Policy and Music Usage Confirmation."},
		visible("publish", with(map[string]any{"commercial_content": true, "brand_content_toggle": true})))
	require.Empty(t, visible("setting", direct))
	require.Equal(t, []string{`Your video will be labeled as "Promotional content".`},
		visible("setting", with(map[string]any{"commercial_content": true, "brand_organic_toggle": true})))
	require.Equal(t, []string{`Your video will be labeled as "Paid partnership".`},
		visible("setting", with(map[string]any{"commercial_content": true, "brand_organic_toggle": true, "brand_content_toggle": true})))
	require.Len(t, visible("published", direct), 1)

	upload := map[string]any{"content_posting_method": "UPLOAD"}
	require.Empty(t, visible("publish", upload), "Upload mode leaves the final post to the TikTok app")
	require.Empty(t, visible("published", upload))
}

// conditionsHold mirrors the documented client contract for the two
// operators these notices use, so the test does not reuse server internals.
func conditionsHold(conditions []capabilities.SettingCondition, settings map[string]any) bool {
	for _, condition := range conditions {
		value, present := settings[condition.Key]
		switch condition.Operator {
		case "equals":
			if !present || value != condition.Value {
				return false
			}
		case "not_equals":
			if present && value == condition.Value {
				return false
			}
		default:
			panic("unexpected operator " + condition.Operator)
		}
	}
	return true
}

// Issue #576: a scheduled TikTok video in Upload mode must stay valid. The
// composer hides Direct Post and photo-only settings in that mode, so values
// kept from an earlier mode or media shape cannot block the post.
func TestTikTokUploadVideoIgnoresHiddenSettings(t *testing.T) {
	t.Parallel()
	video := []capabilities.MediaItem{{ID: "video", MimeType: "video/mp4", Size: 1024, Width: 1080, Height: 1920, DurationMS: 10_000, PublicURLReady: true, URL: "https://example.test/video.mp4", AnalysisStatus: "ready"}}
	settings := map[string]any{
		"content_posting_method": "UPLOAD",
		"auto_add_music":         true,
		"duet":                   true,
		"privacy_level":          "SELF_ONLY",
		"commercial_content":     true,
		"brand_content_toggle":   true,
	}
	issues := capabilities.ValidateSegmentOutput(capabilities.ProviderTikTok, "tiktok.video", models.ContentProfileShortVideo, "caption", "", "", video, video, settings)
	for _, issue := range issues {
		require.NotEqual(t, "error", issue.Severity, "%s: %s", issue.Code, issue.Message)
	}

	// A setting the user can see in this mode is still checked.
	settings = map[string]any{"content_posting_method": "UPLOAD", "unknown_flag": true}
	issues = capabilities.ValidateSegmentOutput(capabilities.ProviderTikTok, "tiktok.video", models.ContentProfileShortVideo, "caption", "", "", video, video, settings)
	require.NotEmpty(t, issues, "keys no TikTok format offers are still reported")
}
