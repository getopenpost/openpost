package dataretention

import (
	"context"
	"fmt"
	"time"

	"github.com/uptrace/bun"
)

// CrosspostItemRetention is how long the history of copied posts stays.
const CrosspostItemRetention = 90 * 24 * time.Hour

// PurgeCrosspostItems deletes old entries from the history of copied posts
// with the words, links and reasons they hold. Which account got which original
// stays in crosspost_copies, so no post is ever copied twice.
func PurgeCrosspostItems(ctx context.Context, db bun.IDB, now time.Time) (int64, error) {
	result, err := db.NewRaw(`DELETE FROM crosspost_items WHERE id IN (
		SELECT id FROM crosspost_items WHERE created_at < ? AND state IN ('done', 'skipped') ORDER BY created_at LIMIT 5000)`,
		now.Add(-CrosspostItemRetention)).Exec(ctx)
	if err != nil {
		return 0, fmt.Errorf("purge history of copied posts: %w", err)
	}
	return result.RowsAffected()
}
