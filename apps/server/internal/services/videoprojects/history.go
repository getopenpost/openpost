package videoprojects

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

const PageSize = 50

// List models are also the SQL projections. Only detail reads select a document.
type ProjectSummary struct {
	bun.BaseModel      `bun:"table:video_projects"`
	ID                 string
	WorkspaceID        string
	Name               string
	HeadRevision       int64
	SyncStatus         string
	AttentionReason    string
	PreviewObjectKey   string
	CreatedByUserID    string
	UpdatedByUserID    string
	TrashedAt          time.Time
	RetentionExpiresAt time.Time
	CreatedAt          time.Time
	UpdatedAt          time.Time
	SchemaFamily       string `bun:",scanonly"`
}

type Conflict struct {
	bun.BaseModel `bun:"table:video_project_conflicts"`
	ID            string
	Name          string
	BaseRevision  int64
	HeadRevision  int64
	MutationID    string
	AuthorUserID  string
	DeviceID      string
	CreatedAt     time.Time
}

type Revision struct {
	bun.BaseModel  `bun:"table:video_project_revisions"`
	Revision       int64
	ParentRevision int64
	Kind           string
	AuthorUserID   string
	DeviceID       string
	MutationID     string
	RestoredFrom   int64 `bun:"restored_from_revision"`
	CreatedAt      time.Time
	ExpiresAt      time.Time
	Checkpoints    []models.VideoProjectCheckpoint `bun:"-"`
}

func (s *Service) readProject(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID, projectID string) (*ProjectSummary, error) {
	var project ProjectSummary
	err := s.db.NewSelect().Model(&project).Column("id", "workspace_id", "head_revision").
		Where("id = ? AND workspace_id = ? AND trashed_at IS NULL", strings.TrimSpace(projectID), strings.TrimSpace(workspaceID)).Limit(1).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	if err := authorize(ctx, s.db, actor, project.WorkspaceID, workspaceaccess.LevelRead); err != nil {
		return nil, err
	}
	return &project, nil
}

func (s *Service) List(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID string, includeTrash bool, before time.Time, afterID string) ([]ProjectSummary, error) {
	workspaceID = strings.TrimSpace(workspaceID)
	if err := authorize(ctx, s.db, actor, workspaceID, workspaceaccess.LevelRead); err != nil {
		return nil, err
	}
	var rows []ProjectSummary
	q := s.db.NewSelect().Model(&rows).ColumnExpr("?TableColumns").
		ColumnExpr("CASE WHEN jsonb_typeof(document_json -> 'schemaFamily') = 'string' THEN left(document_json ->> 'schemaFamily', 160) ELSE '' END AS schema_family").
		Where("workspace_id = ?", workspaceID)
	if !includeTrash {
		q = q.Where("trashed_at IS NULL")
	}
	if afterID != "" {
		q = q.Where("updated_at < ? OR (updated_at = ? AND id > ?)", before, before, afterID)
	}
	err := q.OrderExpr("updated_at DESC, id ASC").Limit(PageSize + 1).Scan(ctx)
	return rows, err
}

func (s *Service) ListConflicts(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID, projectID string, before time.Time, beforeID string) ([]Conflict, error) {
	project, err := s.readProject(ctx, actor, workspaceID, projectID)
	if err != nil {
		return nil, err
	}
	var rows []Conflict
	q := s.db.NewSelect().Model(&rows).Where("project_id = ? AND resolved_at IS NULL", project.ID)
	if beforeID != "" {
		q = q.Where("(created_at,id) < (?,?)", before, beforeID)
	}
	err = q.OrderExpr("created_at DESC, id DESC").Limit(PageSize + 1).Scan(ctx)
	return rows, err
}

func (s *Service) ListRevisions(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID, projectID string, before int64) ([]Revision, error) {
	project, err := s.readProject(ctx, actor, workspaceID, projectID)
	if err != nil {
		return nil, err
	}
	var rows []Revision
	q := s.db.NewSelect().Model(&rows).Where("project_id = ?", project.ID).
		Where("expires_at IS NULL OR expires_at > ? OR revision = ?", s.now().UTC(), project.HeadRevision)
	if before > 0 {
		q = q.Where("revision < ?", before)
	}
	if err := q.OrderExpr("revision DESC").Limit(PageSize + 1).Scan(ctx); err != nil || len(rows) == 0 {
		return nil, err
	}
	page := rows[:min(len(rows), PageSize)]
	numbers := make([]int64, len(page))
	byRevision := make(map[int64]*Revision, len(page))
	for i := range page {
		numbers[i] = page[i].Revision
		byRevision[page[i].Revision] = &page[i]
	}
	var checkpoints []models.VideoProjectCheckpoint
	if err := s.db.NewSelect().Model(&checkpoints).Where("project_id = ? AND deleted_at IS NULL", project.ID).
		Where("revision IN (?)", bun.List(numbers)).OrderExpr("created_at ASC, id ASC").Scan(ctx); err != nil {
		return nil, err
	}
	for _, checkpoint := range checkpoints {
		row := byRevision[checkpoint.Revision]
		row.Checkpoints = append(row.Checkpoints, checkpoint)
	}
	return rows, nil
}

func (s *Service) RevisionDocument(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID, projectID string, revision int64) (json.RawMessage, error) {
	project, err := s.readProject(ctx, actor, workspaceID, projectID)
	if err != nil {
		return nil, err
	}
	return loadRevisionDocument(ctx, s.db, project.ID, revision, project.HeadRevision, s.now().UTC())
}

func (s *Service) ConflictDocument(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID, projectID, conflictID string) (json.RawMessage, error) {
	project, err := s.readProject(ctx, actor, workspaceID, projectID)
	if err != nil {
		return nil, err
	}
	conflict, err := loadOpenConflict(ctx, s.db, project.ID, conflictID)
	if err != nil {
		return nil, err
	}
	return json.RawMessage(conflict.DocumentJSON), nil
}
