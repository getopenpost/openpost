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

const clockDifference = time.Minute

// Contains allows a minute for clocks that disagree.
func (w Window) Contains(publishedAt time.Time) bool {
	return !publishedAt.IsZero() && !publishedAt.Before(w.Start.Add(-clockDifference)) && !publishedAt.After(w.End.Add(clockDifference))
}

// UnresolvedWindows covers every network and connection: deliveries without a
// public identity, and writes that are running, unanswered or accepted
// without an ID. Each covers a bounded time after it began. It returns all that
// can concern a post made at oldest or later, however long ago that is, so a
// post never stops being in doubt while its publish stays unresolved.
func UnresolvedWindows(ctx context.Context, db bun.IDB, account models.SocialAccount, oldest, now time.Time) ([]Window, error) {
	receipts, err := loadUnresolvedDeliveries(ctx, db, account, oldest.Add(-tiktokAwaitingUserHorizon-clockDifference))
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
		Where("social_account_id = ? AND operation IN ('publish', 'reply') AND GREATEST(created_at, sending_started_at) >= ?", account.ID, oldest.Add(-ambiguousOverlapHorizon-clockDifference)).
		Where("(status IN (?, ?) OR (status = ? AND external_id = ''))", providerwrite.StatusSending, providerwrite.StatusAmbiguous, providerwrite.StatusAccepted).
		Scan(ctx); err != nil {
		return nil, fmt.Errorf("load unanswered writes: %w", err)
	}
	for _, write := range writes {
		window := Window{Start: write.SendingStartedAt}
		if window.Start.IsZero() {
			window.Start = write.CreatedAt
		}
		window.End = minTime(now, window.Start.Add(ambiguousOverlapHorizon))
		if write.Status != providerwrite.StatusSending && write.UpdatedAt.Before(window.End) {
			window.End = write.UpdatedAt
		}
		windows = append(windows, window)
	}
	return windows, nil
}
