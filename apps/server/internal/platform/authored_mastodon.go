package platform

import (
	"cmp"
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/openpost/backend/internal/webhtml"
	"github.com/openpost/backend/internal/weblink"
	"golang.org/x/net/html"
)

func authoredStatusSupport() AuthoredPostSupport {
	return AuthoredPostSupport{Supported: true, RequiredScopes: []string{"read"}, MinInterval: time.Minute, ThreadQuiet: 2 * time.Minute}
}

func (m *MastodonAdapter) AuthoredPostSupport() AuthoredPostSupport { return authoredStatusSupport() }

func (p *PixelfedAdapter) AuthoredPostSupport() AuthoredPostSupport {
	return authoredStatusSupport()
}

func (m *MastodonAdapter) ListAuthoredPosts(ctx context.Context, token string, input AuthoredPostRequest) (AuthoredPostPage, error) {
	return m.compat.authoredStatuses(ctx, token, input, false)
}
func (p *PixelfedAdapter) ListAuthoredPosts(ctx context.Context, token string, input AuthoredPostRequest) (AuthoredPostPage, error) {
	return p.compat.authoredStatuses(ctx, token, input, true)
}
func (m *MastodonAdapter) ReadAuthoredThread(ctx context.Context, token string, input AuthoredPostRequest, id string) (AuthoredPostPage, error) {
	return m.compat.authoredContext(ctx, token, input, id)
}
func (p *PixelfedAdapter) ReadAuthoredThread(ctx context.Context, token string, input AuthoredPostRequest, id string) (AuthoredPostPage, error) {
	return p.compat.authoredContext(ctx, token, input, id)
}

type authoredStatus struct {
	mastodonNativeStatus
	EditedAt      string `json:"edited_at"`
	ParentAccount string `json:"in_reply_to_account_id"`
	Sensitive     bool
	LocalOnly     bool `json:"local_only"`
	Language      string
	Quote, Poll   json.RawMessage
	QuoteID       string `json:"quote_id"`
	Mentions      []struct{ ID, Acct, URL string }
	Card          struct{ URL string }
	Attachments   []struct {
		ID, Type, URL, Description string
		Meta                       struct {
			Original struct {
				Width, Height int
				Duration      float64
			}
		}
	} `json:"media_attachments"`
}

func validStatusID(id string) bool { return safeContentID.MatchString(id) && id != "." && id != ".." }

func (c mastodonCompatCredentials) statusPage(ctx context.Context, token, account string, q url.Values) ([]authoredStatus, error) {
	if !validStatusID(account) || c.instanceURL == "" {
		return nil, authoredFailure("invalid_account")
	}
	endpoint := nativePostEndpoint(c.instanceURL, "/api/v1/accounts/"+account+"/statuses", q)
	data, err := DoBearerJSON[[]authoredStatus](ctx, http.MethodGet, endpoint, token, nil, "account statuses")
	if err != nil {
		return nil, classifyNativePostError(err)
	}
	if data == nil || *data == nil {
		return nil, authoredFailure("missing_statuses")
	}
	return *data, nil
}

func (c mastodonCompatCredentials) authoredStatuses(ctx context.Context, token string, input AuthoredPostRequest, pixelfed bool) (AuthoredPostPage, error) {
	limit := 20
	q := url.Values{"exclude_reblogs": {"true"}, "exclude_replies": {"true"}}
	if input.Position != "" {
		q.Set("min_id", input.Position)
		// Mastodon returns the nearest newer IDs, one page a read. Pixelfed
		// applies min_id to a descending query, so walk back to it there.
		if !pixelfed {
			q.Set("limit", strconv.Itoa(authoredLimit(input, limit)))
			return c.nextStatuses(ctx, token, input, q)
		}
	}
	q.Set("limit", strconv.Itoa(limit))

	var posts []AuthoredPost
	var newest string
	for range authoredPageLimit {
		items, err := c.statusPage(ctx, token, input.AccountID, q)
		if err != nil {
			return AuthoredPostPage{}, err
		}
		pagePosts, err := ownedStatuses(ctx, items, input, false)
		if err != nil {
			return AuthoredPostPage{}, err
		}
		posts = append(posts, pagePosts...)
		if len(items) > 0 {
			newest = cmp.Or(newest, items[0].ID)
		}
		if len(items) < limit || !ProviderTime(items[len(items)-1].CreatedAt).After(input.Since) {
			page := authoredList(input, posts, statusPosition)
			page.seen(newest)
			return page, nil
		}
		cursor := items[len(items)-1].ID
		if cursor == "" || cursor == q.Get("max_id") {
			return AuthoredPostPage{}, authoredFailure("invalid_cursor")
		}
		q.Set("max_id", cursor)
	}
	return AuthoredPostPage{}, authoredFailure("status_page_limit")
}

func statusPosition(p AuthoredPost) string { return p.ID }

func (c mastodonCompatCredentials) nextStatuses(ctx context.Context, token string, input AuthoredPostRequest, q url.Values) (AuthoredPostPage, error) {
	items, err := c.statusPage(ctx, token, input.AccountID, q)
	if err != nil {
		return AuthoredPostPage{}, err
	}
	posts, err := ownedStatuses(ctx, items, input, false)
	if err != nil {
		return AuthoredPostPage{}, err
	}
	page := authoredList(input, posts, statusPosition)
	if len(items) > 0 {
		page.seen(items[0].ID)
		page.More = strconv.Itoa(len(items)) == q.Get("limit") && page.Next != input.Position
	}
	return page, nil
}

func (c mastodonCompatCredentials) authoredContext(ctx context.Context, token string, input AuthoredPostRequest, id string) (AuthoredPostPage, error) {
	if !validStatusID(id) || input.AccountID == "" {
		return AuthoredPostPage{}, authoredFailure("invalid_status")
	}
	endpoint := c.instanceURL + "/api/v1/statuses/" + id
	status, err := DoBearerJSON[authoredStatus](ctx, http.MethodGet, endpoint, token, nil, "status")
	if err != nil {
		return AuthoredPostPage{}, authoredReadError(err)
	}
	if status == nil || status.ID != id || status.Account.ID != input.AccountID {
		return AuthoredPostPage{}, authoredFailure("status_mismatch")
	}
	root, err := status.post(ctx)
	if err != nil {
		return AuthoredPostPage{}, err
	}
	conversation, err := DoBearerJSON[struct{ Descendants []authoredStatus }](ctx, http.MethodGet, endpoint+"/context", token, nil, "status context")
	if err != nil {
		return AuthoredPostPage{}, authoredReadError(err)
	}
	if conversation == nil || conversation.Descendants == nil {
		return AuthoredPostPage{}, authoredFailure("missing_context")
	}
	replies, err := ownedStatuses(ctx, conversation.Descendants, input, true)
	if err != nil {
		return AuthoredPostPage{}, err
	}
	if len(conversation.Descendants) >= 4096 {
		root.OtherParts = append(root.OtherParts, "more replies")
	}
	return AuthoredPostPage{Posts: authoredThread(root, replies, input)}, nil
}

func ownedStatuses(ctx context.Context, items []authoredStatus, input AuthoredPostRequest, replies bool) ([]AuthoredPost, error) {
	var posts []AuthoredPost
	for _, s := range items {
		if s.Account.ID != input.AccountID || s.Reblog != nil || (s.InReplyToID != "") != replies {
			continue
		}
		if replies && s.ParentAccount != input.AccountID {
			continue
		}
		p, err := s.post(ctx)
		if err != nil {
			return nil, err
		}
		if replies || (p.ID != input.Position && p.CreatedAt.After(input.Since)) {
			posts = append(posts, p)
		}
	}
	return posts, nil
}

func (s authoredStatus) post(ctx context.Context) (AuthoredPost, error) {
	p := AuthoredPost{
		ID: s.ID, RootID: s.ID, ParentID: s.InReplyToID, Kind: AuthoredOriginal, URL: weblink.Clean(s.URL),
		CreatedAt: ProviderTime(s.CreatedAt), EditedAt: ProviderTime(s.EditedAt), Language: s.Language,
		ContentWarning: s.Spoiler, Sensitive: s.Sensitive, HasPoll: hasJSONValue(s.Poll),
	}
	if p.CreatedAt.IsZero() || p.ID == "" {
		return p, authoredFailure("invalid_status")
	}
	switch s.Visibility {
	case "public":
		p.Audience = AuthoredPublic
	case "unlisted":
		p.Audience = AuthoredUnlisted
	case "":
		p.Audience = AuthoredAudienceUnknown
	default:
		p.Audience = AuthoredLimited
	}
	if s.LocalOnly {
		p.Audience = AuthoredLimited
	}
	if p.ParentID != "" {
		p.RootID, p.Kind = "", AuthoredReply
		if s.ParentAccount == s.Account.ID {
			p.Kind = AuthoredSelfReply
		}
	}
	if s.Reblog != nil {
		p.Kind = AuthoredRepost
	} else if hasJSONValue(s.Quote) || s.QuoteID != "" {
		p.Kind = AuthoredQuote
	}
	if err := s.plainText(ctx, &p); err != nil {
		if ctx.Err() != nil {
			return p, authoredFailure("interrupted")
		}
		p.OtherParts = append(p.OtherParts, unreadableText)
	}
	p.card(s.Card.URL)
	s.addAttachments(&p)
	return p, nil
}

func (s authoredStatus) addAttachments(p *AuthoredPost) {
	for _, a := range s.Attachments {
		original := a.Meta.Original
		media := AuthoredMedia{ID: a.ID, URL: a.URL, AltText: a.Description, Width: original.Width, Height: original.Height, Duration: time.Duration(original.Duration * float64(time.Second))}
		switch a.Type {
		case "image":
			media.Kind = AuthoredImage
		case "video":
			media.Kind = AuthoredVideo
		case "gifv":
			media.Kind = AuthoredGIF
		default:
			p.OtherParts = append(p.OtherParts, "an attachment")
			continue
		}
		p.Media = append(p.Media, media)
	}
}

// Mastodon abbreviates links with nested spans. Use the actual href,
// retaining the visible text of mentions and hashtags.
func (s authoredStatus) plainText(ctx context.Context, p *AuthoredPost) error {
	doc, err := webhtml.Parse(ctx, []byte(s.Content))
	if err != nil {
		return err
	}
	mentions := map[string]AuthoredMention{}
	for _, m := range s.Mentions {
		if m.URL != "" {
			mentions[m.URL] = AuthoredMention{ProviderID: m.ID, Handle: m.Acct, ProfileURL: weblink.Clean(m.URL)}
		}
	}
	var out strings.Builder
	var render func(*html.Node)
	render = func(node *html.Node) {
		if node.Type == html.TextNode {
			out.WriteString(node.Data)
			return
		}
		if node.Type != html.ElementNode {
			return
		}
		switch node.Data {
		case "br":
			out.WriteByte('\n')
			return
		case "a":
			writeStatusLink(node, &out, p, mentions)
			return
		case "img":
			out.WriteString(webhtml.Attr(node, "alt"))
			return
		case "script", "style":
			return
		}
		for child := node.FirstChild; child != nil; child = child.NextSibling {
			render(child)
		}
		if node.Data == "p" {
			out.WriteString("\n\n")
		}
	}
	for _, body := range doc.Find("body") {
		render(body)
	}
	p.Text = strings.TrimRight(out.String(), "\n")
	return nil
}

func writeStatusLink(node *html.Node, out *strings.Builder, p *AuthoredPost, mentions map[string]AuthoredMention) {
	href := webhtml.Attr(node, "href")
	label := webhtml.Selection{node}.Text()
	if m, ok := mentions[href]; ok {
		m.Start = out.Len()
		out.WriteString(label)
		m.End = out.Len()
		p.Mentions = append(p.Mentions, m)
	} else if strings.HasPrefix(label, "#") || href == "" {
		out.WriteString(label)
	} else {
		out.WriteString(href)
	}
}
