package platform

import "context"

// AuthoredPostSupport distinguishes a publishing connection from approval
// to read and reproduce a member's posts or a Page's complete updates.
func (l *LinkedInAdapter) AuthoredPostSupport() AuthoredPostSupport {
	return AuthoredPostSupport{UnavailableReason: "This LinkedIn connection can't read complete posts for copying."}
}

func (l *LinkedInAdapter) ListAuthoredPosts(context.Context, string, AuthoredPostRequest) (AuthoredPostPage, error) {
	return AuthoredPostPage{}, NewNativePostError(NativePostUnsupported, "linkedin_copy_unavailable", 0)
}

func (l *LinkedInAdapter) ReadAuthoredThread(context.Context, string, AuthoredPostRequest, string) (AuthoredPostPage, error) {
	return AuthoredPostPage{}, NewNativePostError(NativePostUnsupported, "linkedin_copy_unavailable", 0)
}

// TikTokCopyUnavailable holds for every connection to TikTok: its API lists
// videos and has no address to download one from.
const TikTokCopyUnavailable = "TikTok doesn't let apps download your videos, so they can't be copied."

func (t *TikTokAdapter) AuthoredPostSupport() AuthoredPostSupport {
	return AuthoredPostSupport{UnavailableReason: TikTokCopyUnavailable}
}

func (t *TikTokAdapter) ListAuthoredPosts(context.Context, string, AuthoredPostRequest) (AuthoredPostPage, error) {
	return AuthoredPostPage{}, NewNativePostError(NativePostUnsupported, "tiktok_copy_unavailable", 0)
}

func (t *TikTokAdapter) ReadAuthoredThread(context.Context, string, AuthoredPostRequest, string) (AuthoredPostPage, error) {
	return AuthoredPostPage{}, NewNativePostError(NativePostUnsupported, "tiktok_copy_unavailable", 0)
}
