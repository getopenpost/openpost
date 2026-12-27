package ownerissues

import (
	"context"
	"crypto/sha256"
	"fmt"
	"time"

	"github.com/uptrace/bun"
)

// RecordSample merges cumulative reports even after a receiver restart or a
// delayed summary from an older window. Never retain a raw installation ID.
func RecordSample(ctx context.Context, db bun.IDB, in Input, installation string, received time.Time) error {
	if in.Source != "diagnostic" || installation == "" || in.FirstSeen.IsZero() {
		return ErrInvalid
	}
	if err := in.normalize(); err != nil {
		return err
	}
	digest := fmt.Sprintf("%x", sha256.Sum256([]byte(installation)))
	window := in.FirstSeen.UTC().Format(time.RFC3339Nano)
	// Group on original window identity even when the sender clock runs ahead.
	if in.LastSeen.After(received) {
		in.LastSeen = received
	}
	if in.FirstSeen.After(received) {
		in.FirstSeen = received
	}
	return db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		// Lock the group before inspecting any windows, including on first insert.
		var id string
		if err := tx.NewRaw(`
            INSERT INTO owner_issues AS i
              (source,dedupe_key,title,summary,category,version,priority,source_priority,occurrences,first_seen,last_seen)
            VALUES ('diagnostic',?,?,?,?,?,?,?,0,?,?)
            ON CONFLICT (source,dedupe_key) DO UPDATE SET
              first_seen = LEAST(i.first_seen,excluded.first_seen),
              last_seen = GREATEST(i.last_seen,excluded.last_seen),
              version = CASE WHEN excluded.last_seen >= i.last_seen THEN excluded.version ELSE i.version END
            RETURNING id`, in.DedupeKey, in.Title, in.Summary, in.Category, in.Version, in.Priority, in.Priority, in.FirstSeen, in.LastSeen).Scan(ctx, &id); err != nil {
			return err
		}
		var knownInstall, knownVersion bool
		var previous int
		if err := tx.NewRaw(`
            SELECT EXISTS (SELECT 1 FROM owner_issue_samples WHERE issue_id=? AND installation=?),
                   EXISTS (SELECT 1 FROM owner_issue_samples WHERE issue_id=? AND version=?),
                   COALESCE((SELECT occurrences FROM owner_issue_samples
                     WHERE issue_id=? AND installation=? AND version=? AND window_key=?),0)`,
			id, digest, id, in.Version, id, digest, in.Version, window).Scan(ctx, &knownInstall, &knownVersion, &previous); err != nil {
			return err
		}
		count := max(1, in.Occurrences)
		if _, err := tx.ExecContext(ctx, `
            INSERT INTO owner_issue_samples AS s
              (issue_id,installation,version,window_key,occurrences,first_seen,last_seen)
            VALUES (?,?,?,?,?,?,?)
            ON CONFLICT (issue_id,installation,version,window_key) DO UPDATE SET
              occurrences=GREATEST(s.occurrences,excluded.occurrences),
              last_seen=GREATEST(s.last_seen,excluded.last_seen)`, id, digest, in.Version, window, count, in.FirstSeen, in.LastSeen); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `
            UPDATE owner_issues SET occurrences=occurrences+?,
              impact=impact+CASE WHEN ? THEN 0 ELSE 1 END,
              state=CASE WHEN state='resolved' AND ? THEN 'open' ELSE state END,
              updated_at=now() WHERE id=?`, max(0, count-previous), knownInstall, !knownInstall || (!knownVersion && in.Version != ""), id)
		return err
	})
}
