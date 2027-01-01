package scratchpad

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/services/externalapps"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/textsearch"
	"github.com/uptrace/bun"
)

type Service struct{ db *bun.DB }

func New(db *bun.DB) *Service { return &Service{db: db} }

func authorize(ctx context.Context, db bun.IDB, actor workspaceaccess.ActorFacts, workspaceID string) error {
	if strings.TrimSpace(workspaceID) == "" {
		return fmt.Errorf("%w: workspace_id is required", ErrInvalid)
	}
	decision, err := workspaceaccess.NewAuthorizer(db).Authorize(ctx, workspaceID, actor, workspaceaccess.LevelEdit)
	if err != nil {
		return err
	}
	if !decision.Allowed {
		return ErrForbidden
	}
	return nil
}

// hidePosts removes the link to a post the actor may not see. The note itself
// belongs to the Workspace, not to an account.
func hidePosts(ctx context.Context, db bun.IDB, actor workspaceaccess.ActorFacts, notes []ScratchpadItem) error {
	if actor.ExternalInstallationID == "" {
		return nil
	}
	linked := make([]string, 0, len(notes))
	for _, note := range notes {
		if note.PublicationID != "" {
			linked = append(linked, note.PublicationID)
		}
	}
	if len(linked) == 0 {
		return nil
	}
	var visible []string
	if err := db.NewSelect().TableExpr("publications AS post").Column("id").
		Where("post.id IN (?)", bun.List(linked)).Where("?", externalapps.SeesPost(actor, "post.id")).
		Scan(ctx, &visible); err != nil {
		return err
	}
	for i := range notes {
		if !slices.Contains(visible, notes[i].PublicationID) {
			notes[i].PublicationID = ""
		}
	}
	return nil
}

// shown returns one note as the actor may read it.
func shown(ctx context.Context, db bun.IDB, actor workspaceaccess.ActorFacts, note ScratchpadItem, err error) (ScratchpadItem, error) {
	if err != nil {
		return note, err
	}
	notes := []ScratchpadItem{note}
	err = hidePosts(ctx, db, actor, notes)
	return notes[0], err
}

func items(db bun.IDB, workspaceID string) *bun.SelectQuery {
	return db.NewSelect().TableExpr("scratchpad_items AS s").Where("s.workspace_id = ?", workspaceID).
		ColumnExpr("s.id, s.workspace_id, s.text, s.source_url, s.source_author, s.source_excerpt, s.draft_text, s.revision, s.created_at, s.updated_at").
		ColumnExpr("COALESCE(s.planned_date::text,'') AS planned_date, COALESCE(s.voice_profile_id,'') AS voice_profile_id, COALESCE(s.publication_id,'') AS publication_id").
		ColumnExpr("(SELECT COALESCE(jsonb_agg(media_id ORDER BY position),'[]') FROM scratchpad_media WHERE item_id=s.id) AS media_ids").
		ColumnExpr("(SELECT COALESCE(jsonb_agg(reference_id ORDER BY position),'[]') FROM scratchpad_references WHERE item_id=s.id) AS reference_ids")
}

func (s *Service) ListPlanned(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID, search, from, to string, limit, offset int) (Page, error) {
	if err := authorize(ctx, s.db, actor, workspaceID); err != nil {
		return Page{}, err
	}
	if limit == 0 {
		limit = 50
	}
	if limit < 1 || limit > 200 || offset < 0 || !validDate(from) || !validDate(to) || (to != "" && from > to) {
		return Page{}, fmt.Errorf("%w: invalid page or date range", ErrInvalid)
	}
	q := items(s.db, workspaceID)
	if term := strings.TrimSpace(search); term != "" {
		q = q.Where(textsearch.Matches(textsearch.NoteText), term)
	}
	if from != "" {
		q = q.Where("s.planned_date >= ?", from)
	}
	if to != "" {
		q = q.Where("s.planned_date <= ?", to)
	}
	page := Page{Items: []ScratchpadItem{}}
	total, err := q.OrderExpr("s.updated_at DESC, s.id").Limit(int64(limit)).Offset(int64(offset)).ScanAndCount(ctx, &page.Items)
	page.Total = int(total)
	if err != nil {
		return page, err
	}
	return page, hidePosts(ctx, s.db, actor, page.Items)
}

func (s *Service) Get(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID, id string) (ScratchpadItem, error) {
	if err := authorize(ctx, s.db, actor, workspaceID); err != nil {
		return ScratchpadItem{}, err
	}
	item, err := load(ctx, s.db, workspaceID, id, false)
	return shown(ctx, s.db, actor, item, err)
}

func load(ctx context.Context, db bun.IDB, workspaceID, id string, lock bool) (ScratchpadItem, error) {
	q := items(db, workspaceID).Where("s.id = ?", id)
	if lock {
		q = q.For("NO KEY UPDATE")
	}
	var item ScratchpadItem
	err := q.Scan(ctx, &item)
	if errors.Is(err, sql.ErrNoRows) {
		return item, ErrNotFound
	}
	return item, err
}

func (s *Service) Create(ctx context.Context, actor workspaceaccess.ActorFacts, in ScratchpadInput) (ScratchpadItem, error) {
	if in.ExpectedRevision != 0 {
		return ScratchpadItem{}, ErrInvalid
	}
	return s.save(ctx, actor, uuid.NewString(), in)
}

func (s *Service) Update(ctx context.Context, actor workspaceaccess.ActorFacts, id string, in ScratchpadInput) (ScratchpadItem, error) {
	if in.ExpectedRevision < 1 || id == "" {
		return ScratchpadItem{}, ErrInvalid
	}
	return s.save(ctx, actor, id, in)
}

func (s *Service) write(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID string, fn func(context.Context, bun.Tx) error) error {
	return s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if err := authorize(ctx, tx, actor, workspaceID); err != nil {
			return err
		}
		return fn(ctx, tx)
	})
}

func (s *Service) save(ctx context.Context, actor workspaceaccess.ActorFacts, id string, in ScratchpadInput) (ScratchpadItem, error) {
	var item ScratchpadItem
	in.SourceURL = strings.TrimSpace(in.SourceURL)
	if err := in.validate(id); err != nil {
		return item, err
	}
	err := s.write(ctx, actor, in.WorkspaceID, func(ctx context.Context, tx bun.Tx) error {
		if in.ExpectedRevision > 0 {
			current, err := load(ctx, tx, in.WorkspaceID, id, true)
			if err != nil {
				return err
			}
			if current.Revision != in.ExpectedRevision {
				return ErrConflict
			}
		}
		if in.VoiceProfileID != "" {
			ok, err := tx.NewSelect().Table("voice_profiles").Where("workspace_id=? AND id=?", in.WorkspaceID, in.VoiceProfileID).Exists(ctx)
			if err != nil {
				return err
			}
			if !ok {
				return fmt.Errorf("%w: voice profile unavailable", ErrInvalid)
			}
		}
		var err error
		if in.ExpectedRevision == 0 {
			_, err = tx.ExecContext(ctx, `INSERT INTO scratchpad_items
    (id,workspace_id,text,source_url,source_author,source_excerpt,draft_text,planned_date,voice_profile_id)
    VALUES (?,?,?,?,?,?,?,NULLIF(?,'')::date,NULLIF(?,''))`,
				id, in.WorkspaceID, in.Text, in.SourceURL, in.SourceAuthor, in.SourceExcerpt, in.DraftText, in.PlannedDate, in.VoiceProfileID)
		} else {
			_, err = tx.ExecContext(ctx, `UPDATE scratchpad_items SET text=?,source_url=?,source_author=?,source_excerpt=?,
    draft_text=?,planned_date=NULLIF(?,'')::date,voice_profile_id=NULLIF(?,''),revision=revision+1,updated_at=CURRENT_TIMESTAMP
    WHERE workspace_id=? AND id=?`, in.Text, in.SourceURL, in.SourceAuthor, in.SourceExcerpt, in.DraftText, in.PlannedDate, in.VoiceProfileID, in.WorkspaceID, id)
		}
		if err != nil {
			return err
		}
		if err = replaceSources(ctx, tx, id, in); err != nil {
			return err
		}
		item, err = load(ctx, tx, in.WorkspaceID, id, false)
		return err
	})
	return shown(ctx, s.db, actor, item, err)
}

func replaceSources(ctx context.Context, tx bun.Tx, id string, in ScratchpadInput) error {
	for _, source := range []struct {
		table, column, target string
		ids                   []string
	}{
		{"scratchpad_media", "media_id", "media_attachments", in.MediaIDs},
		{"scratchpad_references", "reference_id", "scratchpad_items", in.ReferenceIDs},
	} {
		if in.ExpectedRevision > 0 {
			if _, err := tx.NewDelete().Table(source.table).Where("item_id=?", id).Exec(ctx); err != nil {
				return err
			}
		}
		if len(source.ids) == 0 {
			continue
		}
		// Preserve the supplied order and require every source to exist in this
		// Workspace. A partial match rolls back the entire edit.
		query := `INSERT INTO ? (workspace_id,item_id,?,position)
   SELECT t.workspace_id,?,t.id,links.position FROM ? AS t
   JOIN unnest(ARRAY[?]::text[]) WITH ORDINALITY AS links(id,position) ON t.id=links.id
   WHERE t.workspace_id=?`
		if source.table == "scratchpad_media" {
			query += " AND t.trashed_at IS NULL"
		}
		result, err := tx.ExecContext(ctx, query, bun.Ident(source.table), bun.Ident(source.column), id, bun.Ident(source.target), bun.List(source.ids), in.WorkspaceID)
		if err != nil {
			return err
		}
		n, err := result.RowsAffected()
		if err != nil {
			return err
		}
		if n != int64(len(source.ids)) {
			return fmt.Errorf("%w: source unavailable in this Workspace", ErrInvalid)
		}
	}
	return nil
}

func (s *Service) Delete(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID, id string, expectedRevision int) error {
	if expectedRevision < 1 {
		return ErrInvalid
	}
	return s.write(ctx, actor, workspaceID, func(ctx context.Context, tx bun.Tx) error {
		current, err := load(ctx, tx, workspaceID, id, true)
		if err != nil {
			return err
		}
		if current.Revision != expectedRevision {
			return ErrConflict
		}
		_, err = tx.NewDelete().Table("scratchpad_items").Where("id=? AND workspace_id=?", id, workspaceID).Exec(ctx)
		return err
	})
}

// GetMany reads one writing brief's saved and explicitly selected references
// together. Never silently omit an unavailable source from the brief.
func (s *Service) GetMany(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID string, ids []string) ([]ScratchpadItem, error) {
	if err := authorize(ctx, s.db, actor, workspaceID); err != nil {
		return nil, err
	}
	if len(ids) > 64 {
		return nil, ErrInvalid
	}
	if len(ids) == 0 {
		return []ScratchpadItem{}, nil
	}
	var result []ScratchpadItem
	err := items(s.db, workspaceID).
		Join("JOIN unnest(ARRAY[?]::text[]) WITH ORDINALITY AS selection(id,position) ON selection.id=s.id", bun.List(ids)).
		OrderExpr("selection.position").Scan(ctx, &result)
	if err != nil {
		return nil, err
	}
	if len(result) != len(ids) {
		return nil, ErrNotFound
	}
	return result, hidePosts(ctx, s.db, actor, result)
}
