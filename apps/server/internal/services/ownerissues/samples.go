package ownerissues

import (
	"context"
	"crypto/sha256"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/uptrace/bun"
)

const stablePattern = `^v{0,1}[0-9]+[.][0-9]+[.][0-9]+$`

// sampleSources never meet: "diagnostic" is what a server observed, and
// "browser" what a person's browser reported.
var sampleSources = []string{"diagnostic", "browser"}

var stableRelease = regexp.MustCompile(stablePattern)

// Non-release builds only match their exact version. A self-reported version
// newer than the receiver must never mute failures on official releases.
func releaseNumbers(version string) string {
	if stableRelease.MatchString(version) {
		return strings.TrimPrefix(version, "v")
	}
	return ""
}

// RecordSample merges cumulative reports even after a receiver restart or a
// delayed summary from an older window. It returns whether to alert the owner.
// Never retain a raw installation ID.
func RecordSample(ctx context.Context, db bun.IDB, in Input, installation string, received time.Time) (bool, error) {
	if !slices.Contains(sampleSources, in.Source) || installation == "" || in.FirstSeen.IsZero() {
		return false, ErrInvalid
	}
	if err := in.normalize(); err != nil {
		return false, err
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
	var notify bool
	err := db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if in.LegacyDedupeKey != "" {
			// Previous receivers did not distinguish 500 from e.g. 503. Retain
			// notes and resolution on the original thread across the upgrade.
			if _, err := tx.ExecContext(ctx, `UPDATE owner_issues SET dedupe_key=?,summary=?
                WHERE source=? AND dedupe_key=?
                AND (summary NOT LIKE '% · HTTP %' OR summary=?) AND NOT EXISTS
                (SELECT 1 FROM owner_issues WHERE source=? AND dedupe_key=?)`,
				in.DedupeKey, in.Summary, in.Source, in.LegacyDedupeKey, in.Summary, in.Source, in.DedupeKey); err != nil {
				return err
			}
		}
		// Lock the group before inspecting any windows, including on first insert.
		var id string
		if err := tx.NewRaw(`
            INSERT INTO owner_issues AS i
              (source,dedupe_key,title,summary,category,version,priority,source_priority,state,occurrences,first_seen,last_seen)
            VALUES (?,?,?,?,?,?,?,?,?,0,?,?)
            ON CONFLICT (source,dedupe_key) DO UPDATE SET
              first_seen = LEAST(i.first_seen,excluded.first_seen),
              last_seen = GREATEST(i.last_seen,excluded.last_seen)
            RETURNING id`, in.Source, in.DedupeKey, in.Title, in.Summary, in.Category, in.Version, in.Priority, in.Priority, in.State, in.FirstSeen, in.LastSeen).Scan(ctx, &id); err != nil {
			return err
		}
		var knownInstall, covered bool
		var previous int
		if err := tx.NewRaw(`
            SELECT EXISTS (SELECT 1 FROM owner_issue_samples WHERE issue_id=? AND installation=?),
                   EXISTS (SELECT 1 FROM owner_issue_samples WHERE issue_id=? AND resolved AND
                      (version=? OR CASE WHEN version ~ ? THEN
                          string_to_array(ltrim(version,'v'),'.')::numeric[] BETWEEN
                          string_to_array(nullif(?,''),'.')::numeric[] AND
                          string_to_array(nullif(?,''),'.')::numeric[]
                        ELSE false END)),
                   COALESCE((SELECT occurrences FROM owner_issue_samples
                     WHERE issue_id=? AND installation=? AND version=? AND window_key=?),0)`,
			id, digest, id, in.Version, stablePattern, releaseNumbers(in.Version), releaseNumbers(in.ReceiverVersion), id, digest, in.Version, window).Scan(ctx, &knownInstall, &covered, &previous); err != nil {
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
		// A second installation running the same or older release is still
		// evidence for the existing fix, not a regression. Isolated provider
		// incidents only warrant action when they cluster across installations.
		reopen := !covered && in.Version != ""
		if in.State == "resolved" {
			// A resolved outage can recur. Only count fresh observations since
			// the owner's decision, never the three reports they just closed.
			covered = false
			if err := tx.NewRaw(`SELECT count(DISTINCT installation)>=3
                FROM owner_issue_samples WHERE issue_id=? AND last_seen>
                  GREATEST(?,(SELECT max(created_at) FROM owner_issue_notes WHERE issue_id=? AND state='resolved'))`,
				id, received.Add(-time.Hour), id).Scan(ctx, &reopen); err != nil {
				return err
			}
		}
		return tx.NewRaw(`
            UPDATE owner_issues SET occurrences=occurrences+?,
              impact=impact+CASE WHEN ? THEN 0 ELSE 1 END,
              state=CASE WHEN state='resolved' AND ? THEN 'open' ELSE state END,
              version=CASE WHEN NOT ? AND (last_seen<=? OR state='resolved' AND ?) THEN ? ELSE version END,
              updated_at=now() WHERE id=?
            RETURNING state='open' AND NOT ?`, max(0, count-previous), knownInstall, reopen, covered, in.LastSeen, reopen, in.Version, id, covered).Scan(ctx, &notify)
	})
	return notify, err
}
