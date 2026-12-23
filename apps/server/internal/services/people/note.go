package people

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/openpost/backend/internal/services/inboxchanges"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

// NoteLimit keeps a note to one line.
const NoteLimit = 280

// Note is one line the workspace wrote about a person.
type Note struct {
	Text      string    `json:"text"`
	Revision  int       `json:"revision" doc:"Send it back as expected_revision to change the note"`
	UpdatedBy string    `json:"updated_by,omitempty" doc:"Who wrote it last. Omitted when they left."`
	UpdatedAt time.Time `json:"updated_at"`
}

func notFound(err error) error {
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	return err
}

// SetNote writes, changes or, with an empty text, removes the note about a
// person. expected is the revision the writer saw, or zero when there was none.
func (s *Service) SetNote(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID, personID, text string, expected int) (*Note, error) {
	text = strings.Join(strings.Fields(text), " ")
	if utf8.RuneCountInString(text) > NoteLimit || expected < 0 {
		return nil, ErrInvalid
	}
	if err := authorize(ctx, s.db, actor, workspaceID, workspaceaccess.LevelEdit); err != nil {
		return nil, err
	}
	who, err := parseKey(personID)
	if err != nil {
		return nil, err
	}
	var saved *Note
	err = s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if err := organizationguard.LockWorkspace(ctx, tx, workspaceID); err != nil {
			return err
		}
		if err := authorize(ctx, tx, actor, workspaceID, workspaceaccess.LevelEdit); err != nil {
			return err
		}
		var written bool
		if err := tx.NewRaw(`SELECT EXISTS (SELECT 1 FROM engagement_items AS e WHERE `+itemOf+`)
				OR EXISTS (SELECT 1 FROM conversations AS c WHERE `+conversationOf+`)
			FROM (SELECT ?1::text AS platform, ?2::text AS scope, ?3::text AS remote_id) AS p`,
			workspaceID, who.Platform, who.Scope, who.RemoteID).Scan(ctx, &written); err != nil {
			return err
		}
		if !written {
			return ErrNotFound
		}
		var err error
		if saved, err = s.writeNote(ctx, tx, actor.UserID, workspaceID, who, text, expected); err != nil {
			return err
		}
		return inboxchanges.Append(ctx, tx, workspaceID, inboxchanges.Change{Kind: "engagement"})
	})
	return saved, err
}

func (s *Service) writeNote(ctx context.Context, tx bun.Tx, userID, workspaceID string, who identity, text string, expected int) (*Note, error) {
	const match = "workspace_id = ? AND platform = ? AND network_scope = ? AND remote_id = ?"
	key := []any{workspaceID, who.Platform, who.Scope, who.RemoteID}
	var current int
	err := tx.NewSelect().Table("person_notes").Column("revision").Where(match, key...).For("UPDATE").Scan(ctx, &current)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	if current != expected {
		return nil, ErrConflict
	}
	if text == "" {
		_, err := tx.NewDelete().Table("person_notes").Where(match, key...).Exec(ctx)
		return nil, err
	}
	note := &Note{Text: text, Revision: current + 1, UpdatedAt: s.now().UTC().Truncate(time.Microsecond)}
	_, err = tx.NewRaw(`INSERT INTO person_notes (workspace_id, platform, network_scope, remote_id, body, revision, updated_by_user_id, created_at, updated_at)
		VALUES (?0, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)
		ON CONFLICT (workspace_id, platform, network_scope, remote_id) DO UPDATE
		SET body = EXCLUDED.body, revision = EXCLUDED.revision, updated_by_user_id = EXCLUDED.updated_by_user_id, updated_at = EXCLUDED.updated_at`,
		workspaceID, who.Platform, who.Scope, who.RemoteID, text, note.Revision, userID, note.UpdatedAt).Exec(ctx)
	if err != nil {
		return nil, err
	}
	err = tx.NewSelect().Table("users").Column("display_name").Where("id = ?", userID).Scan(ctx, &note.UpdatedBy)
	return note, err
}
