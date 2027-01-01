package videoprojects

import (
	"context"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

// A project can keep a long run of small edits. For large timelines the byte
// budget takes over at the equivalent of sixteen full-size documents.
const (
	recentRevisions = 128
	pruneBatch      = 256
	maxHistoryBytes = 16 * MaxDocumentBytes
)

// Only unprotected revisions count towards the budget or expire by age.
const unprotectedRevision = `
	NOT EXISTS (SELECT 1 FROM video_projects p WHERE p.id = r.project_id AND p.head_revision = r.revision)
	AND NOT EXISTS (
		SELECT 1 FROM video_project_checkpoints c
		WHERE c.project_id = r.project_id AND c.revision = r.revision AND c.deleted_at IS NULL
	)
	AND NOT EXISTS (
		SELECT 1 FROM video_project_conflicts f
		WHERE f.project_id = r.project_id AND f.resolved_at IS NULL AND r.revision IN (f.base_revision, f.head_revision)
	)
	AND (r.device_id = '' OR EXISTS (
		SELECT 1 FROM video_project_revisions newer WHERE newer.project_id = r.project_id
		AND newer.device_id = r.device_id AND newer.revision > r.revision
	))`

const readableRevision = `r.expires_at IS NULL OR r.expires_at > ? OR NOT (` + unprotectedRevision + `)`

func PruneExpiredRevisions(ctx context.Context, tx bun.Tx, workspaceID string, now time.Time) error {
	// A writer can be creating a checkpoint or conflict. Leave its project
	// for the next sweep so we see the committed references.
	_, err := tx.ExecContext(ctx, `DELETE FROM video_project_revisions WHERE id IN (
		SELECT r.id FROM video_project_revisions r JOIN video_projects p ON p.id = r.project_id
		WHERE p.workspace_id = ? AND r.expires_at <= ? AND `+unprotectedRevision+`
		ORDER BY r.expires_at, r.id LIMIT ? FOR NO KEY UPDATE OF p SKIP LOCKED
	)`, workspaceID, now, pruneBatch)
	return err
}

func saveRevision(ctx context.Context, tx bun.Tx, row *models.VideoProjectRevision) error {
	if _, err := tx.NewInsert().Model(row).Exec(ctx); err != nil {
		return err
	}
	if row.Revision == 1 {
		return nil
	}
	return trimHistory(ctx, tx, row.ProjectID, row.CreatedAt, maxHistoryBytes)
}

func trimHistory(ctx context.Context, tx bun.Tx, projectID string, now time.Time, maxBytes int) error {
	// Thin before charging stored (compressed) bytes. pg_column_size avoids
	// transferring or decompressing each document to measure it.
	_, err := tx.ExecContext(ctx, `WITH ranked AS (
		SELECT r.id, r.revision, pg_column_size(r.document_json) AS size,
			row_number() OVER (ORDER BY r.revision DESC) AS position,
			row_number() OVER (PARTITION BY date_bin(
				CASE WHEN r.created_at >= ? THEN interval '10 minutes' ELSE interval '6 hours' END,
				r.created_at, timestamptz 'epoch') ORDER BY r.revision DESC) AS sample
		FROM video_project_revisions r WHERE r.project_id = ? AND `+unprotectedRevision+`
	), budget AS (
		SELECT *, sum(size) FILTER (WHERE position <= ? OR sample = 1) OVER (ORDER BY revision DESC) AS bytes
		FROM ranked
	)
	DELETE FROM video_project_revisions WHERE id IN (
		SELECT id FROM budget WHERE (position > ? AND sample > 1) OR bytes > ?
		ORDER BY revision LIMIT ?
	)`, now.Add(-24*time.Hour), projectID, recentRevisions, recentRevisions, maxBytes, pruneBatch)
	return err
}
