package jobregistry

import (
	"context"
	"fmt"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

// Finished jobs are operational history, not the record of what happened to
// a post: publications, renditions, lifecycle events, authorization receipts
// and provider write attempts keep that. Completed jobs stay long enough to
// answer delivery questions such as invitation email status; failed jobs stay
// longer because the Posts page lists failed delivery jobs as technical
// detail. Pending and processing jobs are never pruned.
const (
	CompletedJobRetention = 30 * 24 * time.Hour
	FailedJobRetention    = 90 * 24 * time.Hour

	pruneBatchSize = 1000
)

// PruneFinishedJobs deletes finished jobs whose last run is older than their
// retention window. It deletes in short batches so workers sharing the
// database are never blocked behind one long statement.
func PruneFinishedJobs(ctx context.Context, db bun.IDB, now time.Time) (int64, error) {
	var pruned int64
	for _, rule := range []struct {
		status string
		keep   time.Duration
	}{
		{StatusCompleted, CompletedJobRetention},
		{StatusFailed, FailedJobRetention},
	} {
		cutoff := now.UTC().Add(-rule.keep)
		for {
			batch := db.NewSelect().Model((*models.Job)(nil)).Column("id").
				Where("status = ? AND run_at < ?", rule.status, cutoff).
				Order("run_at ASC").
				Limit(pruneBatchSize)
			result, err := db.NewDelete().Model((*models.Job)(nil)).
				Where("id IN (?)", batch).
				Exec(ctx)
			if err != nil {
				return pruned, fmt.Errorf("prune %s jobs: %w", rule.status, err)
			}
			rows, err := result.RowsAffected()
			if err != nil {
				return pruned, fmt.Errorf("inspect pruned %s jobs: %w", rule.status, err)
			}
			pruned += rows
			if rows < pruneBatchSize {
				break
			}
			if err := ctx.Err(); err != nil {
				return pruned, err
			}
		}
	}
	return pruned, nil
}
