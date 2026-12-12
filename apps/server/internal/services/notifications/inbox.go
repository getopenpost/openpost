package notifications

import (
	"context"

	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

// CURRENT_TIMESTAMP is the transaction start. Keep notifications that arrived
// while the Inbox action waited for a lock, even on the same conversation.
func inboxRead(tx bun.Tx, userID, workspaceID, topic string) *bun.UpdateQuery {
	return tx.NewUpdate().Model((*models.UserNotification)(nil)).
		Set("read_at = CURRENT_TIMESTAMP").
		Where("user_id = ? AND workspace_id = ? AND type = ?", userID, workspaceID, topic).
		Where("read_at IS NULL AND created_at <= CURRENT_TIMESTAMP")
}

func MarkEngagementRead(ctx context.Context, tx bun.Tx, userID, workspaceID string, ids []string) error {
	if len(ids) == 0 {
		return nil
	}
	_, err := inboxRead(tx, userID, workspaceID, TypeNewEngagement).
		Where("payload_json->>'engagement_id' IN (?)", bun.List(ids)).Exec(ctx)
	return err
}

func MarkConversationRead(ctx context.Context, tx bun.Tx, userID, workspaceID, conversationID string) error {
	_, err := inboxRead(tx, userID, workspaceID, TypeNewMessage).
		Where("payload_json->>'conversation_id' = ?", conversationID).Exec(ctx)
	return err
}
