package capabilities

import (
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

// Issue #553: rendition-wide settings follow the shape of the whole
// destination, matching Resolve, not the shape of each thread segment.
func TestThreadSegmentValidatesRenditionSettingsAgainstDestinationShape(t *testing.T) {
	image := []MediaItem{{ID: "image", MimeType: "image/jpeg", Size: 1024, Width: 1080, Height: 1080, AnalysisStatus: "ready", PublicURLReady: true}}
	for _, spoiler := range []any{false, true} {
		issues := ValidateSegmentOutput(ProviderThreads, "threads.thread", models.ContentProfileThread, "Text-only reply", "", "", nil, image, map[string]any{"spoiler": spoiler})
		requireNoIssueCode(t, issues, "unsupported_setting")
	}
}

// Issue #576: a setting for a shape the post no longer has is hidden in the
// composer, so it is dropped whether it was left on or off. Keys the provider
// never offers are still reported.
func TestInactiveSettingIsNormalizedAway(t *testing.T) {
	for _, spoiler := range []any{false, true} {
		issues := ValidateSegmentOutput(ProviderThreads, "threads.post", models.ContentProfileShortText, "Text only", "", "", nil, nil, map[string]any{"spoiler": spoiler})
		requireNoIssueCode(t, issues, "unsupported_setting")
	}
	issues := ValidateSegmentOutput(ProviderThreads, "threads.post", models.ContentProfileShortText, "Text only", "", "", nil, nil, map[string]any{"not_a_threads_setting": true})
	requireIssueCode(t, issues, "unsupported_setting")
}

// Issue #576: every catalog setting that a format, media shape or mode hides
// is removed by normalization instead of failing validation, while a setting
// that applies with its dependencies met is kept.
func TestHiddenSettingsAreNormalizedForEveryProvider(t *testing.T) {
	for _, capability := range All() {
		intent := firstCapabilityIntent(capability)
		for _, shape := range capability.MediaShapes {
			active := []SettingDefinition{}
			for _, setting := range capability.Settings {
				if settingApplies(setting, intent, capability.OutputProfile, shape) {
					active = append(active, setting)
				}
			}
			scoped := capability
			scoped.Settings = active
			activeKeys := map[string]bool{}
			for _, setting := range active {
				activeKeys[setting.Key] = true
			}
			for _, setting := range capability.Settings {
				name := capability.Provider + "/" + capability.OutputProfile + "/" + shape + "/" + setting.Key
				settings := map[string]any{setting.Key: hiddenSettingSample(setting)}
				normalized := NormalizeSettings(scoped, settings, 1)
				switch {
				case !activeKeys[setting.Key]:
					if _, kept := normalized[setting.Key]; kept {
						t.Errorf("%s: setting for another shape was kept", name)
					}
					requireNoIssueForKey(t, name, validateUnsupportedSettings(scoped, normalized), setting.Key)
				case len(setting.Dependencies) > 0 && !settingDependenciesMet(setting, settings, 1):
					if _, kept := normalized[setting.Key]; kept {
						t.Errorf("%s: setting with unmet dependencies was kept", name)
					}
				case len(setting.Dependencies) == 0:
					if _, kept := normalized[setting.Key]; !kept {
						t.Errorf("%s: visible setting was dropped", name)
					}
				}
			}
		}
	}
}

func hiddenSettingSample(setting SettingDefinition) any {
	switch {
	case setting.Type == "boolean":
		return true
	case len(setting.Options) > 0:
		return setting.Options[0]
	case setting.Type == "number":
		return 1
	default:
		return "value"
	}
}

func requireNoIssueForKey(t *testing.T, name string, issues []ValidationIssue, key string) {
	t.Helper()
	for _, issue := range issues {
		if issue.Field == key {
			t.Errorf("%s: unexpected %s issue", name, issue.Code)
		}
	}
}

// A legacy rendition has no output profile, so only settings hidden for every
// format (unmet dependencies) are dropped; values the publisher adds, such as a
// resolved link url, are kept.
func TestLegacyRenditionSettingsDropOnlyUnmetDependencies(t *testing.T) {
	t.Parallel()
	video := []MediaItem{{ID: "clip", MimeType: "video/mp4"}}
	public := NormalizeSegmentOutputSettings(ProviderYouTube, "", models.ContentProfileLongVideo, video, video,
		map[string]any{"privacy": "public", "publish_at": "2030-10-12T12:00:00Z"})
	require.NotContains(t, public, "publish_at")
	private := NormalizeSegmentOutputSettings(ProviderYouTube, "", models.ContentProfileLongVideo, video, video,
		map[string]any{"privacy": "private", "publish_at": "2030-10-12T12:00:00Z"})
	require.Contains(t, private, "publish_at")
	link := NormalizeSegmentOutputSettings(ProviderX, "", models.ContentProfileShortText, nil, nil,
		map[string]any{"url": "https://example.com"})
	require.Equal(t, "https://example.com", link["url"])
}

func TestMediaItemSettingsFollowTheItemShape(t *testing.T) {
	t.Parallel()
	settings := map[string]any{"tagged_users": "@someone"}
	image := NormalizeMediaItemSettings(ProviderX, "x.post", models.ContentProfileShortText, MediaItem{ID: "photo", MimeType: "image/jpeg"}, settings)
	require.Equal(t, "@someone", image["tagged_users"])
	video := NormalizeMediaItemSettings(ProviderX, "x.post", models.ContentProfileShortText, MediaItem{ID: "clip", MimeType: "video/mp4"}, settings)
	require.NotContains(t, video, "tagged_users")
	require.Equal(t, "@someone", settings["tagged_users"], "the input map is not modified")
}
