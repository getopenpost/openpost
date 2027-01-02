package platform

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/openpost/backend/internal/weblink"
)

func (x *XAdapter) AuthoredPostSupport() AuthoredPostSupport {
	return AuthoredPostSupport{Supported: true, RequiredScopes: []string{"tweet.read", "users.read"}, Metered: true, MinInterval: 3 * time.Minute, ThreadQuiet: 3 * time.Minute}
}

const xAuthoredFields = "author_id,created_at,edit_history_tweet_ids,referenced_tweets,conversation_id,note_tweet,entities,attachments,community_id,possibly_sensitive,lang,scopes,withheld,article"

type xAuthoredPost struct {
	xAnalyticsPost
	History                   []string `json:"edit_history_tweet_ids"`
	Conversation              string   `json:"conversation_id"`
	Community                 string   `json:"community_id"`
	Sensitive                 bool     `json:"possibly_sensitive"`
	Lang                      string
	Scopes, Withheld, Article json.RawMessage
	Entities                  xAuthoredEntities
	Note                      *struct {
		Text     string
		Entities xAuthoredEntities
	} `json:"note_tweet"`
	Attachments struct {
		MediaKeys []string `json:"media_keys"`
		PollIDs   []string `json:"poll_ids"`
	}
}

type xAuthoredIncludes struct {
	Users []struct {
		ID, Username string
		Protected    *bool
	}
	Media []xAuthoredMedia
}

type xAuthoredResponse[T any] struct {
	Data     T
	Includes xAuthoredIncludes
	Errors   []xAnalyticsProviderError
	Meta     struct {
		Count *int   `json:"result_count"`
		Next  string `json:"next_token"`
	}
}

// X charges for the posts, files and profiles in an answer, and nothing for an
// error. An answer that got lost counts as one post: X charges for a post once
// a day, so the next answer with the same posts settles the rest.
func (x *XAdapter) authoredGet(ctx context.Context, token, path string, q url.Values, dest any, page *AuthoredPostPage) error {
	if !isXBearerToken(token) {
		return NewNativePostError(NativePostPermissionRequired, "oauth2_required", 0)
	}
	var delay time.Duration
	body, err := x.doBearerRequest(ctx, token, http.MethodGet, x.oauth2URL(path)+"?"+q.Encode(), nil, nil, func(status int, h http.Header) error {
		if status == http.StatusTooManyRequests {
			reset, _ := strconv.ParseInt(h.Get("x-rate-limit-reset"), 10, 64)
			delay = time.Until(time.Unix(reset, 0))
		}
		return nil
	})
	if err != nil {
		var e *HTTPError
		if !errors.As(err, &e) {
			page.BilledPosts++
			return authoredReadError(err)
		}
		switch e.StatusCode {
		case http.StatusPaymentRequired:
			return NewNativePostError(NativePostCostLimited, e.Code, 0)
		case http.StatusTooManyRequests:
			return NewNativePostError(NativePostRateLimited, e.Code, max(delay, e.RetryAfter))
		}
		return authoredReadError(err)
	}
	if json.Unmarshal(body, dest) != nil {
		page.BilledPosts++
		return authoredFailure("invalid_x_response")
	}
	return nil
}

func (inc xAuthoredIncludes) charge(page *AuthoredPostPage, posts int) {
	page.BilledPosts += posts
	page.BilledUsers += len(inc.Users)
	page.BilledMedia += len(inc.Media)
}

func (x *XAdapter) authoredPage(ctx context.Context, token, path string, q url.Values, page *AuthoredPostPage) (xAuthoredResponse[[]xAuthoredPost], error) {
	var data xAuthoredResponse[[]xAuthoredPost]
	if err := x.authoredGet(ctx, token, path, q, &data, page); err != nil {
		return data, err
	}
	data.Includes.charge(page, len(data.Data))
	if len(data.Errors) > 0 || data.Meta.Count == nil || *data.Meta.Count != len(data.Data) || (len(data.Data) == 0 && data.Meta.Next != "") {
		return data, authoredFailure("partial_x_response")
	}
	return data, nil
}

func (x *XAdapter) ListAuthoredPosts(ctx context.Context, token string, input AuthoredPostRequest) (AuthoredPostPage, error) {
	page := AuthoredPostPage{Next: input.Position}
	if !validXAnalyticsID(input.AccountID) {
		return page, authoredFailure("invalid_account")
	}
	if authoredLimit(input, XAnalyticsTimelineSize) < XAnalyticsTimelineSize {
		return page, NewNativePostError(NativePostCostLimited, "timeline_minimum", 0)
	}
	var position xTimelinePosition
	q, err := position.query(input)
	if err != nil {
		return page, err
	}
	data, err := x.authoredPage(ctx, token, "/2/users/"+input.AccountID+"/tweets", q, &page)
	if err != nil {
		return page, err
	}
	for _, post := range data.Data {
		if !validXAnalyticsID(post.ID) {
			return page, authoredFailure("invalid_post")
		}
		if newerXID(post.ID, position.high) {
			position.high = post.ID
		}
		// The complete read checks the edit history. One odd post must not
		// hide the others, or be paid for again at each check.
		if !post.ownedBy(input.AccountID) {
			continue
		}
		p := post.project(AuthoredAudienceUnknown, nil)
		if !newerXID(p.ID, position.since) || !p.CreatedAt.After(input.Since) {
			continue
		}
		page.Posts = append(page.Posts, p)
	}
	slices.Reverse(page.Posts)
	err = position.advance(&page, data.Meta.Next)
	return page, err
}

// X paginates backwards. Keep the original lower bound and the high
// water mark together until the last page, one paid request per read.
type xTimelinePosition struct{ since, high, cursor string }

func (pos *xTimelinePosition) query(input AuthoredPostRequest) (url.Values, error) {
	q := url.Values{
		"max_results":  {strconv.Itoa(XAnalyticsTimelineSize)},
		"exclude":      {"replies,retweets"},
		"tweet.fields": {xAuthoredFields},
	}
	var rest string
	pos.since, rest, _ = strings.Cut(input.Position, ":")
	pos.high, pos.cursor, _ = strings.Cut(rest, ":")
	if pos.since != "" {
		if !validXAnalyticsID(pos.since) {
			return nil, authoredFailure("invalid_position")
		}
		q.Set("since_id", pos.since)
	} else if !input.Since.IsZero() {
		q.Set("start_time", input.Since.UTC().Format(time.RFC3339))
	}
	if pos.cursor != "" {
		q.Set("pagination_token", pos.cursor)
	}
	return q, nil
}

func (pos xTimelinePosition) advance(page *AuthoredPostPage, next string) error {
	if next != "" {
		if _, err := nativePostContinuation(next, pos.cursor); err != nil {
			return err
		}
		page.Next = pos.since + ":" + pos.high + ":" + next
		page.More = true
	} else if pos.high != "" {
		page.Next = pos.high
	}
	return nil
}

func newerXID(id, than string) bool {
	return len(id) > len(than) || (len(id) == len(than) && id > than)
}

func xDetailFields() url.Values {
	return url.Values{
		"tweet.fields": {xAuthoredFields},
		"expansions":   {"attachments.media_keys"},
		"media.fields": {"media_key,type,url,alt_text,width,height,duration_ms,variants"},
	}
}

func (x *XAdapter) ReadAuthoredThread(ctx context.Context, token string, input AuthoredPostRequest, id string) (AuthoredPostPage, error) {
	var page AuthoredPostPage
	if !validXAnalyticsID(input.AccountID) || !validXAnalyticsID(id) {
		return page, authoredFailure("invalid_post")
	}
	q := xDetailFields()
	q.Set("expansions", "author_id,attachments.media_keys")
	q.Set("user.fields", "username,protected")
	var data xAuthoredResponse[*xAuthoredPost]
	if err := x.authoredGet(ctx, token, "/2/tweets/"+id, q, &data, &page); err != nil {
		return page, err
	}
	data.Includes.charge(&page, 0)
	if data.Data == nil {
		if len(data.Errors) > 0 && strings.HasSuffix(data.Errors[0].Type, "/resource-not-found") {
			return page, ErrAuthoredPostGone
		}
		return page, authoredFailure("missing_x_post")
	}
	page.BilledPosts++
	post := data.Data
	if post.AuthorID != input.AccountID || !post.validVersion() || (post.ID != id && !slices.Contains(post.History, id)) {
		return page, authoredFailure("post_mismatch")
	}
	if len(data.Errors) > 0 {
		return page, authoredFailure("partial_x_response")
	}
	audience, handle := data.Includes.author(input)
	root := post.project(audience, data.Includes.Media)
	if root.Kind != AuthoredOriginal || root.Audience != AuthoredPublic {
		page.Posts = []AuthoredPost{root}
		return page, nil
	}
	err := x.authoredReplies(ctx, token, input, handle, root, &page)
	return page, err
}

func (inc xAuthoredIncludes) author(input AuthoredPostRequest) (AuthoredAudience, string) {
	handle := input.AccountHandle
	for _, user := range inc.Users {
		if user.ID != input.AccountID || user.Protected == nil {
			continue
		}
		if *user.Protected {
			return AuthoredLimited, ""
		}
		if user.Username != "" {
			handle = user.Username
		}
		return AuthoredPublic, handle
	}
	return AuthoredAudienceUnknown, ""
}

var authoredXHandle = regexp.MustCompile(`^[a-z0-9_]{1,15}$`)

func (x *XAdapter) authoredReplies(ctx context.Context, token string, input AuthoredPostRequest, handle string, root AuthoredPost, page *AuthoredPostPage) error {
	limit := 100
	if input.MaxPosts > 0 {
		limit = min(limit, input.MaxPosts-1)
	}
	if limit < 10 {
		return NewNativePostError(NativePostCostLimited, "search_minimum", 0)
	}
	author := NormalizeXHandle(handle)
	if !authoredXHandle.MatchString(author) {
		author = input.AccountID
	}
	q := xDetailFields()
	q.Set("max_results", strconv.Itoa(limit))
	q.Set("query", "conversation_id:"+root.ID+" from:"+author+" is:reply")
	data, err := x.authoredPage(ctx, token, "/2/tweets/search/recent", q, page)
	if err != nil {
		return err
	}
	var replies []AuthoredPost
	for _, post := range data.Data {
		if post.AuthorID != input.AccountID || !post.validVersion() {
			continue
		}
		p := post.project(root.Audience, data.Includes.Media)
		if p.ParentID != "" {
			replies = append(replies, p)
		}
	}
	if data.Meta.Next != "" {
		root.OtherParts = append(root.OtherParts, "more replies")
	}
	page.Posts = authoredThread(root, replies, input)
	return nil
}

func (post xAuthoredPost) validVersion() bool {
	if !validXAnalyticsID(post.ID) {
		return false
	}
	if len(post.History) == 0 {
		return true
	}
	for _, id := range post.History {
		if !validXAnalyticsID(id) {
			return false
		}
	}
	return post.History[len(post.History)-1] == post.ID
}

func (post xAuthoredPost) project(audience AuthoredAudience, media []xAuthoredMedia) AuthoredPost {
	p := AuthoredPost{
		ID: post.ID, RootID: post.Conversation, Kind: AuthoredOriginal, Audience: audience,
		CreatedAt: ProviderTime(post.CreatedAt), Language: post.Lang, URL: weblink.Clean(xContentURL(post.ID)),
		Sensitive: post.Sensitive, HasPoll: len(post.Attachments.PollIDs) > 0,
	}
	if len(post.History) > 1 {
		p.ID, p.Aliases = post.History[0], post.History[1:]
		// An edit is a new Snowflake. Its timestamp must not move the
		// original across a rule's activation time.
		p.CreatedAt = xPostTime(p.ID)
		p.EditedAt = xPostTime(post.ID)
	}
	if p.RootID == "" {
		p.RootID = p.ID
	}
	if post.Community != "" || hasJSONValue(post.Scopes) || hasJSONValue(post.Withheld) {
		p.Audience = AuthoredLimited
	}
	if hasJSONValue(post.Article) {
		p.OtherParts = append(p.OtherParts, "an article")
	}
	var quote string
	for _, ref := range post.References {
		switch ref.Type {
		case "replied_to":
			p.ParentID = ref.ID
			p.Kind = AuthoredSelfReply
		case "retweeted":
			p.Kind = AuthoredRepost
		case "quoted":
			quote = ref.ID
		}
	}
	if quote != "" {
		p.Kind = AuthoredQuote
	}
	post.fullText(&p, quote)
	for _, key := range post.Attachments.MediaKeys {
		p.Media = append(p.Media, xMediaByKey(media, key))
	}
	return p
}

// X Snowflakes encode milliseconds since the Twitter epoch above the
// worker and sequence bits. See https://docs.x.com/fundamentals/x-ids.
func xPostTime(id string) time.Time {
	n, err := strconv.ParseUint(id, 10, 64)
	if err != nil {
		return time.Time{}
	}
	return time.UnixMilli(int64(n>>22) + 1288834974657).UTC()
}
