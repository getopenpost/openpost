package capabilities

import (
	"testing"

	"github.com/openpost/backend/internal/providerlimits"
	"github.com/stretchr/testify/require"
)

func TestApplyAccountConstraintsClampsRemoteLimits(t *testing.T) {
	t.Parallel()

	t.Run("remote server can lower video size limit", func(t *testing.T) {
		t.Parallel()
		segments := []ResolveSegment{{ID: "seg-1", Media: []MediaItem{{ID: "m1", MimeType: "video/mp4", Size: 50 * 1024 * 1024}}}}
		resolved := Resolve(ProviderMastodon, ResolveInput{
			CreationPreset: IntentVideo,
			Segments:       segments,
		})
		ApplyAccountConstraints(&resolved, AccountConstraintInput{
			Segments:    segments,
			Constraints: map[string]any{"max_video_size_bytes": int64(40 * 1024 * 1024)},
		})
		require.Equal(t, int64(40*1024*1024), resolved.Media.MaxSizeBytes)
		require.False(t, resolved.Compatible)
	})

	t.Run("remote server cannot raise video size limit to gigabytes", func(t *testing.T) {
		t.Parallel()
		const twoHundredMiB = int64(200 * 1024 * 1024)
		const fiveGiB = int64(5 * 1024 * 1024 * 1024)
		segments := []ResolveSegment{{ID: "seg-1", Media: []MediaItem{{ID: "m1", MimeType: "video/mp4", Size: twoHundredMiB}}}}
		resolved := Resolve(ProviderMastodon, ResolveInput{
			CreationPreset: IntentVideo,
			Segments:       segments,
		})
		resolved.ActiveConstraints["max_video_size_bytes"] = fiveGiB
		ApplyAccountConstraints(&resolved, AccountConstraintInput{
			Segments: segments,
			Constraints: map[string]any{
				"max_video_size_bytes":       fiveGiB,
				"max_image_size_bytes":       fiveGiB,
				"max_image_pixels":           int64(999_000_000_000),
				"text_limit":                 999_999_999,
				"media_max_count":            9999,
				"max_video_duration_seconds": 999_999,
			},
		})
		require.Equal(t, providerlimits.MastodonMaxVideoBytes, resolved.Media.MaxSizeBytes)
		require.Equal(t, providerlimits.MastodonMaxVideoBytes, resolved.ActiveConstraints["max_video_size_bytes"])
		require.Equal(t, providerlimits.RemoteDefaultMaxImageBytes, resolved.Media.MaxImageSizeBytes)
		require.Equal(t, providerlimits.RemoteDefaultMaxImagePixels, resolved.Media.MaxPixels)
		require.Equal(t, providerlimits.RemoteDefaultMaxTextLimit, resolved.TextLimit)
		require.Equal(t, providerlimits.RemoteDefaultMaxMediaCount, resolved.Media.MaxCount)
		require.Equal(t, providerlimits.RemoteDefaultMaxVideoDuration, resolved.Media.MaxDurationSeconds)
		require.False(t, resolved.Compatible, "video over fixed ceiling must remain rejected")
	})

	t.Run("x premium video limit stays within x ceiling", func(t *testing.T) {
		t.Parallel()
		resolved := Resolve(ProviderX, ResolveInput{CreationPreset: IntentVideo})
		ApplyAccountConstraints(&resolved, AccountConstraintInput{
			Constraints: map[string]any{
				"max_video_size_bytes":       int64(providerlimits.XPremiumPostVideoMaxBytes),
				"max_video_duration_seconds": providerlimits.XPremiumPostVideoMaxDurationSeconds,
			},
		})
		require.Equal(t, int64(providerlimits.XPremiumPostVideoMaxBytes), resolved.Media.MaxSizeBytes)
		require.Equal(t, providerlimits.XPremiumPostVideoMaxDurationSeconds, resolved.Media.MaxDurationSeconds)

		ApplyAccountConstraints(&resolved, AccountConstraintInput{
			Constraints: map[string]any{
				"max_video_size_bytes": int64(providerlimits.XPremiumPostVideoMaxBytes) * 10,
			},
		})
		require.Equal(t, int64(providerlimits.XPremiumPostVideoMaxBytes), resolved.Media.MaxSizeBytes)
	})
}
