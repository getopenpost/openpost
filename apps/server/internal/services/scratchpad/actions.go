package scratchpad

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sort"
	"strings"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/externalapps"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

func (s *Service) Plan(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID string, changes []ScratchpadPlanChange) (Page, error) {
	if len(changes) < 1 || len(changes) > 100 {
		return Page{}, ErrInvalid
	}
	order := make(map[string]int, len(changes))
	ids := make([]string, len(changes))
	for i, change := range changes {
		_, dup := order[change.ID]
		if change.ID == "" || dup || change.ExpectedRevision < 1 || !validDate(change.PlannedDate) {
			return Page{}, ErrInvalid
		}
		ids[i] = change.ID
		order[change.ID] = i
	}
	// Lock in stable order so overlapping plans cannot deadlock. Return items
	// in request order, including their new revisions for undo.
	sort.Strings(ids)
	page := Page{Items: make([]ScratchpadItem, len(ids)), Total: len(ids)}
	err := s.write(ctx, actor, workspaceID, func(ctx context.Context, tx bun.Tx) error {
		for _, id := range ids {
			index := order[id]
			change := changes[index]
			item, err := load(ctx, tx, workspaceID, id, true)
			if err != nil {
				return err
			}
			if item.Revision != change.ExpectedRevision {
				return ErrConflict
			}
			if item.PlannedDate != change.PlannedDate {
				err = tx.NewRaw(`UPDATE scratchpad_items SET planned_date=NULLIF(?,'')::date,revision=revision+1,updated_at=CURRENT_TIMESTAMP
     WHERE workspace_id=? AND id=? RETURNING revision,updated_at`, change.PlannedDate, workspaceID, id).Scan(ctx, &item.Revision, &item.UpdatedAt)
				if err != nil {
					return err
				}
				item.PlannedDate = change.PlannedDate
			}
			page.Items[index] = item
		}
		return nil
	})
	if err != nil {
		return Page{}, err
	}
	return page, hidePosts(ctx, s.db, actor, page.Items)
}

// Draft serializes the handoff with edits. The writer sees only approved copy
// and runs in this same transaction. A lost response can safely be replayed.
func (s *Service) Draft(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID, id string, expectedRevision int, create func(context.Context, bun.Tx, string) (string, error)) (ScratchpadItem, error) {
	var item ScratchpadItem
	if expectedRevision < 1 {
		return item, ErrInvalid
	}
	err := s.write(ctx, actor, workspaceID, func(ctx context.Context, tx bun.Tx) error {
		var err error
		item, err = load(ctx, tx, workspaceID, id, true)
		if err != nil {
			return err
		}
		if item.PublicationID != "" && (item.Revision == expectedRevision || item.Revision == expectedRevision+1) {
			return nil
		}
		if item.Revision != expectedRevision {
			return ErrConflict
		}
		if strings.TrimSpace(item.DraftText) == "" {
			return fmt.Errorf("%w: write draft text before creating a post", ErrInvalid)
		}
		item.PublicationID, err = create(ctx, tx, item.DraftText)
		if err != nil {
			return err
		}
		return tx.NewRaw(`UPDATE scratchpad_items SET publication_id=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP
    WHERE workspace_id=? AND id=? RETURNING revision,updated_at`, item.PublicationID, workspaceID, id).Scan(ctx, &item.Revision, &item.UpdatedAt)
	})
	if err != nil {
		return ScratchpadItem{}, err
	}
	return shown(ctx, s.db, actor, item, nil)
}

type DraftLink struct {
	RequireUnlinked  bool
	PublicationID    string
	ItemID           string
	ExpectedRevision int
	PlannedDate      string
}

func (link DraftLink) valid() bool {
	if link.PublicationID == "" || !validDate(link.PlannedDate) {
		return false
	}
	if link.ItemID == "" {
		return link.ExpectedRevision == 0
	}
	return !link.RequireUnlinked && link.ExpectedRevision > 0 && link.PlannedDate == ""
}

// LinkDraft records a tentative date for a draft that already exists. The
// publication retains its authorship, schedule and revision. A second request
// never overwrites a plan changed by another editor.
func (s *Service) LinkDraft(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID string, link DraftLink) (ScratchpadItem, error) {
	var item ScratchpadItem
	if !link.valid() {
		return item, ErrInvalid
	}
	err := s.write(ctx, actor, workspaceID, func(ctx context.Context, tx bun.Tx) error {
		var id string
		err := tx.NewSelect().Table("publications").Column("id").
			Where("id=? AND workspace_id=? AND status=?", link.PublicationID, workspaceID, models.PublicationStatusDraft).
			For("NO KEY UPDATE").Scan(ctx, &id)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if err := externalapps.RequirePost(ctx, tx, actor, id); err != nil {
			return err
		}
		if link.ItemID != "" {
			item, err = attachDraft(ctx, tx, workspaceID, link)
			return err
		}
		result, err := tx.ExecContext(ctx, `INSERT INTO scratchpad_items
    (id,workspace_id,publication_id,planned_date,text,source_url,source_author,source_excerpt,draft_text)
    VALUES (?,?,?,NULLIF(?,'')::date,'','','','','') ON CONFLICT (publication_id) DO NOTHING`,
			uuid.NewString(), workspaceID, id, link.PlannedDate)
		if err != nil {
			return err
		}
		if link.RequireUnlinked {
			inserted, err := result.RowsAffected()
			if err != nil {
				return err
			}
			if inserted == 0 {
				return ErrConflict
			}
		}
		return items(tx, workspaceID).Where("s.publication_id=?", id).Scan(ctx, &item)
	})
	return shown(ctx, s.db, actor, item, err)
}

// The caller holds the publication lock. An alternative selected from the
// builder belongs on its original note and must preserve any tentative date.
func attachDraft(ctx context.Context, tx bun.Tx, workspaceID string, link DraftLink) (ScratchpadItem, error) {
	item, err := load(ctx, tx, workspaceID, link.ItemID, true)
	if err != nil || item.PublicationID == link.PublicationID {
		return item, err
	}
	if item.PublicationID != "" || item.Revision != link.ExpectedRevision {
		return item, ErrConflict
	}
	used, err := tx.NewSelect().Table("scratchpad_items").Where("publication_id=?", link.PublicationID).Exists(ctx)
	if err != nil {
		return item, err
	}
	if used {
		return item, ErrConflict
	}
	item.PublicationID = link.PublicationID
	err = tx.NewRaw(`UPDATE scratchpad_items SET publication_id=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP
    WHERE workspace_id=? AND id=? RETURNING revision,updated_at`, item.PublicationID, workspaceID, item.ID).Scan(ctx, &item.Revision, &item.UpdatedAt)
	return item, err
}
