package ownpostidentity

import (
	"context"
	"fmt"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/uptrace/bun"
)

// Window is a time in which OpenPost may have published a post whose identity
// it does not know yet.
type Window struct{ Start, End time.Time }

// Contains allows a minute for clocks that disagree.
func (w Window) Contains(publishedAt time.Time) bool {
	return !publishedAt.IsZero() && !publishedAt.Before(w.Start.Add(-time.Minute)) && !publishedAt.After(w.End.Add(time.Minute))
}

// UnresolvedWindows covers every network and connection: deliveries without a
// public identity, and writes that are running, unanswered or accepted
// without an ID. Each stops counting after a bounded time.
func UnresolvedWindows(ctx context.Context, db bun.IDB, account models.SocialAccount, now time.Time) ([]Window, error) {
	receipts, err := loadUnresolvedDeliveries(ctx, db, account, now)
	if err != nil {
		return nil, err
	}
	var windows []Window
	for _, receipt := range receipts {
		start, end := deliveryOverlapWindow(receipt, now)
		windows = append(windows, Window{Start: start, End: end})
	}
	var writes []models.ProviderWriteAttempt
	if err := db.NewSelect().Model(&writes).
		Column("id", "status", "sending_started_at", "completed_at", "created_at", "updated_at").
		Where("social_account_id = ? AND operation IN ('publish', 'reply') AND created_at >= ?", account.ID, now.Add(-ambiguousOverlapHorizon)).
		Where("(status IN (?, ?) OR (status = ? AND external_id = ''))", providerwrite.StatusSending, providerwrite.StatusAmbiguous, providerwrite.StatusAccepted).
		Scan(ctx); err != nil {
		return nil, fmt.Errorf("load unanswered writes: %w", err)
	}
	for _, write := range writes {
		window := Window{Start: write.SendingStartedAt, End: now}
		if window.Start.IsZero() {
			window.Start = write.CreatedAt
		}
		if write.Status != providerwrite.StatusSending && write.UpdatedAt.Before(now) {
			window.End = write.UpdatedAt
		}
		windows = append(windows, window)
	}
	return windows, nil
}
