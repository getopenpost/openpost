package messaging

import (
	"context"
	"fmt"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/externalapps"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

// WaitingConversations keeps the conversations where the other person spoke
// last and nobody has read it, or that someone chose to come back to. A
// conversation whose reply window has closed cannot be answered, so it waits
// for nothing.
func WaitingConversations(query *bun.SelectQuery, now time.Time) *bun.SelectQuery {
	return query.
		Where("conversation.archived_at IS NULL AND (conversation.unread_count > 0 OR conversation.follow_up_at IS NOT NULL)").
		Where("(conversation.messaging_window_expires_at IS NULL OR conversation.messaging_window_expires_at > ?)", now).
		Where(`COALESCE((SELECT last.direction = 'inbound' FROM direct_messages AS last
			WHERE last.conversation_id = conversation.id AND last.deleted_at IS NULL
			ORDER BY COALESCE(last.remote_created_at, last.created_at) DESC, last.created_at DESC, last.id DESC LIMIT 1), conversation.unread_count > 0)`)
}

// ListWaiting returns the conversations that wait for an answer: what someone
// chose to come back to first, then the oldest, with how many there are in all.
// It reads stored state only.
func (s *Service) ListWaiting(ctx context.Context, actor Actor, workspaceID string, limit int) ([]models.Conversation, int, error) {
	if err := s.authorize(ctx, workspaceID, actor, workspaceaccess.LevelRead); err != nil {
		return nil, 0, err
	}
	conversations := []models.Conversation{}
	query := WaitingConversations(s.db.NewSelect().Model(&conversations).Where("conversation.workspace_id = ?", workspaceID).
		Where("?", externalapps.SeesAccount(actor, "conversation.social_account_id")), s.now())
	total, err := query.Clone().Count(ctx)
	if err != nil {
		return nil, 0, fmt.Errorf("count waiting conversations: %w", err)
	}
	err = query.
		OrderExpr("(conversation.follow_up_at IS NOT NULL) DESC").
		OrderExpr("COALESCE(conversation.last_message_at, conversation.created_at) ASC").
		Order("conversation.id ASC").
		Limit(int64(limit)).Scan(ctx)
	if err != nil {
		return nil, 0, fmt.Errorf("list waiting conversations: %w", err)
	}
	return conversations, int(total), nil
}

// ReadsHistory reports whether older messages of this account's conversations
// can still be on the network, until each conversation has been read to its start.
func (s *Service) ReadsHistory(ctx context.Context, account models.SocialAccount) bool {
	provider := s.provider(ctx, account)
	if provider == nil {
		// A connection that cannot be resolved now says nothing about its past.
		return account.PublishingConnectionID != ""
	}
	_, ok := provider.(platform.MessageHistoryAdapter)
	return ok
}
