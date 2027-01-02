package platform

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/openpost/backend/internal/weblink"
)

const (
	threadsDiscoveryScope = "threads_profile_discovery"
	threadsReadBase       = "https://graph.threads.net/v1.0/"
	threadsListFields     = "id,text,owner,timestamp,username,permalink,is_reply,is_quote_post,reposted_post,ghost_post_status,ghost_post_expiration_timestamp"
	threadsDetailFields   = threadsListFields + ",media_type,media_url,alt_text,gif_url,link_attachment_url,poll_attachment,text_entities,text_attachment,is_spoiler_media,children{id,media_type,media_url,alt_text,is_spoiler_media}"
)

func (t *ThreadsAdapter) AuthoredPostSupport() AuthoredPostSupport {
	return AuthoredPostSupport{Supported: true, RequiredScopes: []string{"threads_basic", threadsReadRepliesScope, threadsDiscoveryScope}, MinInterval: 3 * time.Minute, ThreadQuiet: 3 * time.Minute}
}

type authoredThreadsPost struct {
	nativeGraphPost
	Username     string
	Quote        bool            `json:"is_quote_post"`
	Ghost        string          `json:"ghost_post_status"`
	Expiration   string          `json:"ghost_post_expiration_timestamp"`
	MediaType    string          `json:"media_type"`
	MediaURL     string          `json:"media_url"`
	AltText      string          `json:"alt_text"`
	Link         string          `json:"link_attachment_url"`
	GIF          string          `json:"gif_url"`
	Poll         json.RawMessage `json:"poll_attachment"`
	Spoiler      bool            `json:"is_spoiler_media"`
	TextEntities json.RawMessage `json:"text_entities"`
	Attachment   *struct {
		Plaintext *string
		Link      string `json:"link_attachment_url"`
	} `json:"text_attachment"`
	Children metaGraphCollection[authoredThreadsPost]
}

func threadsPosition(p AuthoredPost) string {
	return strconv.FormatInt(p.CreatedAt.Unix(), 10) + ":" + p.ID
}

func (t *ThreadsAdapter) ListAuthoredPosts(ctx context.Context, token string, input AuthoredPostRequest) (AuthoredPostPage, error) {
	if !validThreadsID(input.AccountID) {
		return AuthoredPostPage{}, authoredFailure("invalid_account")
	}
	q := url.Values{"fields": {threadsListFields}, "limit": {"20"}, oauthParamAccessToken: {token}}
	since := input.Since.Unix()
	if input.Position != "" {
		stamp, _, _ := strings.Cut(input.Position, ":")
		at, err := strconv.ParseInt(stamp, 10, 64)
		if err != nil {
			return AuthoredPostPage{}, authoredFailure("invalid_position")
		}
		since = max(since, at)
	}
	if since > 0 {
		q.Set("since", strconv.FormatInt(since, 10))
	}
	endpoint := threadsReadBase + input.AccountID + "/threads?" + q.Encode()
	items, err := fetchMetaGraphEdge[authoredThreadsPost](ctx, endpoint, "threads", &metaGraphBudget{})
	if err != nil {
		return AuthoredPostPage{}, classifyNativePostError(normalizeMetaPublishError(err))
	}
	var posts []AuthoredPost
	for _, item := range items {
		if item.Owner.ID != input.AccountID || item.IsReply {
			continue
		}
		p := item.post()
		if !validThreadsID(p.ID) || p.CreatedAt.IsZero() {
			return AuthoredPostPage{}, authoredFailure("invalid_thread")
		}
		if threadsPosition(p) == input.Position {
			break
		}
		if p.CreatedAt.After(input.Since) && p.CreatedAt.Unix() >= since {
			posts = append(posts, p)
		}
	}
	return authoredList(input, posts, threadsPosition), nil
}

func readThreadsPart(ctx context.Context, token, id string) (authoredThreadsPost, error) {
	var item authoredThreadsPost
	if !validThreadsID(id) {
		return item, authoredFailure("invalid_post")
	}
	endpoint := threadsReadBase + id + "?fields=" + url.QueryEscape(threadsDetailFields)
	body, err := doMetaRequest(ctx, http.MethodGet, endpoint, nil, bearerHeaders(token))
	if err != nil {
		return item, authoredReadError(metaCommentReadError(err))
	}
	if json.Unmarshal(body, &item) != nil || item.ID != id || ProviderTime(item.Timestamp).IsZero() {
		return item, authoredFailure("invalid_thread")
	}
	return item, nil
}

// The owner's feed also shows private posts. Check the exact post on
// Meta's public profile edge rather than inferring visibility from a link
// or from who can reply.
func publicThreadsPosts(ctx context.Context, token, username string, root AuthoredPost, budget *metaGraphBudget) (map[string]bool, error) {
	ids := map[string]bool{}
	if username == "" || root.Audience == AuthoredLimited {
		return ids, nil
	}
	q := url.Values{"fields": {"id"}, "username": {username}, "since": {strconv.FormatInt(root.CreatedAt.Unix()-1, 10)}, oauthParamAccessToken: {token}}
	items, err := fetchMetaGraphEdge[struct{ ID string }](ctx, threadsReadBase+"profile_posts?"+q.Encode(), "public posts", budget)
	if err != nil {
		return nil, classifyNativePostError(normalizeMetaPublishError(err))
	}
	for _, item := range items {
		ids[item.ID] = true
	}
	return ids, nil
}

func (t *ThreadsAdapter) ReadAuthoredThread(ctx context.Context, token string, input AuthoredPostRequest, id string) (AuthoredPostPage, error) {
	item, err := readThreadsPart(ctx, token, id)
	if err != nil {
		return AuthoredPostPage{}, err
	}
	if input.AccountID == "" || item.Owner.ID != input.AccountID || item.IsReply {
		return AuthoredPostPage{}, authoredFailure("post_mismatch")
	}
	root := item.post()
	budget := &metaGraphBudget{}
	public, err := publicThreadsPosts(ctx, token, item.Username, root, budget)
	if err != nil {
		return AuthoredPostPage{}, err
	}
	if public[root.ID] {
		root.Audience = AuthoredPublic
	}
	replies, err := threadsReplyEdges(ctx, token, id, public, budget)
	if err != nil {
		return AuthoredPostPage{}, err
	}
	input.MaxPosts = authoredLimit(input, 50)
	return hydrateThreadsReplies(ctx, token, authoredThread(root, replies, input))
}

func hydrateThreadsReplies(ctx context.Context, token string, parts []AuthoredPost) (AuthoredPostPage, error) {
	// The conversation omits text attachments, alt text and spoiler flags.
	// Hydrate only replies connected by an unbroken chain of owned parents.
	for i, edge := range parts[1:] {
		detail, readErr := readThreadsPart(ctx, token, edge.ID)
		if readErr != nil {
			return AuthoredPostPage{}, readErr
		}
		p := detail.post()
		p.RootID, p.ParentID = edge.RootID, edge.ParentID
		if p.Kind == AuthoredOriginal || p.Kind == AuthoredReply {
			p.Kind = AuthoredSelfReply
		}
		if p.Audience != AuthoredLimited {
			p.Audience = edge.Audience
		}
		parts[i+1] = p
	}
	return AuthoredPostPage{Posts: parts}, nil
}

func (item authoredThreadsPost) post() AuthoredPost {
	p := AuthoredPost{
		ID: item.ID, RootID: item.ID, Kind: AuthoredOriginal, CreatedAt: ProviderTime(item.Timestamp),
		Text: item.Text, URL: weblink.Clean(item.Permalink), HasPoll: hasJSONValue(item.Poll),
	}
	switch {
	case item.RepostedPost != nil || item.MediaType == "REPOST_FACADE":
		p.Kind = AuthoredRepost
	case item.Quote:
		p.Kind = AuthoredQuote
	case item.IsReply:
		p.Kind = AuthoredReply
	}
	if item.Ghost != "" || item.Expiration != "" {
		p.Audience = AuthoredLimited
	}
	item.addText(&p)
	p.Sensitive = item.Spoiler || strings.Contains(strings.ToLower(string(item.TextEntities)), "spoiler")
	if item.GIF != "" {
		p.Media = append(p.Media, AuthoredMedia{Kind: AuthoredGIF, ID: item.ID + " gif", URL: item.GIF})
	}
	if item.MediaType == "CAROUSEL_ALBUM" {
		for _, child := range item.Children.Data {
			child.addMedia(&p)
		}
		if len(item.Children.Data) == 0 || item.Children.Paging.Next != "" {
			p.OtherParts = append(p.OtherParts, "more carousel items")
		}
	} else {
		item.addMedia(&p)
	}
	return p
}

func (item authoredThreadsPost) addMedia(p *AuthoredPost) {
	p.Sensitive = p.Sensitive || item.Spoiler
	m := AuthoredMedia{ID: item.ID, URL: item.MediaURL, AltText: item.AltText}
	switch item.MediaType {
	case "IMAGE":
		m.Kind = AuthoredImage
	case "VIDEO":
		m.Kind = AuthoredVideo
	case "", "TEXT_POST", "REPOST_FACADE":
		return
	case "AUDIO":
		p.OtherParts = append(p.OtherParts, "an audio recording")
		return
	default:
		p.OtherParts = append(p.OtherParts, "an attachment")
		return
	}
	p.Media = append(p.Media, m)
}

func threadsReplyEdges(ctx context.Context, token, id string, public map[string]bool, budget *metaGraphBudget) ([]AuthoredPost, error) {
	q := url.Values{"fields": {"id,timestamp,is_reply_owned_by_me,root_post,replied_to,hide_status"}, oauthParamAccessToken: {token}}
	type reply struct {
		threadsGraphComment
		Root struct{ ID string } `json:"root_post"`
	}
	conversation, err := fetchMetaGraphEdge[reply](ctx, threadsReadBase+id+"/conversation?"+q.Encode(), "threads replies", budget)
	if err != nil {
		return nil, authoredReadError(metaCommentReadError(err))
	}
	var replies []AuthoredPost
	for _, r := range conversation {
		if !r.IsReplyOwnedByMe || r.Root.ID != id || r.RepliedTo.ID == "" {
			continue
		}
		p := AuthoredPost{ID: r.ID, RootID: id, ParentID: r.RepliedTo.ID, Kind: AuthoredSelfReply, CreatedAt: ProviderTime(r.Timestamp)}
		switch r.HideStatus {
		case "", "NOT_HUSHED", "UNHUSHED":
			if public[p.ID] {
				p.Audience = AuthoredPublic
			}
		default:
			p.Audience = AuthoredLimited
		}
		replies = append(replies, p)
	}
	return replies, nil
}

// Threads returns visible handles without the identities behind them.
// Keep the byte spans for plain-name fallback and leave IDs unknown.
var threadsHandle = regexp.MustCompile(`(?:^|[[:space:](])(@[a-zA-Z0-9_][a-zA-Z0-9_.]*)`)

func (item authoredThreadsPost) addText(p *AuthoredPost) {
	if a := item.Attachment; a != nil {
		if a.Plaintext == nil {
			p.OtherParts = append(p.OtherParts, "a text attachment")
		} else {
			if p.Text != "" {
				p.Text += "\n\n"
			}
			p.Text += *a.Plaintext
		}
		p.card(a.Link)
	}
	p.card(item.Link)
	for _, match := range threadsHandle.FindAllStringSubmatchIndex(p.Text, -1) {
		start := match[2]
		handle := strings.TrimRight(p.Text[start+1:match[3]], ".")
		p.Mentions = append(p.Mentions, AuthoredMention{Start: start, End: start + 1 + len(handle), Handle: handle})
	}
}
