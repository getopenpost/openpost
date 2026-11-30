package capabilities

import (
	"testing"

	"github.com/openpost/backend/internal/models"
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

// A boolean left off by a shape the post no longer has requests nothing.
func TestInactiveBooleanSettingLeftOffIsNotUnsupported(t *testing.T) {
	issues := ValidateOutput(ProviderThreads, "threads.post", models.ContentProfileShortText, "Text only", "", "", nil, map[string]any{"spoiler": false})
	requireNoIssueCode(t, issues, "unsupported_setting")
	issues = ValidateOutput(ProviderThreads, "threads.post", models.ContentProfileShortText, "Text only", "", "", nil, map[string]any{"spoiler": true})
	requireIssueCode(t, issues, "unsupported_setting")
}
