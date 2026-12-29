package messaging

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/inboxchanges"
	"github.com/uptrace/bun"
)

func recordProviderMessageDeletion(ctx context.Context, db bun.IDB, accountID string, deleted platform.DeletedProviderMessage, at time.Time) error {
	_, err := db.NewRaw(`INSERT INTO provider_message_tombstones(social_account_id,remote_conversation_id,remote_message_id,deleted_at) VALUES(?,?,?,?) ON CONFLICT DO NOTHING`, accountID, deleted.ConversationID, deleted.MessageID, at).Exec(ctx)
	return err
}

func recordProviderConversationDeletion(ctx context.Context, db bun.IDB, accountID, remoteID string, at time.Time) error {
	_, err := db.NewRaw(`INSERT INTO provider_conversation_tombstones(social_account_id,remote_conversation_id,deleted_at) VALUES(?,?,?) ON CONFLICT(social_account_id,remote_conversation_id) DO UPDATE SET deleted_at=CASE WHEN EXCLUDED.deleted_at>provider_conversation_tombstones.deleted_at THEN EXCLUDED.deleted_at ELSE provider_conversation_tombstones.deleted_at END`, accountID, remoteID, at).Exec(ctx)
	return err
}

func providerMessageSuppressed(ctx context.Context, db bun.IDB, accountID, conversationID, messageID string, createdAt time.Time) (bool, error) {
	var suppressed bool
	err := db.NewRaw(`SELECT EXISTS (
		SELECT 1 FROM provider_message_tombstones
		WHERE social_account_id=? AND remote_message_id=? AND (remote_conversation_id='' OR remote_conversation_id=?)
	) OR EXISTS (
		SELECT 1 FROM provider_conversation_tombstones
		WHERE social_account_id=? AND remote_conversation_id=? AND (? OR deleted_at>=?)
	)`, accountID, messageID, conversationID, accountID, conversationID, createdAt.IsZero(), createdAt).Scan(ctx, &suppressed)
	return suppressed, err
}

func providerConversationDeletedAt(ctx context.Context, db bun.IDB, accountID, conversationID string) (time.Time, error) {
	var deletedAt time.Time
	err := db.NewRaw(`SELECT deleted_at FROM provider_conversation_tombstones WHERE social_account_id=? AND remote_conversation_id=?`, accountID, conversationID).Scan(ctx, &deletedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return time.Time{}, nil
	}
	return deletedAt, err
}

func messageIDs(messages []platform.ProviderMessage) []string {
	ids := make([]string, len(messages), len(messages)+1)
	for i := range messages {
		ids[i] = messages[i].ID
	}
	return ids
}

// The workspace lock keeps deletions and page ingestion serialized. Check only
// the IDs in this page, including its preview, after applying any deletions.
func filterDeletedMessages(ctx context.Context, db bun.IDB, accountID string, remote platform.ProviderConversation) (platform.ProviderConversation, bool, error) {
	deletedAt, err := providerConversationDeletedAt(ctx, db, accountID, remote.ID)
	if err != nil {
		return remote, false, err
	}
	ids := append(messageIDs(remote.Messages), remote.LastRemoteMessageID)
	var deleted []string
	if err := db.NewRaw(`SELECT remote_message_id FROM provider_message_tombstones
		WHERE social_account_id=? AND (remote_conversation_id='' OR remote_conversation_id=?)
		AND remote_message_id IN (?)`, accountID, remote.ID, bun.List(ids)).Scan(ctx, &deleted); err != nil {
		return remote, false, err
	}
	if len(deleted) == 0 && deletedAt.IsZero() {
		return remote, false, nil
	}
	blocked := make(map[string]bool, len(deleted))
	for _, id := range deleted {
		blocked[id] = true
	}
	suppressed := func(id string, at time.Time) bool {
		return blocked[id] || (!deletedAt.IsZero() && !at.Truncate(time.Microsecond).After(deletedAt))
	}
	messages := make([]platform.ProviderMessage, 0, len(remote.Messages))
	for _, message := range remote.Messages {
		if !suppressed(message.ID, message.RemoteCreatedAt) {
			messages = append(messages, message)
		}
	}
	if suppressed(remote.LastRemoteMessageID, remote.LastMessageAt) || (len(messages) < len(remote.Messages) && remote.LastRemoteMessageID == "") {
		remote.LastMessagePreview = ""
	}
	remote.Messages = messages
	return remote, !deletedAt.IsZero(), nil
}

func prepareProviderConversation(ctx context.Context, db bun.IDB, account models.SocialAccount, remote platform.ProviderConversation) (platform.ProviderConversation, bool, error) {
	remote, deleted, err := filterDeletedMessages(ctx, db, account.ID, remote)
	if err != nil {
		return remote, false, err
	}
	if deleted {
		if len(remote.Messages) == 0 {
			return remote, false, nil
		}
		// Metadata alone cannot reopen a remotely deleted conversation. Every
		// retained message has a known provider time after the deletion cutoff.
		if _, err := db.NewUpdate().Model((*models.Conversation)(nil)).Set("archived_at=NULL").Where("social_account_id=? AND remote_conversation_id=?", account.ID, remote.ID).Exec(ctx); err != nil {
			return remote, false, err
		}
	}
	return remote, true, nil
}

func clearDeletedMessagePreviews(ctx context.Context, db bun.IDB, accountID string, deleted platform.DeletedProviderMessage) ([]inboxchanges.Change, error) {
	var conversations []models.Conversation
	query := db.NewSelect().Model(&conversations).Where("social_account_id=? AND last_remote_message_id=? AND last_message_preview<>''", accountID, deleted.MessageID)
	if deleted.ConversationID != "" {
		query = query.Where("remote_conversation_id=?", deleted.ConversationID)
	}
	if err := query.Scan(ctx); err != nil {
		return nil, err
	}
	changes := make([]inboxchanges.Change, 0, len(conversations))
	for _, conversation := range conversations {
		if _, err := db.NewUpdate().Model(&conversation).Set("last_message_preview=''").WherePK().Exec(ctx); err != nil {
			return nil, err
		}
		changes = append(changes, inboxchanges.Change{Kind: "conversation", ConversationID: conversation.ID})
	}
	return changes, nil
}
