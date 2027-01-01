// Package ownerissues keeps operator triage separate from upstream reports.
package ownerissues

import (
	"context"
	"errors"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/uptrace/bun"
)

type Input struct {
	Source, DedupeKey, Title, Summary, ExternalURL string
	Priority, State, Version, UserID, Category     string
	Occurrences, Impact                            int
	FirstSeen, LastSeen                            time.Time
	Resurfaced                                     bool
	// LegacyDedupeKey lets the first status-specific HTTP sample adopt its existing thread.
	LegacyDedupeKey string
	// ReceiverVersion is trusted local build metadata, never a sender claim.
	ReceiverVersion string
}

var ErrInvalid = errors.New("invalid issue")

var (
	secret  = regexp.MustCompile(`(?i)(?:bearer\s+|(?:authorization|token|password|secret|cookie|api[_-]?key)\s*[:=]\s*(?:bearer\s+)?)[^\s,;]+`)
	private = regexp.MustCompile(`(?i)https?://\S+|\S+@\S+|/(?:Users|home|var|private|tmp)/\S+`)
)

func clean(s string, limit int) string {
	s = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) && r != '\n' && r != '\t' {
			return -1
		}
		return r
	}, s)
	s = secret.ReplaceAllString(s, "[redacted]")
	r := []rune(strings.TrimSpace(s))
	return string(r[:min(limit, len(r))])
}

func (in *Input) normalize() error {
	if !slices.Contains([]string{"github", "posthog", "diagnostic", "browser", "unverified", "feedback", "manual", "cloud"}, in.Source) ||
		strings.TrimSpace(in.DedupeKey) == "" || len(in.DedupeKey) > 256 || strings.ContainsRune(in.DedupeKey, 0) ||
		in.Occurrences < 0 || in.Impact < 0 {
		return ErrInvalid
	}
	if err := in.normalizeContent(); err != nil {
		return err
	}
	if in.Priority == "" {
		in.Priority = "normal"
	}
	if in.State == "" {
		in.State = "open"
	}
	if !validTriage(in.Priority, in.State) {
		return ErrInvalid
	}
	if in.LastSeen.IsZero() {
		in.LastSeen = time.Now().UTC()
	}
	if in.FirstSeen.IsZero() {
		in.FirstSeen = in.LastSeen
	}
	if in.FirstSeen.After(in.LastSeen) {
		return ErrInvalid
	}
	return nil
}

func validTriage(priority, state string) bool {
	return slices.Contains([]string{"urgent", "high", "normal", "low"}, priority) &&
		slices.Contains([]string{"open", "acknowledged", "watching", "resolved"}, state)
}

// Upsert accepts cumulative snapshots. Older snapshots can fill in earlier
// observations, but cannot roll back current metadata or operator decisions.
func Upsert(ctx context.Context, db bun.IDB, in Input) (string, error) {
	hasLastSeen := !in.LastSeen.IsZero()
	if err := in.normalize(); err != nil {
		return "", err
	}
	var id string
	err := db.NewRaw(`
        INSERT INTO owner_issues AS i
          (source,dedupe_key,title,summary,external_url,category,version,user_id,priority,source_priority,state,occurrences,impact,first_seen,last_seen)
        VALUES (?,?,?,?,?,?,?,NULLIF(?,''),?,?,?,?,?,?,?)
        ON CONFLICT (source,dedupe_key) DO UPDATE SET
          first_seen = LEAST(i.first_seen, excluded.first_seen),
          last_seen = CASE WHEN ? THEN GREATEST(i.last_seen, excluded.last_seen) ELSE i.last_seen END,
          occurrences = GREATEST(i.occurrences, excluded.occurrences),
          impact = GREATEST(i.impact, excluded.impact),
          title = CASE WHEN excluded.last_seen >= i.last_seen THEN excluded.title ELSE i.title END,
          summary = CASE WHEN excluded.last_seen >= i.last_seen THEN excluded.summary ELSE i.summary END,
          external_url = CASE WHEN excluded.last_seen >= i.last_seen THEN excluded.external_url ELSE i.external_url END,
          category = CASE WHEN excluded.last_seen >= i.last_seen THEN excluded.category ELSE i.category END,
          version = CASE WHEN excluded.last_seen >= i.last_seen THEN excluded.version ELSE i.version END,
          source_priority = CASE WHEN excluded.last_seen < i.last_seen THEN i.source_priority ELSE excluded.priority END,
          priority = CASE WHEN i.priority_override OR excluded.last_seen < i.last_seen OR i.source_priority=excluded.priority THEN i.priority ELSE excluded.priority END,
          state = CASE
            WHEN i.state='resolved' AND ((? AND excluded.last_seen > i.last_seen) OR excluded.impact > i.impact OR
              (excluded.last_seen > i.last_seen AND excluded.version <> '' AND excluded.version <> i.version)) THEN 'open'
            WHEN i.state_override OR excluded.last_seen < i.last_seen THEN i.state
            ELSE excluded.state END,
          updated_at = now()
        RETURNING id`, in.Source, in.DedupeKey, in.Title, in.Summary, in.ExternalURL, in.Category, in.Version, in.UserID,
		in.Priority, in.Priority, in.State, max(1, in.Occurrences), in.Impact, in.FirstSeen, in.LastSeen, hasLastSeen, in.Resurfaced).Scan(ctx, &id)
	return id, err
}

func (in *Input) normalizeContent() error {
	if in.Source != "feedback" && in.Source != "manual" {
		in.Title = private.ReplaceAllString(in.Title, "[redacted]")
		in.Summary = private.ReplaceAllString(in.Summary, "[redacted]")
	}
	in.Title = strings.Join(strings.Fields(clean(in.Title, 240)), " ")
	in.Summary = clean(in.Summary, 4000)
	in.Category = clean(private.ReplaceAllString(in.Category, ""), 64)
	in.Version = clean(private.ReplaceAllString(in.Version, ""), 128)
	if in.Title == "" {
		return ErrInvalid
	}
	if in.ExternalURL != "" {
		u, err := url.Parse(in.ExternalURL)
		if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || len(in.ExternalURL) > 2048 {
			return ErrInvalid
		}
		u.RawQuery, u.Fragment, u.ForceQuery = "", "", false
		in.ExternalURL = u.String()
	}
	return nil
}
