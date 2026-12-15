package zernio

import (
	"strings"
	"testing"

	"github.com/openpost/backend/internal/deliveryfailure"
	"github.com/openpost/backend/internal/platform"
	"github.com/stretchr/testify/require"
)

func TestTikTokLimitsStopDeliveryWithActionableFailure(t *testing.T) {
	const publicOnly = `{"platform":"tiktok","canPostMore":true,"privacyLevels":[{"value":"PUBLIC_TO_EVERYONE"}],"postingLimits":{"maxVideoDurationSec":3600}}`
	for _, tc := range []struct {
		name, limits, audience, code, action string
	}{
		{"audience", publicOnly, "SELF_ONLY", "tiktok_audience_unavailable", "edit"},
		{"posting", `{"platform":"tiktok","canPostMore":false}`, "PUBLIC_TO_EVERYONE", "tiktok_posting_unavailable", "open_provider"},
		{"duration", strings.Replace(publicOnly, "3600", "4", 1), "PUBLIC_TO_EVERYONE", "tiktok_video_duration_unavailable", "edit"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			client := mock(t, exchange{request: "GET /v2/accounts/dest/publishing-limits?mediaType=video", status: 200, body: tc.limits})
			publisher := client.Publisher("secret", "tiktok", "dest", nil).(platform.DirectMediaPublisher)
			req := &platform.PublishRequest{
				Profile: "short_video", OutputProfile: "tiktok.video", Content: "Test", IdempotencyKey: "pw_test",
				Settings: map[string]any{"privacy_level": tc.audience, "content_preview_confirmed": true, "express_consent_given": true},
			}
			_, err := publisher.PublishWithMedia(t.Context(), "", "", req, []platform.UploadMediaRequest{{
				Reader: strings.NewReader("video"), MimeType: "video/mp4", Size: 5, Width: 720, Height: 1280, DurationMS: 5000,
			}})
			require.Error(t, err)
			failure := deliveryfailure.Classify(err)
			require.Equal(t, tc.code, failure.Code)
			require.Equal(t, tc.action, failure.Action)
			require.False(t, failure.Retryable)
		})
	}
}
