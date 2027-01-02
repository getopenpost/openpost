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
