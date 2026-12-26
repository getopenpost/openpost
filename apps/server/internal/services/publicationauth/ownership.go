package publicationauth

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

// JobTargets returns the publish receipts of the destinations these jobs still
// own. A destination belongs to the job of its newest authorization, so an
// older job loses it when a retry or a split authorizes another job.
func JobTargets(ctx context.Context, db bun.IDB, publicationID string, jobIDs []string) ([]models.PublicationAuthorization, error) {
	if len(jobIDs) == 0 {
		return nil, nil
	}
	var receipts []models.PublicationAuthorization
	if err := db.NewSelect().Model(&receipts).
		Where("publication_authorization.publication_id = ? AND publication_authorization.action = ?", publicationID, ActionPublish).
		Where("publication_authorization.job_id IN (?)", bun.List(jobIDs)).
		Where("NOT EXISTS (?)", db.NewSelect().TableExpr("publication_authorizations AS newer").ColumnExpr("1").
			Where("newer.publication_id = publication_authorization.publication_id AND newer.rendition_id = publication_authorization.rendition_id").
			Where("newer.action = publication_authorization.action AND newer.created_at > publication_authorization.created_at")).
		OrderExpr("publication_authorization.job_id ASC, publication_authorization.rendition_id ASC").
		Scan(ctx); err != nil {
		return nil, fmt.Errorf("load publication job destinations: %w", err)
	}
	return receipts, nil
}

// CurrentBatches returns the batch of each destination's newest publish
// receipt, which names the confirmed send it last belonged to.
func CurrentBatches(ctx context.Context, db bun.IDB, publicationID string) (map[string]string, error) {
	var newest []models.PublicationAuthorization
	if err := db.NewSelect().Model(&newest).
		DistinctOn("rendition_id").Column("rendition_id", "batch_id").
		Where("publication_id = ? AND action = ?", publicationID, ActionPublish).
		OrderExpr("rendition_id ASC, created_at DESC").
		Scan(ctx); err != nil {
		return nil, fmt.Errorf("load current publication batches: %w", err)
	}
	batches := make(map[string]string, len(newest))
	for _, receipt := range newest {
		batches[receipt.RenditionID] = receipt.BatchID
	}
	return batches, nil
}

// Reassign gives already authorized destinations to other jobs. Receipts never
// change, so each job gets a copy of what was confirmed, and the copy is the
// destination's newest authorization. jobIDs maps a rendition to its new job;
// a destination without one stays where it is.
func Reassign(ctx context.Context, db bun.IDB, receipts []models.PublicationAuthorization, batchID string, jobIDs map[string]string) error {
	now := time.Now().UTC().Truncate(time.Microsecond)
	copies := make([]models.PublicationAuthorization, 0, len(receipts))
	for _, receipt := range receipts {
		jobID, moves := jobIDs[receipt.RenditionID]
		if !moves {
			continue
		}
		createdAt := now
		if !createdAt.After(receipt.CreatedAt) {
			// Another machine's clock may be ahead of this one.
			createdAt = receipt.CreatedAt.Add(time.Microsecond)
		}
		receipt.ID, receipt.BatchID, receipt.JobID, receipt.CreatedAt = uuid.NewString(), batchID, jobID, createdAt
		copies = append(copies, receipt)
	}
	if len(copies) != len(jobIDs) {
		return fmt.Errorf("reassign publication authorization: %d of %d destinations have a receipt", len(copies), len(jobIDs))
	}
	if _, err := db.NewInsert().Model(&copies).Exec(ctx); err != nil {
		return fmt.Errorf("reassign publication authorization: %w", err)
	}
	return nil
}
