package zernio

import (
	"context"
	"time"

	"github.com/openpost/backend/internal/platform"
)

// AuthoredPostSupport keeps discovery for analytics separate from permission
// to republish. GET /v2/external-posts describes stored, nullable content.
// It provides neither a completeness guarantee nor the original audience.
func (f *Features) AuthoredPostSupport() platform.AuthoredPostSupport {
	reason := "This connection can't read posts for copying."
	switch f.network {
	case "threads", "facebook", "instagram":
		reason = "This connection can't confirm the full text or who can see the post."
	case "linkedin":
		if !f.isLinkedInOrganization() {
			reason = "LinkedIn doesn't share the text of personal posts with this connection."
		}
	}
	return platform.AuthoredPostSupport{UnavailableReason: reason, MinInterval: 2 * time.Hour}
}

func (f *Features) ListAuthoredPosts(context.Context, string, platform.AuthoredPostRequest) (platform.AuthoredPostPage, error) {
	return platform.AuthoredPostPage{}, platform.NewNativePostError(platform.NativePostUnsupported, "incomplete_external_posts", 0)
}

func (f *Features) ReadAuthoredThread(context.Context, string, platform.AuthoredPostRequest, string) (platform.AuthoredPostPage, error) {
	return platform.AuthoredPostPage{}, platform.NewNativePostError(platform.NativePostUnsupported, "incomplete_external_posts", 0)
}
