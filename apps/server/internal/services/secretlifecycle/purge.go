package secretlifecycle

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/uptrace/bun"
)

const purgeBatchSize = 1000

// PurgeExpired deletes the rows each purge rule in the register calls finished
// and returns how many. One table's failure never keeps the others' secrets
// alive, so every table is tried and the errors come back joined.
func PurgeExpired(ctx context.Context, db bun.IDB, now time.Time) (int64, error) {
	var purged int64
	var failures error
	for _, table := range tables {
		if table.Purge == nil {
			continue
		}
		deleted, err := purgeTable(ctx, db, table.Name, *table.Purge, now)
		purged += deleted
		if err != nil {
			failures = errors.Join(failures, fmt.Errorf("purge %s: %w", table.Name, err))
		}
		if ctx.Err() != nil {
			break
		}
	}
	return purged, failures
}

func purgeTable(ctx context.Context, db bun.IDB, name string, rule Purge, now time.Time) (int64, error) {
	finished := quoteIdentifier(rule.Since) + " < ?"
	if rule.Done != "" {
		finished = "(" + finished + " OR " + quoteIdentifier(rule.Done) + " IS NOT NULL)"
	}
	// The locked subquery rechecks a row someone just renewed and skips one in
	// use; the next run takes it. ARRAY makes it run once, so LIMIT holds.
	statement := fmt.Sprintf(
		"DELETE FROM %[1]s WHERE ctid = ANY(ARRAY(SELECT ctid FROM %[1]s WHERE %[2]s LIMIT ? FOR UPDATE SKIP LOCKED))",
		quoteIdentifier(name), finished,
	)
	var purged int64
	for {
		result, err := db.ExecContext(ctx, statement, now.UTC().Add(-rule.Grace), purgeBatchSize)
		if err != nil {
			return purged, err
		}
		deleted, err := result.RowsAffected()
		if err != nil {
			return purged, err
		}
		purged += deleted
		if deleted < purgeBatchSize {
			return purged, nil
		}
	}
}

func quoteIdentifier(identifier string) string {
	return `"` + strings.ReplaceAll(identifier, `"`, `""`) + `"`
}
