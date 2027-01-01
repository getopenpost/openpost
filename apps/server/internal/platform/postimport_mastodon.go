package platform

import (
	"context"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/openpost/backend/internal/weblink"
	"golang.org/x/net/html"
)

type mastodonNativeStatus struct {
	Visibility string `json:"visibility"`
	ID         string `json:"id"`
	CreatedAt  string `json:"created_at"`
	Content    string `json:"content"`
	Spoiler    string `json:"spoiler_text"`
	URL        string `json:"url"`
	Reblog     *struct {
		ID string `json:"id"`
	} `json:"reblog"`
	InReplyToID string `json:"in_reply_to_id"`
	Account     struct {
		ID       string `json:"id"`
		Username string `json:"username"`
	} `json:"account"`
}

// NativePostSupport declares Mastodon native-read support.
func (m *MastodonAdapter) NativePostSupport() NativePostSupport {
	return mastodonNativeSupport()
}

func mastodonNativeSupport() NativePostSupport {
	return NativePostSupport{Supported: true, MinPageSize: 1, MaxPageSize: 40}
}

// ListNativePosts reads the connected account's own Mastodon statuses.
// Server-side exclude_replies and exclude_reblogs keep the read to originals;
// the account-ID check below is the defense in depth. One read per page.
func (m *MastodonAdapter) ListNativePosts(ctx context.Context, accessToken string, input NativePostRequest) (NativePostPage, error) {
	return m.listNativeStatuses(ctx, accessToken, input, mastodonNativeFallbackURL)
}

func (m *MastodonAdapter) listNativeStatuses(
	ctx context.Context,
	accessToken string,
	input NativePostRequest,
	fallbackURL func(instanceURL, username, id string) string,
) (NativePostPage, error) {
	accountID := strings.TrimSpace(input.AccountID)
	instanceURL := strings.TrimRight(strings.TrimSpace(input.InstanceURL), "/")
	if instanceURL == "" {
		instanceURL = strings.TrimRight(strings.TrimSpace(m.compat.instanceURL), "/")
	}
	if accountID == "" || instanceURL == "" {
		return NativePostPage{}, NewNativePostError(NativePostFailed, "missing_account_or_instance", 0)
	}
	instanceOrigin, ok := parseExternalPostURL(instanceURL)
	if !ok {
		return NativePostPage{}, NewNativePostError(NativePostFailed, "invalid_instance", 0)
	}
	pageSize := nativePostPageSize(input, m.NativePostSupport())
	params := url.Values{
		"exclude_replies": {"true"},
		"exclude_reblogs": {"true"},
		"limit":           {strconv.Itoa(pageSize)},
	}
	if cursor := strings.TrimSpace(input.Cursor); cursor != "" {
		params.Set("max_id", cursor)
	}
	endpoint := nativePostEndpoint(instanceURL, "/api/v1/accounts/"+url.PathEscape(accountID)+"/statuses", params)
	statuses, err := DoBearerJSON[[]mastodonNativeStatus](ctx, "GET", endpoint, accessToken, nil, "mastodon account statuses")
	if err != nil {
		return NativePostPage{}, classifyNativePostError(err)
	}
	if statuses == nil || *statuses == nil {
		return NativePostPage{}, NewNativePostError(NativePostFailed, "empty_provider_response", 0)
	}
	return buildMastodonNativePage(*statuses, input, instanceURL, instanceOrigin, fallbackURL)
}

func buildMastodonNativePage(
	statuses []mastodonNativeStatus,
	input NativePostRequest,
	instanceURL string,
	instanceOrigin *parsedExternalURL,
	fallbackURL func(instanceURL, username, id string) string,
) (NativePostPage, error) {
	page := NativePostPage{Coverage: NativePostComplete}
	accountID := strings.TrimSpace(input.AccountID)
	seen := make(map[string]struct{}, len(statuses))
	var oldest string
	for _, status := range statuses {
		id := strings.TrimSpace(status.ID)
		if id == "" {
			continue
		}
		oldest = id
		if !isMastodonOriginalStatus(status, accountID, seen) {
			continue
		}
		publishedAt := ProviderTime(status.CreatedAt)
		if publishedAt.IsZero() {
			continue
		}
		if !input.PublishedAfter.IsZero() && publishedAt.Before(input.PublishedAfter) {
			// Statuses are reverse-chronological: everything older than the
			// import watermark ends the window.
			page.Coverage = NativePostComplete
			page.NextCursor = ""
			return page, nil
		}
		item, ok := normalizeMastodonNativeItem(status, id, publishedAt, instanceURL, instanceOrigin, fallbackURL)
		if !ok {
			continue
		}
		seen[id] = struct{}{}
		page.Items = append(page.Items, item)
	}
	// Mastodon paginates with max_id; the oldest ID seen is the next cursor.
	// A short page means the account history is exhausted.
	pageSize := nativePostPageSize(input, mastodonNativeSupport())
	if oldest != "" && len(statuses) >= pageSize {
		if len(oldest) > 4096 || oldest == strings.TrimSpace(input.Cursor) {
			return NativePostPage{}, NewNativePostError(NativePostFailed, "invalid_provider_cursor", 0)
		}
		page.NextCursor = oldest
		page.Coverage = NativePostPartial
	}
	return page, nil
}

func isMastodonOriginalStatus(status mastodonNativeStatus, accountID string, seen map[string]struct{}) bool {
	// Authenticated listings can include private messages and followers-only posts.
	if status.Visibility != "public" {
		return false
	}
	// Boosts and replies are never imported, even if an instance ignores
	// the exclusion parameters.
	if status.Reblog != nil || strings.TrimSpace(status.InReplyToID) != "" {
		return false
	}
	if strings.TrimSpace(status.Account.ID) != accountID {
		return false
	}
	_, duplicate := seen[strings.TrimSpace(status.ID)]
	return !duplicate
}

func normalizeMastodonNativeItem(
	status mastodonNativeStatus,
	id string,
	publishedAt time.Time,
	instanceURL string,
	instanceOrigin *parsedExternalURL,
	fallbackURL func(instanceURL, username, id string) string,
) (NativePostItem, bool) {
	externalURL, validURL := resolveFediverseStatusURL(status.URL, instanceURL, instanceOrigin, status.Account.Username, id, fallbackURL)
	if !validURL {
		return NativePostItem{}, false
	}
	text := mastodonStatusText(status.Content)
	if spoiler := strings.TrimSpace(status.Spoiler); spoiler != "" {
		text = strings.TrimSpace(spoiler + "\n\n" + text)
	}
	item, err := NormalizeNativePostItem(NativePostItem{
		ProviderPostID: id,
		Text:           text,
		ExternalURL:    weblink.Clean(externalURL),
		PublishedAt:    publishedAt,
		Origin:         ImportedPostOriginExternal,
	})
	return item, err == nil
}

func resolveFediverseStatusURL(
	rawURL, instanceURL string,
	instanceOrigin *parsedExternalURL,
	username, id string,
	fallbackURL func(instanceURL, username, id string) string,
) (string, bool) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed != "" {
		parsed, ok := parseExternalPostURL(trimmed)
		if !ok || !sameInstanceOrigin(instanceOrigin, parsed) {
			return "", false
		}
		return trimmed, true
	}
	if fallbackURL == nil {
		return "", true
	}
	return fallbackURL(instanceURL, username, id), true
}

func mastodonNativeFallbackURL(instanceURL, username, id string) string {
	if built := mastodonContentURL(username, instanceURL, id); built != "" {
		return built
	}
	if safeContentID.MatchString(id) {
		return instanceURL + "/web/statuses/" + id
	}
	return ""
}

func pixelfedNativeFallbackURL(instanceURL, username, id string) string {
	if !safeContentID.MatchString(id) {
		return ""
	}
	user := strings.TrimPrefix(strings.TrimSpace(username), "@")
	if at := strings.Index(user, "@"); at >= 0 {
		user = user[:at]
	}
	if user != "" && safeContentID.MatchString(user) {
		return instanceURL + "/p/" + user + "/" + id
	}
	return instanceURL + "/i/web/post/" + id
}

// mastodonStatusText turns a status's HTML back into the text it was written
// as. Mastodon renders each paragraph as <p> and each line break as <br>, so
// only removing the tags ran paragraphs and lines together ("first linesecond
// line"). A <br> becomes a newline and a paragraph ends with a blank line;
// entities are decoded by the parser.
func mastodonStatusText(content string) string {
	doc, err := html.Parse(strings.NewReader(content))
	if err != nil {
		return strings.TrimSpace(stripHTMLTags(content))
	}
	var sb strings.Builder
	var walk func(*html.Node)
	walk = func(n *html.Node) {
		switch {
		case n.Type == html.TextNode:
			sb.WriteString(n.Data)
			return
		case n.Type == html.ElementNode && n.Data == "br":
			sb.WriteString("\n")
			return
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			walk(c)
		}
		if n.Type == html.ElementNode && n.Data == "p" {
			sb.WriteString("\n\n")
		}
	}
	walk(doc)
	return strings.TrimSpace(sb.String())
}
