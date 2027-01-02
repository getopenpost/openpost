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
	// RecurringCompletedJobRetention keeps successful runs of recurring
	// collection and sweep jobs. They repeat every few minutes and their
	// outcome lives in the owning sync state, so a month of them made up most
	// of the database without answering any delivery question.
	RecurringCompletedJobRetention = 48 * time.Hour

	pruneBatchSize = 1000
)

// recurringJobTypes are the scheduled collection, sweep and maintenance kinds
// whose completed runs use RecurringCompletedJobRetention.
var recurringJobTypes = []string{
	TypeAnalyticsSweep, TypeAnalyticsAccount, TypeAnalyticsRendition, TypeAnalyticsExternal,
	TypeEngagementSweep, TypeEngagementSync, TypeEngagementExternalSync, TypeEngagementAccountSync, TypeEngagementNames,
	TypeMessagingSweep, TypeMessagesSync, TypeFeedbackChatSync, TypeOwnerGitHub, TypeOwnerTriage,
	TypeRepostSweep, TypeRepostEvaluate,
	TypeQueueReminderSweep, TypeYouTubeProfileSweep, TypeYouTubeProfileAccount,
	TypeTrackedLinkSweep, TypeWorkflowSweep, TypeWorkflowPoll, TypeCrosspostSweep, TypeCrosspostCopy, TypeScheduledAccountCheck,
	TypeMediaCleanup, TypePostImportSync, TypeRefreshToken,
}

// PruneFinishedJobs deletes finished jobs whose last run is older than their
// retention window. It deletes in short batches so workers sharing the
// database are never blocked behind one long statement.
func PruneFinishedJobs(ctx context.Context, db bun.IDB, now time.Time) (int64, error) {
	var pruned int64
	for _, rule := range []struct {
		status string
		types  []string
		keep   time.Duration
	}{
		{StatusCompleted, recurringJobTypes, RecurringCompletedJobRetention},
		{StatusCompleted, nil, CompletedJobRetention},
		{StatusFailed, nil, FailedJobRetention},
	} {
		cutoff := now.UTC().Add(-rule.keep)
		for {
			batch := db.NewSelect().Model((*models.Job)(nil)).Column("id").
				Where("status = ? AND run_at < ?", rule.status, cutoff).
				Order("run_at ASC").
				Limit(pruneBatchSize)
			if rule.types != nil {
				batch = batch.Where("type IN (?)", bun.List(rule.types))
			}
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
