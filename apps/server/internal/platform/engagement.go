package platform

import (
	"context"
	"errors"
)

// ErrCommentThreadTruncated signals that a comment thread fetch hit its bounded
// page budget after collecting partial comments.
var ErrCommentThreadTruncated = errors.New("comment thread truncated by page budget")

// EngagementSupport describes a provider's normalized comment and reply capabilities.
type EngagementSupport struct {
	Enabled        bool
	RequiredScopes []string
	CanReply       bool
	CanHide        bool
	CanDelete      bool
	CanLike        bool
	Unavailable    string
}

// EngagementAdapter is the optional provider seam used by Engagement.
type EngagementAdapter interface {
	CommentAdapter
	EngagementSupport() EngagementSupport
}

// IncrementalCommentRequest identifies one bounded provider comment page. Cursors
// are opaque to callers and must never contain credentials or response bodies.
type IncrementalCommentRequest struct {
	SinceID   string
	NextToken string
	Limit     int
}

// IncrementalCommentPage is one commit-safe page of comments.
type IncrementalCommentPage struct {
	Comments  []Comment
	NextToken string
	HighestID string
}

// IncrementalCommentAdapter is an optional seam for providers that support a
// high-water mark and bounded continuation-token paging.
type IncrementalCommentAdapter interface {
	// ListCommentPage reads the replies to several posts at once, at most
	// CommentPagePosts of them. Each comment names its post as the conversation.
	ListCommentPage(ctx context.Context, accessToken, accountID string, externalIDs []string, request IncrementalCommentRequest) (IncrementalCommentPage, error)
}

// CommentPagePosts is how many posts one comment page can cover. X accepts
// search queries of up to 512 characters.
const CommentPagePosts = 12

// PersonProfile is what a network shows about someone who wrote.
type PersonProfile struct{ Name, Handle, AvatarURL string }

// PeopleReader is implemented by networks that list comments with only the id
// of who wrote them. Someone the network does not show is missing from the
// answer. Names that arrived are returned even when another part failed.
type PeopleReader interface {
	ReadPeople(ctx context.Context, accessToken string, ids []string) (map[string]PersonProfile, error)
}
