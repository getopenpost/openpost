package ownerissues

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/weblink"
	"github.com/uptrace/bun"
)

type OwnerIssue struct {
	ID               string       `json:"id"`
	Source           string       `json:"source"`
	Title            string       `json:"title"`
	Summary          string       `json:"summary"`
	Category         string       `json:"category"`
	Version          string       `json:"version"`
	ExternalURL      weblink.Link `json:"external_url"`
	UserID           string       `json:"user_id"`
	UserName         string       `json:"user_name"`
	Priority         string       `json:"priority"`
	PriorityOverride bool         `json:"priority_override,omitempty"`
	PriorityReason   string       `json:"priority_reason,omitempty"`
	State            string       `json:"state"`
	Occurrences      int          `json:"occurrences"`
	Impact           int          `json:"impact"`
	FirstSeen        time.Time    `json:"first_seen"`
	LastSeen         time.Time    `json:"last_seen"`
}

type OwnerIssueNote struct {
	ID         int64     `json:"id"`
	OperatorID string    `json:"operator_id"`
	Body       string    `json:"body"`
	State      string    `json:"state"`
	Priority   string    `json:"priority"`
	CreatedAt  time.Time `json:"created_at"`
}

type OwnerIssueVersion struct {
	Version     string `json:"version"`
	Impact      int    `json:"impact"`
	Occurrences int    `json:"occurrences"`
}

type OwnerIssueDetail struct {
	Issue    OwnerIssue          `json:"issue"`
	Notes    []OwnerIssueNote    `json:"notes"`
	Versions []OwnerIssueVersion `json:"versions"`
}

type Filter struct {
	Feedback                                bool
	Source, State, Priority, UserID, Search string
	Offset                                  int
}

// chosenPriority tells whether the owner set the priority. Issues of some sources
// always have a fixed one in the database, whoever set it.
const chosenPriority = `(i.priority_override AND (i.source NOT IN ('browser','unverified') OR i.priority<>i.source_priority))`

func issues(db bun.IDB) *bun.SelectQuery {
	return db.NewSelect().TableExpr("owner_issues AS i").
		ColumnExpr("i.id,i.source,i.title,i.summary,i.category,i.version,i.external_url,i.user_id,i.priority,i.state,i.occurrences,i.impact,i.first_seen,i.last_seen").
		ColumnExpr("COALESCE(NULLIF(u.display_name,''),u.username,'') AS user_name").
		ColumnExpr(chosenPriority + " AS priority_override, coalesce(r.reason,'') AS priority_reason").
		Join("LEFT JOIN users u ON u.id = i.user_id").
		Join("LEFT JOIN owner_ai_reviews r ON r.issue_id=i.id AND NOT i.priority_override AND i.priority=r.priority AND r.signal=" + reviewSignal)
}

const PageSize = 40

func List(ctx context.Context, db bun.IDB, f Filter) ([]OwnerIssue, bool, error) {
	q := issues(db).Where("(i.source = 'feedback') = ?", f.Feedback)
	if f.Source != "" {
		q = q.Where("i.source = ?", f.Source)
	}
	if f.UserID != "" {
		q = q.Where("i.user_id = ?", f.UserID)
	}
	if f.Priority != "" {
		q = q.Where("i.priority = ?", f.Priority)
	}
	switch f.State {
	case "active":
		q = q.Where("i.state <> 'resolved'")
	case "":
	default:
		q = q.Where("i.state = ?", f.State)
	}
	if term := strings.TrimSpace(f.Search); term != "" {
		q = q.Where("strpos(lower(concat_ws(' ',i.title,i.summary,i.category,i.version)),lower(?))>0", term)
	}
	list := []OwnerIssue{}
	err := q.OrderExpr("i.state='resolved', CASE i.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, i.last_seen DESC, i.id").
		Limit(PageSize+1).Offset(int64(f.Offset)).Scan(ctx, &list)
	return list[:min(len(list), PageSize)], len(list) > PageSize, err
}

func Get(ctx context.Context, db bun.IDB, id string) (OwnerIssueDetail, error) {
	var d OwnerIssueDetail
	if err := issues(db).Where("i.id = ?", id).Scan(ctx, &d.Issue); err != nil {
		return d, err
	}
	if err := db.NewSelect().Table("owner_issue_notes").Column("id", "operator_id", "body", "priority", "state", "created_at").
		Where("issue_id = ?", id).Order("id DESC").Limit(100).Scan(ctx, &d.Notes); err != nil {
		return d, err
	}
	if d.Issue.Source == "diagnostic" || d.Issue.Source == "browser" {
		err := db.NewSelect().Table("owner_issue_samples").Column("version").
			ColumnExpr("count(DISTINCT installation) AS impact, sum(occurrences) AS occurrences").
			Where("issue_id = ?", id).Group("version").OrderExpr("max(last_seen) DESC, version").Limit(50).Scan(ctx, &d.Versions)
		if err != nil {
			return d, err
		}
	}
	return d, nil
}

func Create(ctx context.Context, db bun.IDB, operator string, in Input) (string, error) {
	if in.Source == "feedback" {
		in.Category = "manual"
	} else {
		in.Source = "manual"
	}
	in.DedupeKey = uuid.NewString()
	if in.UserID != "" {
		in.Impact = 1
	}
	var id string
	err := db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if in.UserID != "" {
			var user string
			if err := tx.NewRaw("SELECT id FROM users WHERE id=? FOR KEY SHARE", in.UserID).Scan(ctx, &user); err != nil {
				return err
			}
		}
		var err error
		id, err = Upsert(ctx, tx, in)
		if err != nil {
			return err
		}
		if in.Priority != "" {
			if _, err := tx.ExecContext(ctx, "UPDATE owner_issues SET priority_override=true,source_priority='normal' WHERE id=?", id); err != nil {
				return err
			}
		}
		return record(ctx, tx, id, operator, "")
	})
	return id, err
}

type OwnerIssueChange struct {
	Priority string `json:"priority,omitempty" enum:"urgent,high,normal,low,automatic"`
	State    string `json:"state,omitempty" enum:"open,acknowledged,watching,resolved"`
	Note     string `json:"note,omitempty" maxLength:"4000"`
}

// Only the fields the operator edited become overrides. A private note alone
// must not pin the upstream state, or overwrite a concurrent change.
func Triage(ctx context.Context, db bun.IDB, id, operator string, c OwnerIssueChange) error {
	note := clean(c.Note, 4000)
	if c.Priority == "" && c.State == "" && note == "" {
		return ErrInvalid
	}
	return db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		var state, priority string
		if err := tx.NewRaw("SELECT state,priority FROM owner_issues WHERE id=? FOR UPDATE", id).Scan(ctx, &state, &priority); err != nil {
			return err
		}
		if c.State != "" {
			state = c.State
		}
		if c.Priority == "automatic" {
			// Reuse a current assessment immediately. If none exists, show the
			// source priority until the next sweep has reviewed the issue.
			if err := tx.NewRaw(`SELECT CASE
              WHEN i.source_priority='urgent' OR (i.source_priority='high' AND r.priority<>'urgent') THEN i.source_priority
              ELSE coalesce(nullif(r.priority,''),i.source_priority) END
              FROM owner_issues i LEFT JOIN owner_ai_reviews r ON r.issue_id=i.id AND r.signal=`+reviewSignal+`
              WHERE i.id=?`, id).Scan(ctx, &priority); err != nil {
				return err
			}
		} else if c.Priority != "" {
			priority = c.Priority
		}
		if !validTriage(priority, state) {
			return ErrInvalid
		}
		if _, err := tx.ExecContext(ctx, `
            UPDATE owner_issues SET state=?,priority=?,updated_at=now(),
              state_override=state_override OR ?,priority_override=(priority_override OR ?) AND NOT ?
            WHERE id=?`, state, priority, c.State != "", c.Priority != "", c.Priority == "automatic", id); err != nil {
			return err
		}
		// An explicit reopen undoes a resolution. Automatic regressions keep
		// older releases muted even while the new failure is being investigated.
		if c.State == "resolved" || c.State == "open" {
			if _, err := tx.ExecContext(ctx, "UPDATE owner_issue_samples SET resolved=? WHERE issue_id=? AND resolved<>?", c.State == "resolved", id, c.State == "resolved"); err != nil {
				return err
			}
		}
		return record(ctx, tx, id, operator, note)
	})
}

func record(ctx context.Context, tx bun.Tx, id, operator, note string) error {
	if operator == "" {
		return ErrInvalid
	}
	res, err := tx.ExecContext(ctx, `
        INSERT INTO owner_issue_notes (issue_id,operator_id,body,priority,state)
        SELECT id,?,?,priority,state FROM owner_issues WHERE id=?`, operator, note, id)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err == nil && n == 0 {
		return sql.ErrNoRows
	}
	return err
}

// GitHubStatus reflects only complete syncs. A failed page never advances the
// last successful timestamp, even when earlier pages were already committed.
func GitHubStatus(ctx context.Context, db bun.IDB) (*time.Time, bool, error) {
	var synced *time.Time
	var unavailable bool
	err := db.NewRaw("SELECT synced_at, retry_at IS NOT NULL FROM owner_github_sync").Scan(ctx, &synced, &unavailable)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, false, nil
	}
	return synced, unavailable, err
}
