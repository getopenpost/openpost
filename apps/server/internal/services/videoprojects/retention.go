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
	maxHistoryRevisions = 128
	maxHistoryBytes     = 16 * MaxDocumentBytes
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
	)`

func PruneExpiredRevisions(ctx context.Context, tx bun.Tx, workspaceID string, now time.Time) error {
	// A writer can be creating a checkpoint or conflict. Leave its project
	// for the next sweep so we see the committed references.
	_, err := tx.ExecContext(ctx, `DELETE FROM video_project_revisions r
		WHERE r.expires_at <= ? AND r.project_id IN (
			SELECT p.id FROM video_projects p WHERE p.workspace_id = ? AND EXISTS (
				SELECT 1 FROM video_project_revisions e WHERE e.project_id = p.id AND e.expires_at <= ?
			) FOR NO KEY UPDATE SKIP LOCKED
		) AND `+unprotectedRevision, now, workspaceID, now)
	return err
}

func saveRevision(ctx context.Context, tx bun.Tx, row *models.VideoProjectRevision) error {
	if _, err := tx.NewInsert().Model(row).Exec(ctx); err != nil {
		return err
	}
	if row.Revision == 1 {
		return nil
	}
	return trimHistory(ctx, tx, row.ProjectID, maxHistoryBytes)
}

func trimHistory(ctx context.Context, tx bun.Tx, projectID string, maxBytes int) error {
	// pg_column_size accounts for stored compression without reading the whole
	// document into the server. Keep a contiguous prefix of the newest saves.
	_, err := tx.ExecContext(ctx, `WITH history AS (
		SELECT r.id, row_number() OVER newest AS position,
			sum(pg_column_size(r.document_json)) OVER newest AS bytes
		FROM video_project_revisions r WHERE r.project_id = ? AND `+unprotectedRevision+`
		WINDOW newest AS (ORDER BY r.revision DESC)
	)
	DELETE FROM video_project_revisions r USING history h
	WHERE r.id = h.id AND (h.position > ? OR h.bytes > ?)`, projectID, maxHistoryRevisions, maxBytes)
	return err
}
