package ownerissues

import (
	"context"
	"time"

	"github.com/uptrace/bun"
)

const (
	// UnverifiedNetworks is how many separate networks must report the same
	// failure within one UTC day before the owner sees it.
	UnverifiedNetworks = 3
	// unverifiedPerDay caps new unverified issues, and so their alerts.
	unverifiedPerDay = 5
)

// Evidence is what is kept about the sender of an unverified report.
type Evidence struct {
	// Network is a keyed hash of the sender's network, under a key that
	// changes with Day, the UTC day of Received. Never pass an address.
	Network  string
	Day      string
	Received time.Time
}

// RecordUnverified stores a report whose sender nobody can prove, and returns
// whether to tell the owner about it. It reads and writes only rows of its own
// source, so it cannot change an issue that came from anywhere else. A failure
// becomes an issue once UnverifiedNetworks networks reported it on the same
// day. After that, reports only count: the owner alone changes its state.
func RecordUnverified(ctx context.Context, db bun.IDB, in Input, evidence Evidence) (announce bool, err error) {
	if evidence.Network == "" || evidence.Day == "" || evidence.Received.IsZero() {
		return false, ErrInvalid
	}
	// Failures a healthy installation expects start resolved on the first-party
	// side and count only when they cluster within an hour. Keep that here.
	window := 24 * time.Hour
	if in.State == "resolved" {
		window = time.Hour
	}
	in.Source, in.State = "unverified", "open"
	in.FirstSeen, in.LastSeen = evidence.Received, evidence.Received
	if in.Priority != "low" {
		in.Priority = "normal"
	}
	if err := in.normalize(); err != nil {
		return false, err
	}
	err = db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		// One at a time, so that the daily cap and the single issue hold.
		if _, err := tx.ExecContext(ctx, "SELECT pg_advisory_xact_lock(hashtextextended('openpost.unverified_reports',0))"); err != nil {
			return err
		}
		networks, today, err := countEvidence(ctx, tx, in.DedupeKey, evidence, window)
		if err != nil {
			return err
		}
		known, err := tx.ExecContext(ctx, `
            UPDATE owner_issues SET occurrences=occurrences+1, impact=GREATEST(impact,?),
              last_seen=GREATEST(last_seen,?), updated_at=now()
            WHERE source='unverified' AND dedupe_key=?`, networks, evidence.Received, in.DedupeKey)
		if err != nil {
			return err
		}
		if rows, err := known.RowsAffected(); err != nil || rows > 0 {
			return err
		}
		if networks < UnverifiedNetworks || today >= unverifiedPerDay {
			return nil
		}
		in.Occurrences, in.Impact = networks, networks
		_, err = Upsert(ctx, tx, in)
		announce = err == nil
		return err
	})
	return announce && err == nil, err
}

// countEvidence adds the sender's network to the failure. It returns how many
// networks reported the failure within window, and how many unverified issues
// were opened that day.
func countEvidence(ctx context.Context, tx bun.Tx, key string, evidence Evidence, window time.Duration) (networks, today int, err error) {
	if _, err := tx.ExecContext(ctx, `
        INSERT INTO unverified_reports (day,dedupe_key,network,seen_at) VALUES (?,?,?,?)
        ON CONFLICT (day,dedupe_key,network) DO UPDATE SET seen_at=excluded.seen_at`,
		evidence.Day, key, evidence.Network, evidence.Received); err != nil {
		return 0, 0, err
	}
	// Only rows of this day compare: another day used another key, and a
	// network that reports on both would count twice.
	err = tx.NewRaw(`
        SELECT (SELECT count(*) FROM unverified_reports WHERE day=? AND dedupe_key=? AND seen_at>?),
               (SELECT count(*) FROM owner_issues WHERE source='unverified' AND first_seen>=?::date::timestamp AT TIME ZONE 'UTC')`,
		evidence.Day, key, evidence.Received.Add(-window), evidence.Day).Scan(ctx, &networks, &today)
	return networks, today, err
}
