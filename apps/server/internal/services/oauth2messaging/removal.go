package oauth2messaging

import (
	"context"
	"database/sql"
	"fmt"

	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

// EndAccounts deletes the direct-message credentials of accounts that stop
// being connected. Call it in the transaction that deactivates them, after that
// update, so a sign-in finishing at the same moment cannot store a new grant.
// Accounts without direct-message access are ignored.
//
// Stopping a remote subscription needs the token deleted here. X ends the
// subscription itself within 15 minutes; until then Receive drops its events,
// and Maintain then frees the slot for a later connection.
func EndAccounts(ctx context.Context, tx bun.IDB, accountIDs ...string) error {
	if len(accountIDs) == 0 {
		return nil
	}
	ids := bun.List(accountIDs)
	if _, err := tx.NewDelete().Model((*grant)(nil)).Where("social_account_id IN (?)", ids).Exec(ctx); err != nil {
		return fmt.Errorf("delete X messaging grants: %w", err)
	}
	if _, err := tx.NewDelete().Model((*authRequest)(nil)).Where("social_account_id IN (?)", ids).Exec(ctx); err != nil {
		return fmt.Errorf("delete X messaging authorization requests: %w", err)
	}
	// A waiting message can no longer be applied. Its cost stays reserved, like
	// every other delivery that needs reconciliation.
	if _, err := tx.NewUpdate().Model((*receipt)(nil)).Set("processed = TRUE").Set("payload_encrypted = ?", []byte{}).
		Where("social_account_id IN (?) AND NOT processed", ids).Exec(ctx); err != nil {
		return fmt.Errorf("discard waiting X messages: %w", err)
	}
	return nil
}

// endInactiveAccounts covers accounts removed before EndAccounts existed, and
// receipts that arrived while an account was being removed.
func (s *Service) endInactiveAccounts(ctx context.Context) error {
	return s.db.RunInTx(ctx, &sql.TxOptions{}, func(ctx context.Context, tx bun.Tx) error {
		var ids []string
		// The lock keeps an account from being reconnected while it is swept.
		if err := tx.NewSelect().Model((*models.SocialAccount)(nil)).Column("id").Where("NOT is_active").
			Where(`id IN (SELECT social_account_id FROM x_messaging_grants
				UNION SELECT social_account_id FROM x_messaging_auth_requests
				UNION SELECT social_account_id FROM x_messaging_receipts WHERE NOT processed)`).
			Order("id").Limit(100).For("NO KEY UPDATE SKIP LOCKED").Scan(ctx, &ids); err != nil {
			return err
		}
		return EndAccounts(ctx, tx, ids...)
	})
}

// clearProcessedPayloads empties receipts processed before applyReceipt began
// clearing the message in the same statement.
func (s *Service) clearProcessedPayloads(ctx context.Context) error {
	_, err := s.db.NewUpdate().Model((*receipt)(nil)).Set("payload_encrypted = ?", []byte{}).
		Where(`event_uuid IN (SELECT event_uuid FROM x_messaging_receipts
			WHERE processed AND octet_length(payload_encrypted) > 0 LIMIT ? FOR UPDATE SKIP LOCKED)`, receiptSweepBatch).Exec(ctx)
	return err
}

// expireUnstoppable records subscriptions that X ended at their expiry and that
// nobody can stop, because the account's token is gone.
func (s *Service) expireUnstoppable(ctx context.Context) error {
	_, err := s.db.NewUpdate().Model((*subscription)(nil)).Set("state = ?", "stopped").
		Where("state = ? AND expires_at <= ?", "active", s.now()).
		Where("NOT EXISTS (SELECT 1 FROM x_messaging_grants AS g WHERE g.social_account_id = subscription.social_account_id)").Exec(ctx)
	return err
}
