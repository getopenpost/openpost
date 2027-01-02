package platform

import (
	"context"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/openpost/backend/internal/textutil"
	"github.com/openpost/backend/internal/weblink"
)

type nativeGraphAttachment struct {
	Target struct {
		ID string `json:"id"`
	} `json:"target"`
	Subattachments struct {
		Data []nativeGraphAttachment `json:"data"`
	} `json:"subattachments"`
}

type nativeGraphPost struct {
	Attachments struct {
		Data []nativeGraphAttachment `json:"data"`
	} `json:"attachments"`
	ID           string `json:"id"`
	Caption      string `json:"caption"`
	Text         string `json:"text"`
	Message      string `json:"message"`
	Timestamp    string `json:"timestamp"`
	CreatedTime  string `json:"created_time"`
	Permalink    string `json:"permalink"`
	PermalinkURL string `json:"permalink_url"`
	ParentID     string `json:"parent_id"`
	IsPublished  *bool  `json:"is_published"`
	From         struct {
		ID string `json:"id"`
	} `json:"from"`
	Owner struct {
		ID string `json:"id"`
	} `json:"owner"`
	IsReply      bool `json:"is_reply"`
	RepostedPost *struct {
		ID string `json:"id"`
	} `json:"reposted_post"`
}

type nativeGraphResponse struct {
	Data   []nativeGraphPost `json:"data"`
	Paging struct {
		Cursors struct {
			After string `json:"after"`
		} `json:"cursors"`
		Next string `json:"next"`
	} `json:"paging"`
}

func (t *ThreadsAdapter) NativePostSupport() NativePostSupport {
	return nativePostSupport("threads_basic")
}
func (i *InstagramAdapter) NativePostSupport() NativePostSupport {
	return nativePostSupport(i.instagramScope("instagram_basic"))
}
func (f *FacebookAdapter) NativePostSupport() NativePostSupport {
	return nativePostSupport("pages_read_engagement")
}

func (t *ThreadsAdapter) ListNativePosts(ctx context.Context, token string, input NativePostRequest) (NativePostPage, error) {
	accountID := strings.TrimSpace(input.AccountID)
	return listNativeGraphPosts(ctx, token, input, "https://graph.threads.net/v1.0/"+url.PathEscape(accountID)+"/threads", "id,text,timestamp,permalink,owner,is_reply,reposted_post", providerThreads)
}
func (i *InstagramAdapter) ListNativePosts(ctx context.Context, token string, input NativePostRequest) (NativePostPage, error) {
	accountID := strings.TrimSpace(input.AccountID)
	fields := "id,caption,timestamp,permalink"
	// Facebook Login stores the IGUser ID returned by owner. Instagram
	// Login uses its own user_id, which need not be that Graph ID.
	if !i.instagramLogin {
		fields += ",owner"
	}
	return listNativeGraphPosts(ctx, token, input, i.graphURL(url.PathEscape(accountID)+"/media"), fields, providerInstagram)
}
func (f *FacebookAdapter) ListNativePosts(ctx context.Context, token string, input NativePostRequest) (NativePostPage, error) {
	accountID := strings.TrimSpace(input.AccountID)
	// The Page's posts edge excludes visitor posts. Also verify returned authors
	// so a provider-side feed change cannot import somebody else's content.
	return listNativeGraphPosts(ctx, token, input, f.graphURL(url.PathEscape(accountID)+"/posts"), "id,message,created_time,permalink_url,from,parent_id,is_published,attachments{target,subattachments{target}}", providerFacebook)
}
func listNativeGraphPosts(ctx context.Context, token string, input NativePostRequest, endpoint, fields, provider string) (NativePostPage, error) {
	posts, page, err := readNativeGraphPage(ctx, token, input, endpoint, fields, provider)
	if err != nil {
		return page, err
	}
	accountID := strings.TrimSpace(input.AccountID)
	for _, post := range posts {
		if !post.eligible(accountID, provider, input.IncludeReposts) {
			continue
		}
		externalURL := sanitizeProviderExternalURL(provider, textutil.FirstNonEmpty(post.Permalink, post.PermalinkURL))
		appendNativePost(&page, input, NativePostItem{ProviderPostID: post.ID, IdentityAliases: nativeGraphIdentityAliases(provider, post), Text: textutil.FirstNonEmpty(post.Text, post.Caption, post.Message), ExternalURL: weblink.Clean(externalURL), PublishedAt: ProviderTime(textutil.FirstNonEmpty(post.Timestamp, post.CreatedTime))})
	}
	return page, nil
}

func readNativeGraphPage(ctx context.Context, token string, input NativePostRequest, endpoint, fields, provider string) ([]nativeGraphPost, NativePostPage, error) {
	accountID := strings.TrimSpace(input.AccountID)
	if accountID == "" {
		return nil, NativePostPage{}, NewNativePostError(NativePostFailed, "missing_account", 0)
	}
	query := url.Values{"fields": {fields}, "limit": {strconv.Itoa(nativePostPageSize(input, nativePostSupport()))}}
	if err := setNativeGraphCursor(query, input.Cursor, provider); err != nil {
		return nil, NativePostPage{}, err
	}
	if !input.PublishedAfter.IsZero() {
		query.Set("since", strconv.FormatInt(input.PublishedAfter.Unix(), 10))
	}
	body, requestErr := doMetaRequest(ctx, http.MethodGet, endpoint+"?"+query.Encode(), nil, bearerHeaders(token))
	result, err := decodeJSONResponse[nativeGraphResponse](body, requestErr, "native posts")
	if err != nil {
		return nil, NativePostPage{}, classifyNativePostError(normalizeMetaPublishError(err))
	}
	if result == nil || result.Data == nil {
		return nil, NativePostPage{}, NewNativePostError(NativePostFailed, "empty_provider_response", 0)
	}
	next := ""
	if result.Paging.Next != "" {
		next = result.Paging.Cursors.After
		if next == "" {
			next = nativeGraphNextCursor(endpoint, result.Paging.Next, provider)
		}
		if next == "" {
			return nil, NativePostPage{}, NewNativePostError(NativePostFailed, "missing_provider_cursor", 0)
		}
	}
	page, err := nativePostContinuation(next, input.Cursor)
	if err != nil {
		return nil, page, err
	}
	return result.Data, page, nil
}

func setNativeGraphCursor(query url.Values, cursor, provider string) error {
	if timed, ok := strings.CutPrefix(cursor, "until:"); ok && provider == providerFacebook {
		until, pagingToken, _ := strings.Cut(timed, ":")
		if timestamp, err := strconv.ParseInt(until, 10, 64); err != nil || timestamp <= 0 {
			return NewNativePostError(NativePostFailed, "invalid_cursor", 0)
		}
		query.Set("until", until)
		if pagingToken != "" {
			query.Set("__paging_token", pagingToken)
		}
	} else if cursor != "" {
		query.Set("after", cursor)
	}
	return nil
}

// Graph can return a continuation only in paging.next. Keep just the
// pagination values, never the URL, access token or provider-supplied filters.
func nativeGraphNextCursor(endpoint, rawNext, provider string) string {
	initial, err := url.Parse(endpoint)
	if err != nil {
		return ""
	}
	confirmed, err := validatedMetaNextURL(initial, rawNext)
	if err != nil {
		return ""
	}
	next, _ := url.Parse(confirmed)
	q := next.Query()
	if after := q.Get("after"); after != "" {
		return after
	}
	if until, err := strconv.ParseInt(q.Get("until"), 10, 64); provider == providerFacebook && err == nil && until > 0 {
		return "until:" + strconv.FormatInt(until, 10) + ":" + q.Get("__paging_token")
	}
	return ""
}

func (post nativeGraphPost) eligible(accountID, provider string, includeReposts bool) bool {
	if post.IsReply {
		return false
	}
	if post.RepostedPost != nil {
		return includeReposts && provider == providerThreads && post.ownedRepost(accountID)
	}
	if provider == providerFacebook {
		return post.ParentID == "" && post.publishedBy(accountID)
	}
	return post.Owner.ID == "" || post.Owner.ID == accountID
}

// publishedBy reports whether the Page itself has this post live. A compound
// ID names the Page that wrote it, whoever shows it.
func (post nativeGraphPost) publishedBy(pageID string) bool {
	if post.From.ID != pageID || (post.IsPublished != nil && !*post.IsPublished) {
		return false
	}
	author, _, compound := strings.Cut(strings.TrimSpace(post.ID), "_")
	return !compound || author == pageID
}

// Only the member's own repost ID can be sent to the insights endpoint.
func (post nativeGraphPost) ownedRepost(accountID string) bool {
	source := post.RepostedPost
	return accountID != "" && post.Owner.ID == accountID && source != nil &&
		source.ID != "" && post.ID != "" && source.ID != post.ID
}

func nativeGraphIdentityAliases(provider string, post nativeGraphPost) []string {
	if provider != providerFacebook {
		return nil
	}
	ids := make([]string, 0, len(post.Attachments.Data))
	for _, attachment := range post.Attachments.Data {
		if id := strings.TrimSpace(attachment.Target.ID); id != "" {
			ids = append(ids, id)
		}
		for _, child := range attachment.Subattachments.Data {
			if id := strings.TrimSpace(child.Target.ID); id != "" {
				ids = append(ids, id)
			}
		}
		if len(ids) >= NativePostMaxPageSize {
			return ids[:NativePostMaxPageSize]
		}
	}
	return ids
}
