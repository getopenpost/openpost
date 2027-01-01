package ownerissues

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/openpost/backend/internal/bounded"
	"github.com/uptrace/bun"
)

type githubReport struct {
	Number       int
	Title, State string
	PullRequest  *struct{} `json:"pull_request"`
	Updated      time.Time `json:"updated_at"`
	Created      time.Time `json:"created_at"`
	Labels       []struct{ Name string }
}

func githubPriority(r githubReport) string {
	rank := "normal"
	for _, label := range r.Labels {
		switch strings.ToLower(label.Name) {
		case "priority: critical", "critical", "p0", "priority: p0", "security":
			return "urgent"
		case "priority: high", "p1", "priority: p1", "regression":
			rank = "high"
		case "enhancement", "priority: low", "priority: p3":
			if rank == "normal" {
				rank = "low"
			}
		}
	}
	return rank
}

type githubCursor struct {
	Page      int
	StartedAt time.Time
	SyncedAt  *time.Time
}

// Three pages per run keeps backfill under the public API's unauthenticated
// hourly allowance. Incremental passes overlap the start of the previous
// pass so a report moving to the front while paging is not lost.
func (a *Automation) syncGitHub(ctx context.Context) error {
	// A fresh schema must be empty so a restore can supply its saved cursor.
	if _, err := a.db.ExecContext(ctx, "INSERT INTO owner_github_sync DEFAULT VALUES ON CONFLICT DO NOTHING"); err != nil {
		return err
	}
	for range 3 {
		var cursor githubCursor
		err := a.db.NewRaw(`SELECT page, coalesce(started_at,now()) AS started_at,synced_at
 FROM owner_github_sync WHERE retry_at IS NULL OR retry_at<=now()`).Scan(ctx, &cursor)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		reports, more, retry, err := a.fetchGitHub(ctx, cursor)
		if err == nil {
			err = a.saveGitHub(ctx, cursor, reports, more)
		}
		if err != nil {
			_, saveErr := a.db.ExecContext(ctx, `UPDATE owner_github_sync SET retry_at=?
 WHERE page=? AND synced_at IS NOT DISTINCT FROM ?`, retry, cursor.Page, cursor.SyncedAt)
			return errors.Join(err, saveErr)
		}
		if !more {
			break
		}
	}
	return nil
}

func (a *Automation) fetchGitHub(ctx context.Context, cursor githubCursor) ([]githubReport, bool, time.Time, error) {
	retry := time.Now().UTC().Add(5 * time.Minute)
	const endpoint = "https://api.github.com/repos/getopenpost/openpost/issues?state=all&sort=updated&direction=desc&per_page=100&page="
	address := endpoint + strconv.Itoa(cursor.Page)
	if cursor.SyncedAt != nil {
		address += "&since=" + url.QueryEscape(cursor.SyncedAt.Add(-time.Minute).UTC().Format(time.RFC3339))
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, false, retry, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "OpenPost-owner-console")
	res, err := a.github.Do(req)
	if err != nil {
		return nil, false, retry, errors.New("GitHub unavailable")
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		if seconds, err := strconv.Atoi(res.Header.Get("Retry-After")); err == nil && seconds > 0 {
			retry = time.Now().UTC().Add(time.Duration(min(seconds, 86400)) * time.Second)
		} else if reset, err := strconv.ParseInt(res.Header.Get("X-RateLimit-Reset"), 10, 64); err == nil && res.Header.Get("X-RateLimit-Remaining") == "0" {
			retry = time.Unix(reset, 0)
		}
		return nil, false, retry, errors.New("GitHub refresh failed or rate limited")
	}
	var rows []githubReport
	body, err := bounded.Prefix(res.Body, 8<<20)
	if err != nil || json.Unmarshal(body, &rows) != nil || rows == nil || len(rows) > 100 {
		return nil, false, retry, errors.New("invalid GitHub page")
	}
	// Never follow a URL supplied by the response.
	return rows, strings.Contains(strings.Join(res.Header.Values("Link"), ","), `rel="next"`), retry, nil
}

type githubIssue struct {
	Number   int       `json:"number"`
	Title    string    `json:"title"`
	Priority string    `json:"priority"`
	State    string    `json:"state"`
	Created  time.Time `json:"created"`
	Updated  time.Time `json:"updated"`
}

func (a *Automation) saveGitHub(ctx context.Context, cursor githubCursor, rows []githubReport, more bool) error {
	issues := make([]githubIssue, 0, len(rows))
	for _, r := range rows {
		if r.PullRequest != nil {
			continue
		}
		if r.Number <= 0 || r.Updated.IsZero() || r.Created.IsZero() || r.Created.After(r.Updated) || (r.State != "open" && r.State != "closed") {
			return errors.New("invalid GitHub issue")
		}
		in := Input{Source: "github", Title: r.Title}
		if err := in.normalizeContent(); err != nil {
			return err
		}
		state := "open"
		if r.State == "closed" {
			state = "resolved"
		}
		issues = append(issues, githubIssue{r.Number, in.Title, githubPriority(r), state, r.Created, r.Updated})
	}
	encoded, err := json.Marshal(issues)
	if err != nil {
		return err
	}
	return a.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		// A concurrent retry may have advanced the cursor while we were fetching.
		result, err := tx.ExecContext(ctx, `UPDATE owner_github_sync
 SET retry_at=NULL,page=CASE WHEN ? THEN page+1 ELSE 1 END,
 started_at=CASE WHEN ? THEN ?::timestamptz ELSE NULL END,
 synced_at=CASE WHEN ? THEN synced_at ELSE ? END
 WHERE page=? AND synced_at IS NOT DISTINCT FROM ?`,
			more, more, cursor.StartedAt, more, cursor.StartedAt, cursor.Page, cursor.SyncedAt)
		if err != nil {
			return err
		}
		if n, err := result.RowsAffected(); err != nil || n == 0 {
			return err
		}
		// A batch write also avoids a new row version for every overlapping snapshot.
		_, err = tx.ExecContext(ctx, `INSERT INTO owner_issues AS i
 (source,dedupe_key,title,category,external_url,priority,source_priority,state,first_seen,last_seen)
 SELECT DISTINCT ON (number) 'github',number::text,title,'#'||number,'https://github.com/getopenpost/openpost/issues/'||number,
 priority,priority,state,created,updated
 FROM jsonb_to_recordset(?::jsonb) AS batch(number int,title text,priority text,state text,created timestamptz,updated timestamptz)
 ORDER BY number, updated DESC
 ON CONFLICT(source,dedupe_key) DO UPDATE SET
 title=excluded.title,last_seen=excluded.last_seen,source_priority=excluded.priority,
 priority=CASE WHEN i.priority_override OR (i.source_priority=excluded.priority AND i.title=excluded.title) THEN i.priority ELSE excluded.priority END,
 state=CASE WHEN i.state_override THEN i.state ELSE excluded.state END, updated_at=now()
 WHERE excluded.last_seen>i.last_seen`, string(encoded))
		return err
	})
}
