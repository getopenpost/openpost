package capabilities

import (
	"testing"

	"github.com/openpost/backend/internal/providerlimits"
	"github.com/stretchr/testify/require"
)

func TestApplyAccountConstraintsClampsRemoteLimits(t *testing.T) {
	t.Parallel()

	t.Run("mastodon keeps 99 MiB default when server reports nothing", func(t *testing.T) {
		t.Parallel()
		resolved := Resolve(ProviderMastodon, ResolveInput{CreationPreset: IntentVideo})
		require.Equal(t, providerlimits.MastodonDefaultMaxVideoBytes, resolved.Media.MaxSizeBytes)
	})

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

	t.Run("remote server reporting 500 MiB gets 500 MiB across networks", func(t *testing.T) {
		t.Parallel()
		const fiveHundredMiB = int64(500 * 1024 * 1024)
		for _, provider := range []string{ProviderMastodon, ProviderPixelfed, ProviderPeerTube, ProviderLemmy} {
			segments := []ResolveSegment{{ID: "seg-1", Media: []MediaItem{{ID: "m1", MimeType: "video/mp4", Size: 200 * 1024 * 1024}}}}
			resolved := Resolve(provider, ResolveInput{
				CreationPreset: IntentVideo,
				Segments:       segments,
			})
			ApplyAccountConstraints(&resolved, AccountConstraintInput{
				Segments:    segments,
				Constraints: map[string]any{"max_video_size_bytes": fiveHundredMiB},
			})
			require.Equal(t, fiveHundredMiB, resolved.Media.MaxSizeBytes, "provider=%s", provider)
		}
	})

	t.Run("remote server reporting 50 TiB is clamped to OpenPost maximum", func(t *testing.T) {
		t.Parallel()
		const fiftyTiB = int64(50) << 40
		const twentyGiB = int64(20) << 30
		for _, provider := range []string{ProviderMastodon, ProviderPeerTube} {
			segments := []ResolveSegment{{ID: "seg-1", Media: []MediaItem{{ID: "m1", MimeType: "video/mp4", Size: twentyGiB}}}}
			resolved := Resolve(provider, ResolveInput{
				CreationPreset: IntentVideo,
				Segments:       segments,
			})
			resolved.ActiveConstraints["max_video_size_bytes"] = fiftyTiB
			ApplyAccountConstraints(&resolved, AccountConstraintInput{
				Segments: segments,
				Constraints: map[string]any{
					"max_video_size_bytes":       fiftyTiB,
					"max_image_size_bytes":       fiftyTiB,
					"max_image_pixels":           int64(999_000_000_000),
					"text_limit":                 999_999_999,
					"media_max_count":            9999,
					"max_video_duration_seconds": 999_999,
				},
			})
			require.Equal(t, providerlimits.RemoteMaxVideoBytes, resolved.Media.MaxSizeBytes, "provider=%s", provider)
			require.Equal(t, providerlimits.RemoteMaxVideoBytes, resolved.ActiveConstraints["max_video_size_bytes"], "provider=%s", provider)
			require.Equal(t, providerlimits.RemoteMaxImageBytes, resolved.Media.MaxImageSizeBytes, "provider=%s", provider)
			require.Equal(t, providerlimits.RemoteMaxImagePixels, resolved.Media.MaxPixels, "provider=%s", provider)
			require.Equal(t, providerlimits.RemoteMaxTextLimit, resolved.TextLimit, "provider=%s", provider)
			require.Equal(t, providerlimits.RemoteMaxMediaCount, resolved.Media.MaxCount, "provider=%s", provider)
			require.Equal(t, providerlimits.RemoteMaxVideoDuration, resolved.Media.MaxDurationSeconds, "provider=%s", provider)
			require.False(t, resolved.Compatible, "video over OpenPost ceiling must remain rejected (provider=%s)", provider)
		}
	})
}
