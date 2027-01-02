package notifications

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"slices"
	"strings"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/deliveryfailure"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/textutil"
	"github.com/uptrace/bun"
)

const (
	subjectPostRunes    = 120
	subjectExcerptRunes = 200
	subjectReasonRunes  = 240
	subjectNameRunes    = 80
)

func postHref(publicationID, workspaceID string) string {
	href := "/publications/" + url.PathEscape(publicationID)
	if workspaceID != "" {
		href += "?workspace_id=" + url.QueryEscape(workspaceID)
	}
	return href
}

func accountHref(accountID, workspaceID string) string {
	href := "/accounts?account_id=" + url.QueryEscape(accountID)
	if workspaceID != "" {
		href += "&workspace_id=" + url.QueryEscape(workspaceID)
	}
	return href
}

// currentHref sends links stored before posts had their own page to that page.
func currentHref(href string) string {
	parsed, err := url.Parse(href)
	if err != nil {
		return href
	}
	if parsed.Path == "/settings" && parsed.Query().Get("tab") == "accounts" {
		return "/accounts"
	}
	if parsed.Path != "/publications" {
		return href
	}
	if id := parsed.Query().Get("publication"); id != "" {
		return postHref(id, parsed.Query().Get("workspace_id"))
	}
	return href
}

// restoreLinks reads a stored notification's actions and brings its links up to date.
func restoreLinks(notification *models.UserNotification) {
	notification.Href = currentHref(notification.Href)
	notification.Actions = notificationActions(notification.PayloadJSON)
	for index := range notification.Actions {
		notification.Actions[index].Href = currentHref(notification.Actions[index].Href)
	}
}

// destinationList names up to three destinations. Emails carry these labels, so
// they hold the person's own account names and never what anyone wrote.
func destinationList(raw any) string {
	labels, _ := raw.([]string)
	switch count := len(labels); {
	case count == 0:
		return "a connected account"
	case count == 1:
		return labels[0]
	case count <= 3:
		return strings.Join(labels[:count-1], ", ") + " and " + labels[count-1]
	default:
		return fmt.Sprintf("%s, %s and %d more", labels[0], labels[1], count-2)
	}
}

func onNetwork(payload map[string]any) string {
	provider, _ := payload["provider"].(string)
	name := capabilities.ProviderDisplayName(provider)
	if name == "" {
		return ""
	}
	return " on " + name
}

type subjectFacts struct {
	PublicationID  string `json:"publication_id"`
	EngagementID   string `json:"engagement_id"`
	ConversationID string `json:"conversation_id"`
	MessageID      string `json:"message_id"`
	AccountID      string `json:"account_id"`
	Provider       string `json:"provider"`
}

type subjectEngagement struct {
	ID, Kind, Platform, AuthorName, AuthorHandle, AuthorAvatarURL string
	Body, PublicationID, AccountUsername                          string
}

type subjectMessage struct{ ID, ConversationID, Body string }

type subjectConversation struct {
	ID, Platform, CounterpartName, CounterpartHandle, CounterpartAvatarURL, AccountUsername string
}

type subjectPost struct{ ID, Status, Text, MediaID string }

type subjectDestination struct {
	PublicationID, Platform, Status, ErrorMessage, ErrorAction, AccountID, AccountUsername string
}

type subjectAccount struct{ ID, Platform, AccountUsername string }

// attachSubjects reads what a page of notifications is about with one query per
// kind of item, whatever the page size. Every read is bounded by the workspace
// the caller was admitted to. A review-only approver cannot open the inbox or
// other posts, so only their own allowed topics are described.
func (s *Service) attachSubjects(ctx context.Context, userID, workspaceID string, items []models.UserNotification) error {
	if workspaceID == "" || len(items) == 0 {
		return nil
	}
	confined, err := workspaceaccess.ConfinedToReview(ctx, s.db, workspaceID, userID)
	if err != nil {
		return err
	}
	facts := make([]subjectFacts, len(items))
	for index, item := range items {
		if item.WorkspaceID != workspaceID || (confined && !reviewOnlyApproverTopics[item.Type]) {
			continue
		}
		// An unreadable payload only means there is nothing to name.
		_ = json.Unmarshal([]byte(item.PayloadJSON), &facts[index])
	}
	sources, err := s.readSubjectSources(ctx, workspaceID, facts)
	if err != nil {
		return fmt.Errorf("load notification subjects: %w", err)
	}
	for index, fact := range facts {
		if fact != (subjectFacts{}) {
			sources.describe(&items[index], fact)
		}
	}
	var nameless []string
	for id, item := range sources.engagement {
		if item.AuthorName == "" {
			nameless = append(nameless, id)
		}
	}
	if len(nameless) > 0 && s.AskForNames != nil {
		s.AskForNames(ctx, workspaceID, nameless)
	}
	return nil
}

type subjectSources struct {
	workspaceID   string
	engagement    map[string]subjectEngagement
	conversations map[string]subjectConversation
	messages      map[string]subjectMessage
	accounts      map[string]subjectAccount
	posts         map[string]subjectPost
	destinations  map[string][]subjectDestination
}

// readSubjectSources also fills in the post behind each reply that only stored
// its own ID.
func (s *Service) readSubjectSources(ctx context.Context, workspaceID string, facts []subjectFacts) (subjectSources, error) {
	read := subjectReader{ctx: ctx, db: s.db, workspaceID: workspaceID}
	sources := subjectSources{
		workspaceID:   workspaceID,
		engagement:    read.engagement(collect(facts, func(f subjectFacts) string { return f.EngagementID })),
		conversations: read.conversations(collect(facts, func(f subjectFacts) string { return f.ConversationID })),
		messages:      read.messages(collect(facts, func(f subjectFacts) string { return f.MessageID })),
		accounts:      read.accounts(collect(facts, func(f subjectFacts) string { return f.AccountID })),
	}
	for index := range facts {
		if facts[index].PublicationID == "" {
			facts[index].PublicationID = sources.engagement[facts[index].EngagementID].PublicationID
		}
	}
	posts := collect(facts, func(f subjectFacts) string { return f.PublicationID })
	sources.posts, sources.destinations = read.posts(posts), read.destinations(posts)
	return sources, read.err
}

func (sources subjectSources) describe(notification *models.UserNotification, fact subjectFacts) {
	subject := &models.NotificationSubject{Platform: fact.Provider}
	notification.Subject = subject
	if item, ok := sources.engagement[fact.EngagementID]; ok {
		subject.Platform, subject.Account, subject.Kind = item.Platform, item.AccountUsername, item.Kind
		subject.Person = shorten(textutil.FirstNonEmpty(item.AuthorName, item.AuthorHandle), subjectNameRunes)
		subject.PersonAvatar, subject.Excerpt = item.AuthorAvatarURL, shorten(item.Body, subjectExcerptRunes)
	}
	if item, ok := sources.conversations[fact.ConversationID]; ok {
		subject.Platform, subject.Account, subject.Kind = item.Platform, item.AccountUsername, "message"
		subject.Person = shorten(textutil.FirstNonEmpty(item.CounterpartName, item.CounterpartHandle), subjectNameRunes)
		subject.PersonAvatar = item.CounterpartAvatarURL
		if message := sources.messages[fact.MessageID]; message.ConversationID == item.ID {
			subject.Excerpt = shorten(message.Body, subjectExcerptRunes)
		}
	}
	if account, ok := sources.accounts[fact.AccountID]; ok {
		subject.Platform, subject.Account = account.Platform, account.AccountUsername
		notification.Href = accountHref(account.ID, sources.workspaceID)
		notification.Actions = reconnectAction(notification.Href)
	}
	if post, ok := sources.posts[fact.PublicationID]; ok {
		subject.PostID, subject.PostStatus, subject.PostMedia = post.ID, post.Status, post.MediaID
		subject.PostText = shorten(post.Text, subjectPostRunes)
		sources.describeResult(notification, sources.destinations[post.ID])
	}
}

func (sources subjectSources) describeResult(notification *models.UserNotification, destinations []subjectDestination) {
	if notification.Type != TypePublishFailed && notification.Type != TypePostPublished {
		return
	}
	for _, row := range destinations {
		notification.Subject.Destinations = append(notification.Subject.Destinations, row.destination())
	}
	// Reconnecting is the one fix that is not on the post itself.
	at := slices.IndexFunc(destinations, subjectDestination.needsReconnect)
	if notification.Type == TypePublishFailed && at >= 0 {
		reconnect := reconnectAction(accountHref(destinations[at].AccountID, sources.workspaceID))
		notification.Actions = append(reconnect, notification.Actions...)
	}
}

func reconnectAction(href string) []models.NotificationAction {
	return []models.NotificationAction{{Label: "Reconnect account", Href: href, Kind: "primary"}}
}

func (row subjectDestination) needsReconnect() bool {
	return row.Status == models.RenditionStatusFailed && row.ErrorAction == deliveryfailure.ActionReconnect
}

func (row subjectDestination) destination() models.NotificationDestination {
	destination := models.NotificationDestination{Platform: row.Platform, Account: row.AccountUsername, Status: row.Status}
	if row.Status == models.RenditionStatusFailed {
		destination.Reason, destination.Action = shorten(row.ErrorMessage, subjectReasonRunes), row.ErrorAction
	}
	return destination
}

func collect(facts []subjectFacts, id func(subjectFacts) string) []string {
	seen, ids := map[string]bool{}, []string{}
	for _, fact := range facts {
		if value := id(fact); value != "" && !seen[value] {
			seen[value], ids = true, append(ids, value)
		}
	}
	return ids
}

// shorten keeps the first words on one line, cut at a word where there is one.
func shorten(value string, limit int) string {
	value = strings.Join(strings.Fields(value), " ")
	characters := []rune(value)
	if len(characters) <= limit {
		return value
	}
	cut := string(characters[:limit-1])
	if space := strings.LastIndex(cut, " "); space > len(cut)/2 {
		cut = cut[:space]
	}
	return strings.TrimRight(cut, " .,;:") + "…"
}

// subjectReader keeps the first error, so a page reads as one list of lookups.
type subjectReader struct {
	ctx         context.Context
	db          bun.IDB
	workspaceID string
	err         error
}

func (r *subjectReader) scan(ids []string, rows any, query func() *bun.SelectQuery) {
	if r.err == nil && len(ids) > 0 {
		r.err = query().Scan(r.ctx, rows)
	}
}

func (r *subjectReader) engagement(ids []string) map[string]subjectEngagement {
	rows := []subjectEngagement{}
	r.scan(ids, &rows, func() *bun.SelectQuery {
		return r.db.NewSelect().TableExpr("engagement_items AS item").
			ColumnExpr("item.id, item.kind, item.platform, item.author_name, item.author_handle, item.author_avatar_url").
			ColumnExpr("CASE WHEN item.deleted_at IS NULL THEN left(item.body, 400) ELSE '' END AS body").
			ColumnExpr("COALESCE(rendition.publication_id, '') AS publication_id, COALESCE(account.account_username, '') AS account_username").
			Join("LEFT JOIN renditions AS rendition ON rendition.id = item.rendition_id").
			Join("LEFT JOIN social_accounts AS account ON account.id = item.social_account_id").
			Where("item.workspace_id = ? AND item.id IN (?)", r.workspaceID, bun.List(ids))
	})
	return byID(rows, func(row subjectEngagement) string { return row.ID })
}

func (r *subjectReader) conversations(ids []string) map[string]subjectConversation {
	rows := []subjectConversation{}
	r.scan(ids, &rows, func() *bun.SelectQuery {
		return r.db.NewSelect().TableExpr("conversations AS conversation").
			ColumnExpr("conversation.id, conversation.platform, conversation.counterpart_name, conversation.counterpart_handle, conversation.counterpart_avatar_url").
			ColumnExpr("COALESCE(account.account_username, '') AS account_username").
			Join("LEFT JOIN social_accounts AS account ON account.id = conversation.social_account_id").
			Where("conversation.workspace_id = ? AND conversation.id IN (?)", r.workspaceID, bun.List(ids))
	})
	return byID(rows, func(row subjectConversation) string { return row.ID })
}

func (r *subjectReader) messages(ids []string) map[string]subjectMessage {
	rows := []subjectMessage{}
	r.scan(ids, &rows, func() *bun.SelectQuery {
		return r.db.NewSelect().TableExpr("direct_messages").
			ColumnExpr("id, conversation_id, left(body, 400) AS body").
			Where("workspace_id = ? AND id IN (?) AND deleted_at IS NULL", r.workspaceID, bun.List(ids))
	})
	return byID(rows, func(row subjectMessage) string { return row.ID })
}

func (r *subjectReader) accounts(ids []string) map[string]subjectAccount {
	rows := []subjectAccount{}
	r.scan(ids, &rows, func() *bun.SelectQuery {
		return r.db.NewSelect().TableExpr("social_accounts").
			ColumnExpr("id, platform, COALESCE(account_username, '') AS account_username").
			Where("workspace_id = ? AND id IN (?)", r.workspaceID, bun.List(ids))
	})
	return byID(rows, func(row subjectAccount) string { return row.ID })
}

func (r *subjectReader) posts(ids []string) map[string]subjectPost {
	rows := []subjectPost{}
	r.scan(ids, &rows, func() *bun.SelectQuery {
		return r.db.NewSelect().TableExpr("publications AS post").
			ColumnExpr("post.id, post.status, left(COALESCE(NULLIF(btrim(post.source_text), ''), post.title), 300) AS text").
			ColumnExpr(`COALESCE((SELECT media.media_id FROM publication_segments AS segment
				JOIN publication_segment_media AS media ON media.segment_id = segment.id
				WHERE segment.publication_id = post.id
				ORDER BY segment.position, media.display_order LIMIT 1), '') AS media_id`).
			Where("post.workspace_id = ? AND post.id IN (?)", r.workspaceID, bun.List(ids))
	})
	return byID(rows, func(row subjectPost) string { return row.ID })
}

func (r *subjectReader) destinations(postIDs []string) map[string][]subjectDestination {
	rows := []subjectDestination{}
	r.scan(postIDs, &rows, func() *bun.SelectQuery {
		return r.db.NewSelect().TableExpr("renditions AS rendition").
			ColumnExpr("rendition.publication_id, rendition.platform, rendition.status, rendition.error_action, rendition.social_account_id AS account_id").
			ColumnExpr("COALESCE(rendition.error_message, '') AS error_message, COALESCE(account.account_username, '') AS account_username").
			Join("JOIN publications AS post ON post.id = rendition.publication_id").
			Join("LEFT JOIN social_accounts AS account ON account.id = rendition.social_account_id").
			Where("post.workspace_id = ? AND post.id IN (?)", r.workspaceID, bun.List(postIDs)).
			Where("rendition.status IN (?)", bun.List([]string{models.RenditionStatusPublished, models.RenditionStatusFailed})).
			OrderExpr("rendition.publication_id, rendition.position, rendition.id")
	})
	result := map[string][]subjectDestination{}
	for _, row := range rows {
		result[row.PublicationID] = append(result[row.PublicationID], row)
	}
	return result
}

func byID[Row any](rows []Row, id func(Row) string) map[string]Row {
	result := make(map[string]Row, len(rows))
	for _, row := range rows {
		result[id(row)] = row
	}
	return result
}
