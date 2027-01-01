package messaging

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/externalapps"
	"github.com/openpost/backend/internal/services/inboxchanges"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

func (s *Service) QueueHistory(ctx context.Context, actor Actor, workspaceID, conversationID string) error {
	decision, err := s.workspaceDecision(ctx, workspaceID, actor, workspaceaccess.LevelRead)
	if err != nil {
		return err
	}
	var c models.Conversation
	if err := s.db.NewSelect().Model(&c).Where("id=? AND workspace_id=?", conversationID, workspaceID).
		Where("?", externalapps.SeesAccount(actor, "conversation.social_account_id")).Scan(ctx); errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	} else if err != nil {
		return err
	}
	var account models.SocialAccount
	if err := s.db.NewSelect().Model(&account).Where("id=? AND workspace_id=? AND is_active=?", c.SocialAccountID, workspaceID, true).Scan(ctx); err != nil {
		return err
	}
	if _, ok := s.provider(ctx, account).(platform.MessageHistoryAdapter); !ok {
		return nil
	}
	if !s.isMessagingEnabled(ctx, account.ID) {
		return ErrMessagingOff
	}
	authority := actor.WorkSnapshot(workspaceID, decision, s.now())
	payload, _ := json.Marshal(subjectJob{ID: account.ID, ConversationID: c.ID, Authority: &authority})
	_, err = s.enqueue(ctx, workspaceID, JobTypeMessagesSync, string(payload), s.now())
	return err
}

func (s *Service) syncHistory(ctx context.Context, job subjectJob) error {
	accountID, conversationID := job.ID, job.ConversationID
	var account models.SocialAccount
	if err := s.db.NewSelect().Model(&account).Where("id=? AND is_active=?", accountID, true).Scan(ctx); err != nil {
		return err
	}
	if !s.isMessagingEnabled(ctx, account.ID) {
		return ErrMessagingOff
	}
	if err := job.authorize(ctx, s.db, account, workspaceaccess.LevelRead); err != nil {
		return err
	}
	provider, ok := s.provider(ctx, account).(platform.MessageHistoryAdapter)
	if !ok {
		return nil
	}
	var c models.Conversation
	if err := s.db.NewSelect().Model(&c).Where("id=? AND social_account_id=? AND workspace_id=?", conversationID, accountID, account.WorkspaceID).Scan(ctx); err != nil {
		return err
	}
	var checkpoint struct {
		Cursor   string
		Complete bool
	}
	err := s.db.NewRaw(`SELECT cursor,complete FROM message_history_checkpoints WHERE conversation_id=?`, c.ID).Scan(ctx, &checkpoint)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if checkpoint.Complete {
		return nil
	}
	token, err := s.messagingToken(ctx, account)
	if err != nil {
		return err
	}
	page, err := provider.FetchMessageHistory(ctx, token, platform.FetchMessageHistoryRequest{AccountID: account.AccountID, ConversationID: c.RemoteConversationID, Cursor: checkpoint.Cursor, Limit: 100})
	if err != nil {
		return err
	}
	return s.persistHistoryPage(ctx, account, c, page)
}

func (s *Service) persistHistoryPage(ctx context.Context, account models.SocialAccount, c models.Conversation, page platform.FetchMessageHistoryResult) error {
	return s.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		if err := organizationguard.LockWorkspace(txCtx, tx, account.WorkspaceID); err != nil {
			return err
		}
		if !s.isMessagingEnabledWithDB(txCtx, tx, account.ID) {
			return nil
		}
		active, err := tx.NewSelect().Model((*models.SocialAccount)(nil)).
			Join("JOIN conversations AS c ON c.social_account_id = social_account.id AND c.workspace_id = social_account.workspace_id").
			Where("social_account.id=? AND social_account.workspace_id=? AND social_account.is_active", account.ID, account.WorkspaceID).
			Where("c.id = ? AND c.remote_conversation_id = ?", c.ID, c.RemoteConversationID).Exists(txCtx)
		if err != nil {
			return err
		}
		if !active {
			return ErrNotFound
		}
		deletions := make([]platform.DeletedProviderMessage, 0, len(page.DeletedMessages))
		for _, deleted := range page.DeletedMessages {
			// A history page can only delete messages in its requested conversation.
			deleted.ConversationID = c.RemoteConversationID
			deletions = append(deletions, deleted)
		}
		changes, err := s.applyDeletedMessages(txCtx, tx, account, deletions)
		if err != nil {
			return err
		}
		// History is not a new incoming event: retain its position and unread state.
		filtered, _, err := filterDeletedMessages(txCtx, tx, account.ID, platform.ProviderConversation{ID: c.RemoteConversationID, Messages: page.Messages})
		if err != nil {
			return err
		}
		stored, err := storedMessages(txCtx, tx, c.ID, filtered.Messages)
		if err != nil {
			return err
		}
		for _, remote := range filtered.Messages {
			if _, err := insertProviderMessage(txCtx, tx, account, c.ID, stored, remote, s.now()); err != nil {
				return err
			}
		}

		_, err = tx.NewRaw(`INSERT INTO message_history_checkpoints(conversation_id,cursor,complete) VALUES(?,?,?) ON CONFLICT(conversation_id) DO UPDATE SET cursor=EXCLUDED.cursor,complete=EXCLUDED.complete`, c.ID, page.NextCursor, page.NextCursor == "").Exec(txCtx)
		if err != nil {
			return err
		}
		changes = append(changes, inboxchanges.Change{Kind: "message", ConversationID: c.ID})
		return inboxchanges.Append(txCtx, tx, account.WorkspaceID, changes...)
	})
}
