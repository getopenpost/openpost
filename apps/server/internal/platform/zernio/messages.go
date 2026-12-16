package zernio

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/openpost/backend/internal/platform"
)

type conversation struct {
	ID, AccountID, Platform, ParticipantID, ParticipantName, LastMessage string
	UpdatedTime                                                          timestamp
	UnreadCount                                                          *int
	ContentNotRetained                                                   bool
}

// timestamp accepts RFC 3339 and the Graph API form Zernio relays for some
// Instagram conversations, whose offset has no colon (+0000).
type timestamp struct{ time.Time }

func (t *timestamp) UnmarshalJSON(data []byte) error {
	var raw string
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	if raw == "" {
		t.Time = time.Time{}
		return nil
	}
	parsed, err := time.Parse(time.RFC3339Nano, raw)
	if err != nil {
		parsed, err = time.Parse("2006-01-02T15:04:05.999999999-0700", raw)
	}
	t.Time = parsed
	return err
}

type message struct {
	ID, ConversationID, AccountID, Platform, Direction, Message, SenderID string
	CreatedAt                                                             time.Time
	IsDeleted, ContentNotRetained                                         bool
	Attachments                                                           []struct{ Type, Name, MimeType string }
}

type conversationPage struct {
	Data       []conversation
	Pagination *pagination
	Sync       struct{ NextUpdatedSince string }
	Meta       struct {
		AccountsFailed int
		FailedAccounts []json.RawMessage
	}
}

func (p conversationPage) valid(cursor string) bool {
	// Even a successful HTTP response may report that our account failed.
	return p.Data != nil && len(p.Data) <= 10 && p.Pagination != nil &&
		p.Pagination.valid(cursor) && p.Meta.AccountsFailed == 0 && len(p.Meta.FailedAccounts) == 0
}

func (f *Features) conversationPage(ctx context.Context, cursor, since string, limit int) (conversationPage, error) {
	// Each conversation costs a separate history request.
	q := url.Values{"accountId": {f.account}, "include": {"unreadCount"}, "limit": {strconv.Itoa(min(10, max(1, limit)))}}
	if cursor != "" {
		q.Set("cursor", cursor)
	}
	if since != "" {
		q.Set("updatedSince", since)
	}
	var page conversationPage
	if err := f.get(ctx, "/conversations?"+q.Encode(), &page); err != nil {
		return conversationPage{}, err
	}
	if !page.valid(cursor) {
		return conversationPage{}, errResponse
	}
	return page, nil
}

func (f *Features) FetchMessages(ctx context.Context, _ string, input platform.FetchMessagesRequest) (platform.FetchMessagesResult, error) {
	if !f.MessagingSupport().Enabled || input.AccountID != f.user {
		return platform.FetchMessagesResult{}, ErrForbidden
	}
	page, err := f.conversationPage(ctx, input.Cursor, "", input.Limit)
	if err != nil {
		return platform.FetchMessagesResult{}, err
	}
	return f.projectConversations(ctx, page, time.Time{})
}

// FetchMessageEvents uses the same durable inbox checkpoint as other event
// sources. A burst can span several pages. Only the final page advances time.
func (f *Features) FetchMessageEvents(ctx context.Context, _ string, input platform.FetchMessageEventsRequest) (platform.FetchMessageEventsResult, error) {
	var result platform.FetchMessageEventsResult
	if !f.MessagingSupport().Enabled || input.AccountID != f.user {
		return result, ErrForbidden
	}
	if input.Cursor == "" {
		// Record a lower bound before discovery, overlapping by one minute
		// like Zernio's own watermark. Repeated IDs are safe to upsert.
		result.Bootstrap = true
		result.NextCursor = time.Now().UTC().Add(-time.Minute).Format(time.RFC3339Nano)
		return result, nil
	}
	// A timestamp cannot contain a pipe. Keep the opaque continuation
	// verbatim, including any delimiters in the continuation itself.
	since, cursor, _ := strings.Cut(input.Cursor, "|")
	lowerBound, err := time.Parse(time.RFC3339Nano, since)
	if err != nil {
		return result, errResponse
	}
	page, err := f.conversationPage(ctx, cursor, since, input.Limit)
	if err != nil {
		return result, err
	}
	next := page.Sync.NextUpdatedSince
	if page.Pagination.HasMore {
		next = since + "|" + page.Pagination.NextCursor
	} else if _, err = time.Parse(time.RFC3339Nano, next); err != nil {
		return result, errResponse
	}
	snapshot, err := f.projectConversations(ctx, page, lowerBound)
	if err != nil {
		return result, err
	}
	return platform.FetchMessageEventsResult{Conversations: snapshot.Conversations, DeletedMessages: snapshot.DeletedMessages, HasMore: page.Pagination.HasMore, NextCursor: next}, nil
}

func (f *Features) projectConversations(ctx context.Context, page conversationPage, since time.Time) (platform.FetchMessagesResult, error) {
	var result platform.FetchMessagesResult
	for _, remote := range page.Data {
		if !f.matches(remote.AccountID, remote.Platform) {
			return platform.FetchMessagesResult{}, errResponse
		}
		// A message request has no conversation ID and needs separate acceptance.
		if remote.ID == "" || remote.ContentNotRetained {
			continue
		}
		history, err := f.recentHistory(ctx, remote.ID, since)
		if err != nil {
			return platform.FetchMessagesResult{}, err
		}
		result.DeletedMessages = append(result.DeletedMessages, history.DeletedMessages...)
		result.Conversations = append(result.Conversations, remote.project(history, f.MessagingSupport().ReplyWindow))
	}
	result.NextCursor = page.Pagination.NextCursor
	return result, nil
}

type messageHistory struct {
	platform.FetchMessageHistoryResult
	oldest, latestInbound time.Time
}

func (h messageHistory) reachesBefore(boundary time.Time) bool {
	return !h.oldest.IsZero() && h.oldest.Before(boundary)
}

func (h messageHistory) replyWindowResolved(window time.Duration, cutoff time.Time) bool {
	return window == 0 || !h.latestInbound.IsZero() || h.reachesBefore(cutoff)
}

// History is newest first. Collect messages sent since the event checkpoint
// and look back far enough to find the inbound message that opens replies.
// Older messages are loaded separately by the inbox history job.
func (f *Features) recentHistory(ctx context.Context, conversationID string, since time.Time) (messageHistory, error) {
	request := platform.FetchMessageHistoryRequest{AccountID: f.user, ConversationID: conversationID, Limit: 100}
	var result messageHistory
	window := f.MessagingSupport().ReplyWindow
	deletionsOnly := false
	cutoff := time.Now().Add(-window)
	seen := make(map[string]bool)
	for len(seen) < 100 {
		seen[request.Cursor] = true
		page, err := f.messageHistoryPage(ctx, request)
		if err != nil {
			return messageHistory{}, err
		}
		if page.NextCursor != "" && seen[page.NextCursor] {
			return messageHistory{}, errResponse
		}
		result.DeletedMessages = append(result.DeletedMessages, page.DeletedMessages...)
		if deletionsOnly {
			return result, nil
		}
		result.Messages = append(result.Messages, page.Messages...)
		if result.oldest.IsZero() || page.reachesBefore(result.oldest) {
			result.oldest = page.oldest
		}
		if page.latestInbound.After(result.latestInbound) {
			result.latestInbound = page.latestInbound
		}
		if page.NextCursor == "" {
			return result, nil
		}
		reachedCheckpoint := since.IsZero() || result.reachesBefore(since)
		if reachedCheckpoint && result.replyWindowResolved(window, cutoff) {
			if since.IsZero() {
				return result, nil
			}
			// Zernio sorts by send time, even for newly deleted messages.
			// Check one more page on incremental sync without replaying
			// older retained messages as incoming events.
			deletionsOnly = true
		}
		request.Cursor = page.NextCursor
	}
	// Never advance the event checkpoint after a cycle or an incomplete burst.
	return messageHistory{}, errResponse
}

func (c conversation) project(history messageHistory, window time.Duration) platform.ProviderConversation {
	messages := history.Messages
	// The cached snippet can still refer to a removed message. Use only a
	// retained body from this newest-first history page when it has deletions.
	if len(history.DeletedMessages) > 0 {
		c.LastMessage = ""
		if len(messages) > 0 {
			c.LastMessage = messages[0].Body
		}
	}
	out := platform.ProviderConversation{ID: c.ID, CounterpartRemoteID: c.ParticipantID, CounterpartName: c.ParticipantName,
		LastMessageAt: c.UpdatedTime.Time, LastMessagePreview: c.LastMessage, Messages: messages}
	if c.UnreadCount != nil {
		out.UnreadCountKnown = true
		out.UnreadCount = *c.UnreadCount
	}
	if len(messages) > 0 {
		out.LastRemoteMessageID = messages[0].ID
	}
	if window > 0 && !history.latestInbound.IsZero() {
		out.ReplyWindowExpiresAt = history.latestInbound.Add(window)
	}
	return out
}

func (f *Features) FetchMessageHistory(ctx context.Context, _ string, input platform.FetchMessageHistoryRequest) (platform.FetchMessageHistoryResult, error) {
	page, err := f.messageHistoryPage(ctx, input)
	return page.FetchMessageHistoryResult, err
}

type messagePage struct {
	Data       []message
	Pagination *pagination
}

func (f *Features) messageHistoryPage(ctx context.Context, input platform.FetchMessageHistoryRequest) (messageHistory, error) {
	var result messageHistory
	if !f.MessagingSupport().Enabled || input.AccountID != f.user || !identifier.MatchString(input.ConversationID) {
		return result, ErrForbidden
	}
	limit := min(100, max(1, input.Limit))
	q := url.Values{"sort": {"sent-desc"}, "limit": {strconv.Itoa(limit)}}
	if input.Cursor != "" {
		q.Set("cursor", input.Cursor)
	}
	var page messagePage
	if err := f.get(ctx, "/conversations/"+input.ConversationID+"/messages?"+q.Encode(), &page); err != nil {
		return result, err
	}
	if page.Data == nil || len(page.Data) > limit || page.Pagination == nil || !page.Pagination.valid(input.Cursor) {
		return result, errResponse
	}
	return page.project(f, input.ConversationID)
}

func (page messagePage) project(f *Features, conversationID string) (messageHistory, error) {
	var result messageHistory
	for _, m := range page.Data {
		if !m.belongsTo(f, conversationID) {
			return messageHistory{}, errResponse
		}
		// Deleted messages still establish how far back sent-desc has read.
		// Only retained inbound messages can open a reply window.
		if !m.CreatedAt.IsZero() && (result.oldest.IsZero() || m.CreatedAt.Before(result.oldest)) {
			result.oldest = m.CreatedAt
		}
		if m.IsDeleted || m.ContentNotRetained {
			result.DeletedMessages = append(result.DeletedMessages, platform.DeletedProviderMessage{ConversationID: m.ConversationID, MessageID: m.ID})
			continue
		}
		item, err := m.project()
		if err != nil {
			return messageHistory{}, err
		}
		if item.Direction == "inbound" && item.RemoteCreatedAt.After(result.latestInbound) {
			result.latestInbound = item.RemoteCreatedAt
		}
		result.Messages = append(result.Messages, item)
	}
	result.NextCursor = page.Pagination.NextCursor
	return result, nil
}

func (m message) project() (platform.ProviderMessage, error) {
	out := platform.ProviderMessage{ID: m.ID, Body: m.Message, AuthorRemoteID: m.SenderID, RemoteCreatedAt: m.CreatedAt}
	switch m.Direction {
	case "incoming":
		out.Direction = "inbound"
	case "outgoing":
		out.Direction = "outbound"
	default:
		return platform.ProviderMessage{}, errResponse
	}
	// Attachment URLs may be signed or require the server's bearer. Retain
	// metadata for the inbox without forwarding protected URLs to the browser.
	for _, a := range m.Attachments {
		out.Attachments = append(out.Attachments, platform.MessageAttachment{Type: a.Type, Name: a.Name, MimeType: a.MimeType})
	}
	return out, nil
}

func (f *Features) SendMessage(ctx context.Context, _ string, input platform.SendMessageRequest) (platform.SendMessageResult, error) {
	var result platform.SendMessageResult
	if input.AccountID != f.user || !f.MessagingSupport().CanSend || !identifier.MatchString(input.RemoteConversationID) || input.Body == "" {
		return result, ErrForbidden
	}
	// POST /messages does not accept an account ID alongside a conversation ID.
	// Verify ownership even for a queued conversation from the local database.
	var thread conversation
	if err := f.get(ctx, "/conversations/"+input.RemoteConversationID, &thread); err != nil {
		return result, err
	}
	if !thread.matches(f, input) {
		return result, ErrForbidden
	}
	var out struct {
		ConversationID, MessageID string
		MessageIDs                []string
		PartialFailure            *struct{}
	}
	body := map[string]string{"conversationId": thread.ID, "message": input.Body}
	if err := f.call(ctx, http.MethodPost, "/messages", body, &out); err != nil {
		return result, err
	}
	if out.MessageID == "" && len(out.MessageIDs) == 1 {
		out.MessageID = out.MessageIDs[0]
	}
	if out.ConversationID != thread.ID || out.MessageID == "" || out.PartialFailure != nil {
		return result, errResponse
	}
	return platform.SendMessageResult{RemoteMessageID: out.MessageID, CreatedAt: time.Now().UTC()}, nil
}

func (m message) belongsTo(f *Features, conversationID string) bool {
	return f.matches(m.AccountID, m.Platform) && m.ConversationID == conversationID && m.ID != ""
}

func (c conversation) matches(f *Features, input platform.SendMessageRequest) bool {
	return f.matches(c.AccountID, c.Platform) && c.ID == input.RemoteConversationID && (input.CounterpartRemoteID == "" || c.ParticipantID == input.CounterpartRemoteID)
}
