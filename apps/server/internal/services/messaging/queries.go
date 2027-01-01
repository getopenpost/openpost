package messaging

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/externalapps"
	"github.com/openpost/backend/internal/services/inboxchanges"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/textsearch"
	"github.com/uptrace/bun"
)

type ConversationCursor struct {
	OccurredAt time.Time
	ID         string
}

type ConversationQuery struct {
	WorkspaceID string
	Platform    string
	AccountID   string
	Search      string
	UnreadOnly  bool
	// FollowUpOnly keeps conversations set aside for later; Archived still applies.
	FollowUpOnly bool
	Archived     bool
	Limit        int
	Offset       int
	Cursor       *ConversationCursor
}

type ConversationPage struct {
	Items      []models.Conversation
	Total      int
	NextCursor *ConversationCursor
}

// filter keeps the conversations the query asks for.
func (q ConversationQuery) filter(query *bun.SelectQuery, actor Actor) *bun.SelectQuery {
	query = query.Where("workspace_id = ?", q.WorkspaceID).Where("?", externalapps.SeesAccount(actor, "conversation.social_account_id"))
	if q.Platform != "" {
		query = query.Where("platform = ?", q.Platform)
	}
	if q.AccountID != "" {
		query = query.Where("social_account_id = ?", q.AccountID)
	}
	if search := strings.TrimSpace(q.Search); search != "" {
		matches, args := textsearch.Person(textsearch.ConversationText, search, "counterpart_name", "counterpart_handle")
		query = query.Where("("+matches+" OR EXISTS (SELECT 1 FROM direct_messages AS searched WHERE searched.conversation_id = conversation.id AND searched.deleted_at IS NULL AND "+textsearch.Matches("searched.body")+"))",
			append(args, search)...)
	}
	if q.UnreadOnly {
		query = query.Where("unread_count > 0")
	}
	if q.FollowUpOnly {
		query = query.Where("follow_up_at IS NOT NULL")
	}
	if q.Archived {
		return query.Where("archived_at IS NOT NULL")
	}
	return query.Where("archived_at IS NULL")
}

func (s *Service) ListConversations(ctx context.Context, actor Actor, input ConversationQuery) (ConversationPage, error) {
	if err := s.authorize(ctx, input.WorkspaceID, actor, workspaceaccess.LevelRead); err != nil {
		return ConversationPage{}, err
	}
	limit := input.Limit
	if limit <= 0 || limit > 100 {
		limit = 50
	}
	total, err := input.filter(s.db.NewSelect().Model((*models.Conversation)(nil)), actor).Count(ctx)
	if err != nil {
		return ConversationPage{}, err
	}
	items := []models.Conversation{}
	query := input.filter(s.db.NewSelect().Model(&items), actor)
	if input.Cursor != nil {
		query = query.Where(
			"(COALESCE(last_message_at, created_at) < ? OR (COALESCE(last_message_at, created_at) = ? AND id < ?))",
			input.Cursor.OccurredAt, input.Cursor.OccurredAt, input.Cursor.ID,
		)
	}
	query = query.OrderExpr("COALESCE(last_message_at, created_at) DESC").Order("id DESC").Limit(int64(limit + 1))
	if input.Cursor == nil {
		query = query.Offset(int64(input.Offset))
	}
	if err := query.Scan(ctx, &items); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return ConversationPage{}, err
	}
	page := ConversationPage{Items: items, Total: int(total)}
	if len(items) > limit {
		page.Items = items[:limit]
		last := page.Items[len(page.Items)-1]
		page.NextCursor = &ConversationCursor{OccurredAt: firstNonZero(last.LastMessageAt, last.CreatedAt), ID: last.ID}
	}
	if err := s.describeLastMessages(ctx, page.Items); err != nil {
		return ConversationPage{}, err
	}
	return page, nil
}

// describeLastMessages says who spoke last in each conversation and whether it
// was sent, so a list can show a failed reply without opening it.
func (s *Service) describeLastMessages(ctx context.Context, conversations []models.Conversation) error {
	if len(conversations) == 0 {
		return nil
	}
	ids := make([]string, len(conversations))
	for index, conversation := range conversations {
		ids[index] = conversation.ID
	}
	latest := s.db.NewSelect().TableExpr("direct_messages AS message").
		ColumnExpr("message.direction, message.send_status").
		Where("message.conversation_id = listed.id AND message.deleted_at IS NULL").
		OrderExpr("COALESCE(message.remote_created_at, message.created_at) DESC, message.created_at DESC, message.id DESC").
		Limit(1)
	var rows []struct {
		ID         string `bun:"id"`
		Direction  string `bun:"direction"`
		SendStatus string `bun:"send_status"`
	}
	if err := s.db.NewSelect().TableExpr("conversations AS listed").
		Join("CROSS JOIN LATERAL (?) AS last", latest).
		ColumnExpr("listed.id, last.direction, last.send_status").
		Where("listed.id IN (?)", bun.List(ids)).
		Scan(ctx, &rows); err != nil {
		return fmt.Errorf("read the last message of each conversation: %w", err)
	}
	byID := make(map[string]int, len(conversations))
	for index, conversation := range conversations {
		byID[conversation.ID] = index
	}
	for _, row := range rows {
		conversation := &conversations[byID[row.ID]]
		conversation.LastMessageDirection, conversation.LastMessageStatus = row.Direction, row.SendStatus
	}
	return nil
}

type MessageCursor struct {
	OccurredAt time.Time
	CreatedAt  time.Time
	ID         string
}

type MessageQuery struct {
	WorkspaceID    string
	ConversationID string
	Limit          int
	Offset         int
	Cursor         *MessageCursor
}

type MessagePage struct {
	Conversation        models.Conversation
	HistoryAvailable    bool
	ReplyWindowRequired bool
	Items               []models.DirectMessage
	NextCursor          *MessageCursor
}

func (s *Service) ListMessages(ctx context.Context, actor Actor, input MessageQuery) (MessagePage, error) {
	if err := s.authorize(ctx, input.WorkspaceID, actor, workspaceaccess.LevelRead); err != nil {
		return MessagePage{}, err
	}
	var conversation models.Conversation
	if err := s.db.NewSelect().Model(&conversation).
		Where("id = ? AND workspace_id = ?", input.ConversationID, input.WorkspaceID).
		Where("?", externalapps.SeesAccount(actor, "conversation.social_account_id")).Scan(ctx); errors.Is(err, sql.ErrNoRows) {
		return MessagePage{}, ErrNotFound
	} else if err != nil {
		return MessagePage{}, err
	}
	limit := input.Limit
	if limit <= 0 || limit > 200 {
		limit = 100
	}
	var account struct {
		models.SocialAccount
		HistoryComplete bool
	}
	err := s.db.NewRaw(`SELECT a.*, COALESCE(h.complete, false) AS history_complete
		FROM social_accounts a
		LEFT JOIN message_history_checkpoints h ON h.conversation_id=?
		WHERE a.id=? AND a.workspace_id=?`, conversation.ID, conversation.SocialAccountID, conversation.WorkspaceID).Scan(ctx, &account)
	if err != nil {
		return MessagePage{}, err
	}
	provider := s.provider(ctx, account.SocialAccount)
	_, supportsHistory := provider.(platform.MessageHistoryAdapter)
	page := MessagePage{
		Items:               make([]models.DirectMessage, 0, limit),
		Conversation:        conversation,
		HistoryAvailable:    supportsHistory && !account.HistoryComplete,
		ReplyWindowRequired: provider != nil && provider.MessagingSupport().ReplyWindow > 0,
	}
	query := s.db.NewSelect().Model(&page.Items).
		Join("JOIN conversations AS conversation ON conversation.id = direct_message.conversation_id").
		Where("direct_message.conversation_id = ? AND conversation.workspace_id = ?", conversation.ID, input.WorkspaceID)
	if input.Cursor != nil {
		query = query.Where(`(
			COALESCE(direct_message.remote_created_at, direct_message.created_at) < ? OR
			(COALESCE(direct_message.remote_created_at, direct_message.created_at) = ? AND direct_message.created_at < ?) OR
			(COALESCE(direct_message.remote_created_at, direct_message.created_at) = ? AND direct_message.created_at = ? AND direct_message.id < ?)
		)`, input.Cursor.OccurredAt, input.Cursor.OccurredAt, input.Cursor.CreatedAt,
			input.Cursor.OccurredAt, input.Cursor.CreatedAt, input.Cursor.ID)
	}
	query = query.OrderExpr("COALESCE(direct_message.remote_created_at, direct_message.created_at) DESC").
		OrderExpr("direct_message.created_at DESC").OrderExpr("direct_message.id DESC").Limit(int64(limit + 1))
	if input.Cursor == nil {
		query = query.Offset(int64(max(0, input.Offset)))
	}
	if err := query.Scan(ctx); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return MessagePage{}, err
	}
	if len(page.Items) > limit {
		page.Items = page.Items[:limit]
		oldest := page.Items[len(page.Items)-1]
		page.NextCursor = &MessageCursor{
			OccurredAt: firstNonZero(oldest.RemoteCreatedAt, oldest.CreatedAt), CreatedAt: oldest.CreatedAt, ID: oldest.ID,
		}
	}
	for left, right := 0, len(page.Items)-1; left < right; left, right = left+1, right-1 {
		page.Items[left], page.Items[right] = page.Items[right], page.Items[left]
	}
	return page, nil
}

func (s *Service) ListSyncStates(ctx context.Context, actor Actor, workspaceID string) ([]models.MessagingSyncState, error) {
	if err := s.authorize(ctx, workspaceID, actor, workspaceaccess.LevelRead); err != nil {
		return nil, err
	}
	return s.states.list(ctx, actor, workspaceID)
}

// ConversationState changes only the fields that are set.
type ConversationState struct {
	Read, Archived, FollowUp *bool
}

func (change ConversationState) apply(query *bun.UpdateQuery, now time.Time) *bun.UpdateQuery {
	if change.Read != nil {
		if *change.Read {
			query = query.Set("read_at=?", now).Set("unread_count=0")
		} else {
			query = query.Set("read_at=NULL").Set("unread_count=CASE WHEN unread_count=0 THEN 1 ELSE unread_count END")
		}
	}
	if change.Archived != nil {
		if *change.Archived {
			query = query.Set("archived_at=?", now)
		} else {
			query = query.Set("archived_at=NULL")
		}
	}
	if change.FollowUp != nil {
		if *change.FollowUp {
			query = query.Set("follow_up_at=COALESCE(follow_up_at, ?)", now)
		} else {
			query = query.Set("follow_up_at=NULL")
		}
	}
	return query
}

func (s *Service) SetConversationState(ctx context.Context, actor Actor, workspaceID, conversationID string, change ConversationState) error {
	if err := s.authorize(ctx, workspaceID, actor, workspaceaccess.LevelEdit); err != nil {
		return err
	}
	return s.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		if err := organizationguard.LockWorkspace(txCtx, tx, workspaceID); err != nil {
			return err
		}
		decision, err := workspaceaccess.NewAuthorizer(tx).Authorize(txCtx, workspaceID, actor, workspaceaccess.LevelEdit)
		if err != nil {
			return err
		}
		if !decision.Allowed {
			return ErrAccessDenied
		}
		query := tx.NewUpdate().Model((*models.Conversation)(nil)).Where("id=? AND workspace_id=?", conversationID, workspaceID).
			Where("?", externalapps.SeesAccount(actor, "conversation.social_account_id"))
		now := s.now()
		result, err := change.apply(query, now).Set("updated_at=?", now).Exec(txCtx)
		if err != nil {
			return err
		}
		rows, err := result.RowsAffected()
		if err != nil {
			return err
		}
		if rows == 0 {
			return ErrNotFound
		}
		if err := inboxchanges.Append(txCtx, tx, workspaceID, inboxchanges.Change{Kind: "conversation", ConversationID: conversationID}); err != nil {
			return err
		}
		if change.Read != nil && *change.Read {
			return notifications.MarkConversationRead(txCtx, tx, actor.UserID, workspaceID, conversationID)
		}
		return nil
	})
}

func firstNonZero(values ...time.Time) time.Time {
	for _, value := range values {
		if !value.IsZero() {
			return value
		}
	}
	return time.Time{}
}
