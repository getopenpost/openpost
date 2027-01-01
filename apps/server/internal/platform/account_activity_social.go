package platform

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/openpost/backend/internal/inboxactivity"
	"github.com/openpost/backend/internal/weblink"
)

const maxMastodonExternalReplyRootLookups = 20

var (
	_ ExternalReplyActivityAdapter = (*BlueskyAdapter)(nil)
	_ ExternalReplyActivityAdapter = (*MastodonAdapter)(nil)
)

func (b *BlueskyAdapter) AccountActivitySupport() []AccountActivitySupport {
	return []AccountActivitySupport{{Feed: "mentions"}}
}

func (b *BlueskyAdapter) SupportsExternalReplyFeed() bool {
	return true
}

type blueskyNotification struct {
	URI       string                                            `json:"uri"`
	CID       string                                            `json:"cid"`
	Reason    string                                            `json:"reason"`
	IndexedAt time.Time                                         `json:"indexedAt"`
	Author    struct{ DID, Handle, DisplayName, Avatar string } `json:"author"`
	Record    struct {
		Text      string `json:"text"`
		CreatedAt string `json:"createdAt"`
		Reply     *struct {
			Root   inboxactivity.PostReference `json:"root"`
			Parent inboxactivity.PostReference `json:"parent"`
		} `json:"reply"`
	} `json:"record"`
}

func (b *BlueskyAdapter) ListAccountActivity(ctx context.Context, token, accountID string, input AccountActivityRequest) (AccountActivityPage, error) {
	if err := validateActivityRequest(input, "mentions", AccountActivityFeedExternalComments); err != nil {
		return AccountActivityPage{}, err
	}
	reason := "mention"
	if input.Feed == AccountActivityFeedExternalComments {
		reason = "reply"
	}
	query := url.Values{"reasons": {reason}, "limit": {"50"}}
	if input.Cursor != "" {
		query.Set("cursor", input.Cursor)
	}
	data, err := b.doRequest(ctx, http.MethodGet, b.pdsURL+"/xrpc/app.bsky.notification.listNotifications?"+query.Encode(), nil, bearerHeaders(token))
	if err != nil {
		return AccountActivityPage{}, err
	}
	var response struct {
		Cursor        string                `json:"cursor"`
		Notifications []blueskyNotification `json:"notifications"`
	}
	if err := json.Unmarshal(data, &response); err != nil {
		return AccountActivityPage{}, fmt.Errorf("decode Bluesky %s: %w", input.Feed, err)
	}
	if response.Notifications == nil || len(response.Notifications) > 50 {
		return AccountActivityPage{}, fmt.Errorf("invalid Bluesky %s page", input.Feed)
	}
	accountID = strings.TrimSpace(accountID)
	page := AccountActivityPage{NextCursor: response.Cursor}
	for _, notification := range response.Notifications {
		if notification.Reason != reason || notification.URI == "" || notification.CID == "" || notification.Author.DID == accountID {
			continue
		}
		if input.Feed == AccountActivityFeedExternalComments {
			if item, ok := blueskyExternalCommentItem(notification, accountID); ok {
				page.Items = append(page.Items, item)
			}
			continue
		}
		page.Items = append(page.Items, blueskyMentionItem(notification))
	}
	return page, validateActivityCursor(page.NextCursor)
}

func blueskyExternalCommentItem(notification blueskyNotification, accountID string) (AccountActivityItem, bool) {
	if notification.Record.Reply == nil {
		return AccountActivityItem{}, false
	}
	replyURI := strings.TrimSpace(notification.URI)
	replyCID := strings.TrimSpace(notification.CID)
	if !isValidBlueskyPostURI(replyURI) || replyCID == "" {
		return AccountActivityItem{}, false
	}
	root := inboxactivity.PostReference{
		URI: strings.TrimSpace(notification.Record.Reply.Root.URI),
		CID: strings.TrimSpace(notification.Record.Reply.Root.CID),
	}
	if accountID == "" || !isValidBlueskyPostURI(root.URI) || !strings.HasPrefix(root.URI, "at://"+accountID+"/app.bsky.feed.post/") || root.CID == "" {
		return AccountActivityItem{}, false
	}
	parent := inboxactivity.PostReference{
		URI: strings.TrimSpace(notification.Record.Reply.Parent.URI),
		CID: strings.TrimSpace(notification.Record.Reply.Parent.CID),
	}
	if !isValidBlueskyPostURI(parent.URI) || parent.CID == "" {
		parent = root
	}
	replyRef := inboxactivity.PostReference{URI: replyURI, CID: replyCID}
	id, _ := json.Marshal(map[string]any{"uri": replyRef.URI, "cid": replyRef.CID, "_root": map[string]string{"uri": root.URI, "cid": root.CID}})
	parentID, _ := json.Marshal(map[string]any{"uri": parent.URI, "cid": parent.CID, "_root": map[string]string{"uri": root.URI, "cid": root.CID}})
	return AccountActivityItem{
		Kind: "comment", ObservedAt: notification.IndexedAt,
		Comment: Comment{
			ID: string(id), ParentID: string(parentID), ConversationID: root.URI,
			AuthorID: notification.Author.DID, AuthorName: notification.Author.DisplayName,
			AuthorHandle: prefixHandle(notification.Author.Handle), AuthorAvatarURL: notification.Author.Avatar,
			Text: notification.Record.Text, CreatedAt: notification.Record.CreatedAt,
			CanReply: true, CanLike: true, CanUnlike: true,
		},
		Subject: inboxactivity.EngagementSubject{
			Kind: "comment", RemoteID: root.URI,
			URL:  weblink.Clean(DeterministicContentURL("bluesky", "", "", "", root.URI)),
			Root: &root, Parent: &replyRef,
		},
	}, true
}

func blueskyMentionItem(notification blueskyNotification) AccountActivityItem {
	parent := inboxactivity.PostReference{URI: notification.URI, CID: notification.CID}
	root := parent
	if notification.Record.Reply != nil {
		root = notification.Record.Reply.Root
	}
	// Match the existing comment collector's native reply reference, so a
	// mention in an owned post remains one Inbox item with the same read state.
	id, _ := json.Marshal(map[string]any{"uri": parent.URI, "cid": parent.CID, "_root": map[string]string{"uri": root.URI, "cid": root.CID}})
	return AccountActivityItem{
		Kind: "mention", ObservedAt: notification.IndexedAt,
		Comment: Comment{ID: string(id), ConversationID: root.URI,
			AuthorID: notification.Author.DID, AuthorName: notification.Author.DisplayName,
			AuthorHandle: prefixHandle(notification.Author.Handle), AuthorAvatarURL: notification.Author.Avatar,
			Text: notification.Record.Text, CreatedAt: notification.Record.CreatedAt, CanReply: true},
		Subject: inboxactivity.EngagementSubject{Kind: "post", RemoteID: parent.URI,
			URL: weblink.Clean(DeterministicContentURL("bluesky", notification.Author.DID, notification.Author.Handle, "", string(id), "")), Root: &root, Parent: &parent},
	}
}

func (m *MastodonAdapter) AccountActivitySupport() []AccountActivitySupport {
	return []AccountActivitySupport{{Feed: "mentions", RequiredScopes: []string{"read:notifications"}, hierarchicalScopes: true}}
}

func (m *MastodonAdapter) SupportsExternalReplyFeed() bool {
	return true
}

func (m *MastodonAdapter) ListAccountActivity(ctx context.Context, token, accountID string, input AccountActivityRequest) (AccountActivityPage, error) {
	if err := validateActivityRequest(input, "mentions", AccountActivityFeedExternalComments); err != nil {
		return AccountActivityPage{}, err
	}
	query := url.Values{"types[]": {"mention"}, "limit": {"40"}}
	if input.Cursor != "" {
		query.Set("max_id", input.Cursor)
	}
	endpoint := strings.TrimRight(m.compat.instanceURL, "/") + "/api/v1/notifications?" + query.Encode()
	data, headers, err := activityPageRequest(ctx, endpoint, token)
	if err != nil {
		return AccountActivityPage{}, err
	}
	var notifications []struct {
		Type      string                 `json:"type"`
		CreatedAt time.Time              `json:"created_at"`
		Status    *mastodonMessageStatus `json:"status"`
	}
	if err := json.Unmarshal(data, &notifications); err != nil {
		return AccountActivityPage{}, fmt.Errorf("decode Mastodon %s: %w", input.Feed, err)
	}
	if notifications == nil || len(notifications) > 40 {
		return AccountActivityPage{}, fmt.Errorf("invalid Mastodon %s page", input.Feed)
	}
	next, err := activityLinkCursor(endpoint, headers.Get("Link"))
	if err != nil {
		return AccountActivityPage{}, err
	}
	accountID = strings.TrimSpace(accountID)
	page := AccountActivityPage{NextCursor: next}
	var (
		rootCache   map[string]mastodonExternalReplyRoot
		rootLookups int
	)
	if input.Feed == AccountActivityFeedExternalComments {
		rootCache = make(map[string]mastodonExternalReplyRoot)
	}
	for _, notification := range notifications {
		status := notification.Status
		if input.Feed == AccountActivityFeedExternalComments {
			item, ok, err := m.mastodonExternalCommentItem(ctx, token, accountID, notification.Type, notification.CreatedAt, status, rootCache, &rootLookups)
			if err != nil {
				return AccountActivityPage{}, err
			}
			if ok {
				page.Items = append(page.Items, item)
			}
			continue
		}
		if item, ok := mastodonMentionItem(notification.Type, notification.CreatedAt, status, accountID); ok {
			page.Items = append(page.Items, item)
		}
	}
	return page, nil
}

func (m *MastodonAdapter) mastodonExternalCommentItem(
	ctx context.Context,
	token, accountID, notificationType string,
	createdAt time.Time,
	status *mastodonMessageStatus,
	rootCache map[string]mastodonExternalReplyRoot,
	rootLookups *int,
) (AccountActivityItem, bool, error) {
	if !isIncomingMastodonReply(notificationType, status, accountID) {
		return AccountActivityItem{}, false, nil
	}
	parentID := strings.TrimSpace(status.InReplyToID)
	root, ok, err := m.resolveExternalReplyRoot(ctx, token, accountID, parentID, rootCache, rootLookups)
	if err != nil || !ok {
		return AccountActivityItem{}, false, err
	}
	comment := mastodonStatusComment(*status, accountID)
	comment.ParentID = parentID
	comment.CanReply = status.Visibility == "public"
	comment.ConversationID = root.ID
	return AccountActivityItem{
		Kind: "comment", ObservedAt: createdAt, Comment: comment,
		Subject: inboxactivity.EngagementSubject{Kind: "comment", RemoteID: root.ID, URL: weblink.Clean(safeExternalURL(root.URL)), Visibility: status.Visibility},
	}, true, nil
}

func mastodonMentionItem(notificationType string, createdAt time.Time, status *mastodonMessageStatus, accountID string) (AccountActivityItem, bool) {
	if !isIncomingMastodonMention(notificationType, status, accountID) {
		return AccountActivityItem{}, false
	}
	comment := mastodonStatusComment(*status, accountID)
	comment.CanReply = mastodonMentionReplyVisibility(status.Visibility)
	comment.ConversationID = status.InReplyToID
	if comment.ConversationID == "" {
		comment.ConversationID = status.ID
	}
	return AccountActivityItem{
		Kind: "mention", ObservedAt: createdAt, Comment: comment,
		Subject: inboxactivity.EngagementSubject{Kind: "post", RemoteID: status.ID, URL: weblink.Clean(status.URL), Visibility: status.Visibility},
	}, true
}

func (m *MastodonAdapter) ReplyToAccountActivity(ctx context.Context, token, accountID, remoteID string, subject inboxactivity.EngagementSubject, message string) (string, error) {
	if subject.Kind != "post" || subject.RemoteID != remoteID || !mastodonMentionReplyVisibility(subject.Visibility) {
		return "", fmt.Errorf("unsupported Mastodon mention reply context")
	}
	result, err := m.Publish(ctx, token, accountID, &PublishRequest{Content: message, ReplyToID: remoteID, Settings: map[string]any{"visibility": subject.Visibility}})
	return result.ExternalID, err
}

func validateActivityRequest(input AccountActivityRequest, feeds ...string) error {
	for _, feed := range feeds {
		if input.Feed == feed {
			return validateActivityCursor(input.Cursor)
		}
	}
	return fmt.Errorf("unsupported account activity feed")
}

func validateActivityCursor(cursor string) error {
	if len(cursor) > 4096 || strings.ContainsAny(cursor, "\x00\r\n") {
		return fmt.Errorf("invalid account activity cursor")
	}
	return nil
}

func activityPageRequest(ctx context.Context, endpoint, token string) ([]byte, http.Header, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, nil, err
	}
	request.Header.Set(headerAuthorization, bearerPrefix+token)
	response, err := httpClient.Do(request)
	if err != nil {
		return nil, nil, sanitizeTransportError(err)
	}
	defer response.Body.Close()
	body, err := readProviderBody(response)
	if err != nil {
		return nil, nil, err
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, nil, NewHTTPError(response.StatusCode, response.Header, body)
	}
	return body, response.Header, nil
}

func activityLinkCursor(endpoint, links string) (string, error) {
	base, err := url.Parse(endpoint)
	if err != nil {
		return "", err
	}
	for _, link := range strings.Split(links, ",") {
		target, parameters, ok := strings.Cut(link, ";")
		if !ok || !strings.Contains(parameters, `rel="next"`) {
			continue
		}
		remote, err := url.Parse(strings.Trim(strings.TrimSpace(target), "<>"))
		if err != nil || remote.Scheme != base.Scheme || !strings.EqualFold(remote.Host, base.Host) || remote.Path != base.Path || remote.User != nil {
			return "", fmt.Errorf("invalid account activity continuation")
		}
		cursor := remote.Query().Get("max_id")
		if cursor == "" {
			return "", fmt.Errorf("missing account activity continuation")
		}
		return cursor, validateActivityCursor(cursor)
	}
	return "", nil
}

func isIncomingMastodonMention(kind string, status *mastodonMessageStatus, accountID string) bool {
	return kind == "mention" && status != nil && status.ID != "" && status.Visibility != "direct" && status.Account.ID != accountID
}

func isIncomingMastodonReply(kind string, status *mastodonMessageStatus, accountID string) bool {
	accountID = strings.TrimSpace(accountID)
	if accountID == "" || !isIncomingMastodonMention(kind, status, accountID) {
		return false
	}
	if strings.TrimSpace(status.InReplyToID) == "" {
		return false
	}
	inReplyToAccount := strings.TrimSpace(status.InReplyToAccountID)
	return inReplyToAccount == accountID
}

type mastodonExternalReplyRoot struct {
	root mastodonMessageStatus
	ok   bool
}

func (m *MastodonAdapter) resolveExternalReplyRoot(
	ctx context.Context,
	token, accountID, parentID string,
	cache map[string]mastodonExternalReplyRoot,
	lookups *int,
) (mastodonMessageStatus, bool, error) {
	if cached, found := cache[parentID]; found {
		return cached.root, cached.ok, nil
	}
	if parentID == "" || parentID == "." || parentID == ".." || *lookups >= maxMastodonExternalReplyRootLookups {
		return mastodonMessageStatus{}, false, nil
	}
	*lookups++
	baseURL := strings.TrimRight(m.compat.instanceURL, "/")
	escapedParentID := url.PathEscape(parentID)
	contextEndpoint := baseURL + "/api/v1/statuses/" + escapedParentID + "/context"
	contextBody, _, err := activityPageRequest(ctx, contextEndpoint, token)
	if err != nil {
		if isMastodonMissingStatusError(err) {
			cache[parentID] = mastodonExternalReplyRoot{}
			return mastodonMessageStatus{}, false, nil
		}
		return mastodonMessageStatus{}, false, err
	}
	var statusContext struct {
		Ancestors []mastodonMessageStatus `json:"ancestors"`
	}
	if err := json.Unmarshal(contextBody, &statusContext); err != nil {
		return mastodonMessageStatus{}, false, fmt.Errorf("decode Mastodon reply context: %w", err)
	}
	var root mastodonMessageStatus
	if len(statusContext.Ancestors) > 0 {
		root = statusContext.Ancestors[0]
	} else {
		var ok bool
		root, ok, err = fetchMastodonReplyParent(ctx, baseURL, escapedParentID, parentID, token)
		if err != nil {
			return mastodonMessageStatus{}, false, err
		}
		if !ok {
			cache[parentID] = mastodonExternalReplyRoot{}
			return mastodonMessageStatus{}, false, nil
		}
	}
	rootID := strings.TrimSpace(root.ID)
	if rootID == "" || strings.TrimSpace(root.Account.ID) != accountID {
		cache[parentID] = mastodonExternalReplyRoot{}
		return mastodonMessageStatus{}, false, nil
	}
	root.ID = rootID
	cache[parentID] = mastodonExternalReplyRoot{root: root, ok: true}
	return root, true, nil
}

func fetchMastodonReplyParent(ctx context.Context, baseURL, escapedParentID, parentID, token string) (mastodonMessageStatus, bool, error) {
	parentEndpoint := baseURL + "/api/v1/statuses/" + escapedParentID
	parentBody, _, err := activityPageRequest(ctx, parentEndpoint, token)
	if err != nil {
		if isMastodonMissingStatusError(err) {
			return mastodonMessageStatus{}, false, nil
		}
		return mastodonMessageStatus{}, false, err
	}
	var root mastodonMessageStatus
	if err := json.Unmarshal(parentBody, &root); err != nil {
		return mastodonMessageStatus{}, false, fmt.Errorf("decode Mastodon reply parent: %w", err)
	}
	if strings.TrimSpace(root.ID) != parentID {
		return mastodonMessageStatus{}, false, nil
	}
	return root, true, nil
}

func isMastodonMissingStatusError(err error) bool {
	var httpErr *HTTPError
	return errors.As(err, &httpErr) && (httpErr.StatusCode == http.StatusNotFound || httpErr.StatusCode == http.StatusGone)
}

func safeExternalURL(value string) string {
	trimmed := strings.TrimSpace(value)
	if !IsSafeContentURL(trimmed) {
		return ""
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return ""
	}
	parsed.Fragment = ""
	return parsed.String()
}
func mastodonMentionReplyVisibility(visibility string) bool {
	return visibility == "public" || visibility == "unlisted" || visibility == "private"
}

func (b *BlueskyAdapter) ReplyToAccountActivity(ctx context.Context, token, accountID, remoteID string, subject inboxactivity.EngagementSubject, message string) (string, error) {
	if subject.Kind != "post" || subject.Root == nil || subject.Parent == nil || subject.Parent.URI != subject.RemoteID || subject.Root.URI == "" || subject.Root.CID == "" || subject.Parent.CID == "" || inboxactivity.NativeIdentity("bluesky", remoteID) != subject.RemoteID {
		return "", fmt.Errorf("bluesky mention reply context is missing")
	}
	reference, err := json.Marshal(map[string]any{"uri": subject.Parent.URI, "cid": subject.Parent.CID, "_root": map[string]string{"uri": subject.Root.URI, "cid": subject.Root.CID}})
	if err != nil {
		return "", err
	}
	return b.ReplyToComment(ctx, token, accountID, string(reference), message)
}
