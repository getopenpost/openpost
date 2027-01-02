package zernio

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/weblink"
)

const (
	authoredPageSize = 50
	// Like the direct readers, fail rather than skip what lies beyond.
	authoredPages = 10
	syncTimeout   = 15 * time.Second
)

// AuthoredPostSupport is about GET /v2/external-posts. It has whole texts and
// every file of a post, and says nothing about its audience, polls, quotes,
// shared posts or replies.
func (f *Features) AuthoredPostSupport() platform.AuthoredPostSupport {
	support := platform.AuthoredPostSupport{
		Supported: true, AudienceUnknown: true,
		// A check also asks Zernio to fetch what is new, for the check after it.
		MinInterval: 15 * time.Minute, ThreadQuiet: 3 * time.Minute,
	}
	switch f.network {
	case "instagram":
		support.Note = platform.InstagramAudienceNote
	case "threads":
		support.NeedsReview = true
		support.Note = "This connection can't see who a Threads post is for, or whether it has a poll, a quote or more parts. Check each copy first."
	case "facebook":
		support.NeedsReview = true
		support.Note = "This connection can't see who a Facebook post is for, or whether it shares another post. Check each copy first."
	default:
		return platform.AuthoredPostSupport{UnavailableReason: f.authoredUnavailable()}
	}
	if f.state.Analytics != read || !f.hasAnalyticsIdentity() {
		return platform.AuthoredPostSupport{UnavailableReason: "This connection isn't allowed to read your posts."}
	}
	return support
}

func (f *Features) authoredUnavailable() string {
	switch f.network {
	case "linkedin":
		if f.isLinkedInOrganization() {
			return "Posts of LinkedIn Pages can't be copied yet."
		}
		return "LinkedIn doesn't share the text of personal posts with this connection."
	case "tiktok":
		return platform.TikTokCopyUnavailable
	case "twitter":
		return "This connection can't read X posts for copying."
	case "bluesky":
		return "This connection can't read Bluesky posts for copying."
	case "youtube":
		return "This connection can't read YouTube videos for copying."
	case "pinterest":
		return "Pins can't be copied to other accounts yet."
	}
	return "This connection can't read posts for copying."
}

func (f *Features) checkAuthoredRequest(input platform.AuthoredPostRequest) error {
	if !f.AuthoredPostSupport().Supported {
		return platform.NewNativePostError(platform.NativePostUnsupported, "zernio_copy_unavailable", 0)
	}
	if input.AccountID == "" || input.AccountID != f.user {
		return platform.NewNativePostError(platform.NativePostPermissionRequired, "account_mismatch", 0)
	}
	return nil
}

func (f *Features) ListAuthoredPosts(ctx context.Context, _ string, input platform.AuthoredPostRequest) (platform.AuthoredPostPage, error) {
	if err := f.checkAuthoredRequest(input); err != nil {
		return platform.AuthoredPostPage{}, err
	}
	since, err := platform.AuthoredSince(input)
	if err != nil {
		return platform.AuthoredPostPage{}, err
	}
	f.requestSync(ctx)
	var posts []platform.AuthoredPost
	records, left := map[string]string{}, map[string]bool{}
	complete, err := f.walkExternalPosts(ctx, since, func(row externalPost) bool {
		post, kept := f.authoredPost(row)
		if !post.CreatedAt.IsZero() && post.CreatedAt.Before(since) {
			return false
		}
		posts = append(posts, post)
		records[row.ID], left[post.ID] = post.ID, !kept
		return true
	})
	if err != nil {
		return platform.AuthoredPostPage{}, err
	}
	if !complete {
		return platform.AuthoredPostPage{}, platform.NewNativePostError(platform.NativePostFailed, "position_out_of_reach", 0)
	}
	fresh := platform.FreshAuthoredPosts(input, posts)
	if f.network == "facebook" {
		if err := f.leaveOutOthers(ctx, fresh, records, left); err != nil {
			return platform.AuthoredPostPage{}, err
		}
	}
	return platform.FreshAuthoredPage(input, fresh, func(post platform.AuthoredPost) bool { return !left[post.ID] }), nil
}

// ReadAuthoredThread finds the post in the stored list, because Zernio has no
// address for one post.
func (f *Features) ReadAuthoredThread(ctx context.Context, _ string, input platform.AuthoredPostRequest, postID string) (platform.AuthoredPostPage, error) {
	if err := f.checkAuthoredRequest(input); err != nil {
		return platform.AuthoredPostPage{}, err
	}
	var found *platform.AuthoredPost
	complete, err := f.walkExternalPosts(ctx, time.Time{}, func(row externalPost) bool {
		if post, kept := f.authoredPost(row); kept && post.ID == postID {
			found = &post
		}
		return found == nil
	})
	switch {
	case err != nil:
		return platform.AuthoredPostPage{}, err
	case found != nil:
		return platform.AuthoredPostPage{Posts: []platform.AuthoredPost{*found}}, nil
	case complete:
		return platform.AuthoredPostPage{}, platform.ErrAuthoredPostGone
	}
	return platform.AuthoredPostPage{}, platform.NewNativePostError(platform.NativePostFailed, "post_out_of_reach", 0)
}

// walkExternalPosts hands over stored posts, newest first, until visit has
// enough. It reports false when older posts remain that it did not reach.
func (f *Features) walkExternalPosts(ctx context.Context, from time.Time, visit func(externalPost) bool) (bool, error) {
	cursor := ""
	for range authoredPages {
		// Posts published through Zernio are left out of this list by default.
		rows, paging, err := f.externalPosts(ctx, authoredPageSize, cursor, from, url.Values{})
		if err != nil {
			return false, err
		}
		for _, row := range rows {
			if !visit(row) {
				return true, nil
			}
		}
		if !paging.HasMore {
			return true, nil
		}
		cursor = paging.NextCursor
	}
	return false, nil
}

// authoredPost reports false for what its owner did not post for people to read
// later: another account's post, a story, something upcoming or an empty record.
func (f *Features) authoredPost(row externalPost) (platform.AuthoredPost, bool) {
	id := strings.TrimSpace(row.PlatformPostID)
	post := platform.AuthoredPost{
		ID: id, RootID: id, Kind: platform.AuthoredOriginal, CreatedAt: parseLenientTimestamp(row.PublishedAt),
		Text: row.Content, URL: weblink.Clean(safePermalink(localNetwork(f.network), row.PlatformPostURL)),
	}
	if f.network != "facebook" {
		post.Mentions = platform.MetaMentions(row.Content)
	}
	row.addFiles(&post)
	own := f.matches(row.AccountID, row.Platform) && row.ProfileID == f.state.ProfileID
	story := strings.EqualFold(row.MediaProductType, "STORY") || strings.EqualFold(row.MediaProductType, "AD")
	empty := strings.TrimSpace(row.Content) == "" && len(row.MediaItems) == 0
	return post, own && !story && !empty && !row.ContentNotRetained && row.UpcomingStartAt == ""
}

func (row externalPost) addFiles(post *platform.AuthoredPost) {
	for i, item := range row.MediaItems {
		// Signed addresses change between reads, and places do not.
		media := platform.AuthoredMedia{ID: fmt.Sprintf("%s %d", post.ID, i+1), URL: item.URL, AltText: item.AltText}
		if item.MediaStatus == "unavailable" {
			media.URL = ""
		}
		switch item.Type {
		case "image":
			media.Kind = platform.AuthoredImage
		case "video":
			media.Kind = platform.AuthoredVideo
		default:
			post.OtherParts = append(post.OtherParts, "an attachment")
			continue
		}
		post.Media = append(post.Media, media)
	}
	if len(row.MediaItems) == 0 && row.MediaType != "" && row.MediaType != "text" {
		post.OtherParts = append(post.OtherParts, "a picture or video that could not be read")
	}
}

// leaveOutOthers marks posts that the Page shows and somebody else wrote. A
// post without metrics yet is judged by the Page ID inside its own ID.
func (f *Features) leaveOutOthers(ctx context.Context, fresh []platform.AuthoredPost, records map[string]string, left map[string]bool) error {
	wanted := map[string]bool{}
	for _, post := range fresh {
		wanted[post.ID] = !left[post.ID]
	}
	lookups := []map[string]string{{}}
	for record, post := range records {
		if !wanted[post] || !identifier.MatchString(record) {
			continue
		}
		last := lookups[len(lookups)-1]
		if len(last) == authoredPageSize {
			last = map[string]string{}
			lookups = append(lookups, last)
		}
		last[record] = post
	}
	known := map[string]measurement{}
	for _, lookup := range lookups {
		if len(lookup) == 0 {
			continue
		}
		rows, err := f.externalPostMetrics(ctx, lookup)
		if err != nil {
			return err
		}
		maps.Copy(known, rows)
	}
	for post := range wanted {
		row, found := known[post]
		if !found {
			row = measurement{PlatformPostID: post}
		}
		left[post] = left[post] || !f.ownsExternalPost(row)
	}
	return nil
}

// requestSync asks Zernio to fetch new posts now, because its own sync can take
// hours. The next check finds them. Without it that sync still brings them, so
// a refusal changes nothing, and a rate limit only pauses further requests.
func (f *Features) requestSync(ctx context.Context) {
	if until, paused := f.client.syncPauses.Load(f.account); paused && time.Now().Before(until.(time.Time)) {
		return
	}
	ctx, cancel := context.WithTimeout(platform.WithWriteKey(ctx, "sync-"+uuid.NewString()), syncTimeout)
	defer cancel()
	var job struct {
		ID string `json:"id"`
	}
	err := f.call(ctx, http.MethodPost, "/accounts/"+url.PathEscape(f.account)+"/external-posts/syncs", struct{}{}, &job)
	var refused *platform.HTTPError
	if !errors.As(err, &refused) || refused.StatusCode != http.StatusTooManyRequests {
		return
	}
	wait := refused.RetryAfter
	if wait <= 0 {
		wait = time.Hour
	}
	f.client.syncPauses.Store(f.account, time.Now().Add(wait))
}
