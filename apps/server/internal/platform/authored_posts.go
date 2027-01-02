package platform

import (
	"context"
	"errors"
	"time"

	"github.com/openpost/backend/internal/weblink"
)

// AuthoredPostReader reads what an account's owner posted on the network
// itself. ListAuthoredPosts is the cheap, frequent question whether there is
// something new. ReadAuthoredThread is the only source for publishing.
// NativePostReader keeps a bounded excerpt for the read-only library and is
// neither.
type AuthoredPostReader interface {
	AuthoredPostSupport() AuthoredPostSupport
	// ListAuthoredPosts returns the account's posts after input.Position, oldest
	// first. It may return a post again; callers recognize it by ID. A post in a
	// list has its identity, kind, time and text. Everything else may be missing,
	// its audience included.
	ListAuthoredPosts(ctx context.Context, accessToken string, input AuthoredPostRequest) (AuthoredPostPage, error)
	// ReadAuthoredThread returns the present, complete version of one post
	// followed by the author's own replies to it, in reading order. It returns
	// ErrAuthoredPostGone when the author deleted the post.
	ReadAuthoredThread(ctx context.Context, accessToken string, input AuthoredPostRequest, postID string) (AuthoredPostPage, error)
}

// ErrAuthoredPostGone reports that the network no longer shows a post.
var ErrAuthoredPostGone = errors.New("the post no longer exists on its network")

type AuthoredPostSupport struct {
	Supported bool
	// UnavailableReason is a sentence for people, set when Supported is false.
	UnavailableReason string
	// AudienceUnknown is set when the network never says who can see a post.
	// AuthoredAudienceUnknown then says nothing against copying one.
	AudienceUnknown bool
	// NeedsReview is set when something a copy would lose, such as a poll,
	// cannot be seen. Every copy then waits for its person.
	NeedsReview bool
	// Note tells people what OpenPost cannot see, in a sentence or two.
	Note           string
	RequiredScopes []string
	// MinInterval is the shortest polite time between two checks of one account.
	MinInterval time.Duration
	// ThreadQuiet is how long after the author's last part a thread counts as
	// finished.
	ThreadQuiet time.Duration
	// Metered is set when the network charges for what it returns. Callers then
	// reserve MaxPosts before a read and settle with the counts of the page.
	Metered bool
}

type AuthoredPostRequest struct {
	AccountID     string
	AccountHandle string
	InstanceURL   string
	// Position is the Next value of an earlier page. Empty starts at Since.
	Position string
	Since    time.Time
	// MaxPosts bounds one read. Zero leaves it to the reader.
	MaxPosts int
}

// AuthoredPostPage is the answer to one read. Errors use NativePostError, so a
// caller tells missing permission, a rate limit and an outage apart.
type AuthoredPostPage struct {
	Posts []AuthoredPost
	// Next is the position after everything this read saw, including posts it
	// left out. When it saw nothing it repeats the request's position.
	Next string
	// More reports that newer posts remain. Reading again from Next returns them.
	More bool
	// The billed counts are what a metered network charged for, including posts
	// this page left out. They count for a failed read too.
	BilledPosts int
	BilledMedia int
	BilledUsers int
}

type AuthoredPostKind string

const (
	AuthoredOriginal AuthoredPostKind = "original"
	// AuthoredSelfReply continues a post of the same author.
	AuthoredSelfReply AuthoredPostKind = "self_reply"
	// AuthoredReply answers somebody else.
	AuthoredReply  AuthoredPostKind = "reply"
	AuthoredRepost AuthoredPostKind = "repost"
	AuthoredQuote  AuthoredPostKind = "quote"
)

type AuthoredAudience string

const (
	AuthoredPublic AuthoredAudience = "public"
	// AuthoredUnlisted can be read by anyone but is kept out of public lists.
	// Authors use it for the later parts of a thread.
	AuthoredUnlisted AuthoredAudience = "unlisted"
	AuthoredLimited  AuthoredAudience = "limited"
	// AuthoredAudienceUnknown must be treated like a limited audience, unless
	// the reader's support says that its network never tells.
	AuthoredAudienceUnknown AuthoredAudience = ""
)

type AuthoredPost struct {
	// ID has the form ownpostidentity compares, such as an AT URI on Bluesky.
	ID string
	// Aliases are other IDs the network itself confirms for this post.
	Aliases  []string
	RootID   string
	ParentID string
	Kind     AuthoredPostKind
	Audience AuthoredAudience

	URL       weblink.Link
	CreatedAt time.Time
	// EditedAt is zero when the post was never edited or the network does not say.
	EditedAt time.Time
	// Language is a BCP 47 tag, or empty.
	Language string

	// Text is what people read: plain text with its line breaks and hashtags,
	// links written out instead of shortened, and without the address a network
	// appends for the post's own pictures.
	Text     string
	Mentions []AuthoredMention
	// LinkURL is the address of a preview card that the text does not contain.
	LinkURL string
	// ContentWarning is the author's warning text. Sensitive marks media the
	// author asked to hide.
	ContentWarning string
	Sensitive      bool
	Media          []AuthoredMedia
	// HasPoll and OtherParts name what a copy cannot hold. OtherParts are words
	// for people, such as "a live audio room".
	HasPoll    bool
	OtherParts []string
}

// AuthoredMention is a person named in Text, by UTF-8 byte offsets.
type AuthoredMention struct {
	Start       int
	End         int
	ProviderID  string
	Handle      string
	DisplayName string
	ProfileURL  weblink.Link
}

type AuthoredMediaKind string

const (
	AuthoredImage AuthoredMediaKind = "image"
	AuthoredVideo AuthoredMediaKind = "video"
	// AuthoredGIF is a silent loop, often delivered as a video file.
	AuthoredGIF AuthoredMediaKind = "gif"
)

// AuthoredMedia describes one attached file in its best available quality.
type AuthoredMedia struct {
	Kind AuthoredMediaKind
	// ID names the file on its network and is the same in every read. The
	// address is not, and two files may differ only in its query.
	ID string
	// URL may be signed and short-lived. Never store or log it. It is empty when
	// the network does not hand out the file.
	URL      string
	AltText  string
	Width    int
	Height   int
	Duration time.Duration
}
