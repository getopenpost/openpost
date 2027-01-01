package ownerissues

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

type githubTransport func(*http.Request) *http.Response

func (rt githubTransport) RoundTrip(req *http.Request) (*http.Response, error) { return rt(req), nil }

func githubResponse(page string, more bool) *http.Response {
	response := &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(page))}
	if more {
		response.Header.Set("Link", `<https://not-github.example.org>; rel="next"`)
	}
	return response
}

func TestGitHubBackfillResumesAndReconcilesClosedIssues(t *testing.T) {
	ctx, db := t.Context(), testdb.New(t)
	_, err := db.ExecContext(ctx, "INSERT INTO users (id,email) VALUES ('operator','owner@example.org')")
	require.NoError(t, err)
	initial, delayed, err := GitHubStatus(ctx, db)
	require.NoError(t, err)
	require.Nil(t, initial)
	require.False(t, delayed)
	a := NewAutomation(db, "cloud", "operator", nil, "")
	var pages []string
	a.github.Transport = githubTransport(func(req *http.Request) *http.Response {
		require.Equal(t, "api.github.com", req.URL.Host)
		require.Equal(t, "/repos/getopenpost/openpost/issues", req.URL.Path)
		require.Empty(t, req.Header.Get("Authorization"))
		q := req.URL.Query()
		require.Equal(t, "all", q.Get("state"))
		pages = append(pages, q.Get("page"))
		switch len(pages) {
		case 1:
			return githubResponse(`[
 {"number":10,"title":"Fix blocked sign in","pull_request":{}},
 {"number":11,"state":"open","title":"Cannot sign in`+strings.Repeat("β", 300)+`","labels":[{"name":"enhancement"},{"name":"regression"}],"created_at":"2026-03-19T13:00:00Z","updated_at":"2026-03-19T13:00:00Z"},
 {"number":12,"state":"open","title":"Unexpected access","labels":[{"name":"security"}],"created_at":"2026-03-19T14:00:00Z","updated_at":"2026-03-19T14:00:00Z"}
 ]`, true)
		case 2:
			response := githubResponse("{}", false)
			response.StatusCode = 429
			response.Header.Set("Retry-After", "3600")
			return response
		case 3:
			require.Empty(t, q.Get("since"))
			return githubResponse("[]", false)
		case 4:
			require.NotEmpty(t, q.Get("since"))
			return githubResponse(`[
 {"number":11,"title":"Cannot sign in","state":"closed","created_at":"2026-03-19T13:00:00Z","updated_at":"2026-03-20T13:00:00Z"},
 {"number":12,"title":"Access update","state":"open","created_at":"2026-03-19T14:00:00Z","updated_at":"2026-03-20T14:00:00Z"}
 ]`, false)
		default:
			return githubResponse(`[
 {"number":11,"title":"Cannot sign in","state":"open","created_at":"2026-03-19T13:00:00Z","updated_at":"2026-03-21T13:00:00Z"},
 {"number":12,"title":"Obsolete","state":"closed","created_at":"2026-03-19T14:00:00Z","updated_at":"2026-03-19T14:00:00Z"}
 ]`, false)
		}
	})
	list := func() []OwnerIssue {
		rows, _, err := List(ctx, db, Filter{Source: "github", State: "active"})
		require.NoError(t, err)
		return rows
	}
	require.Error(t, a.Run(ctx, jobregistry.TypeOwnerGitHub))
	synced, unavailable, err := GitHubStatus(ctx, db)
	require.NoError(t, err)
	require.Nil(t, synced)
	require.True(t, unavailable)
	require.NoError(t, a.Run(ctx, jobregistry.TypeOwnerGitHub))
	require.Equal(t, []string{"1", "2"}, pages)
	rows := list()
	require.Len(t, rows, 2)
	require.Equal(t, "urgent", rows[0].Priority)
	require.Equal(t, "high", rows[1].Priority)
	require.Len(t, []rune(rows[1].Title), 240)
	require.EqualValues(t, "https://github.com/getopenpost/openpost/issues/11", rows[1].ExternalURL)
	require.NoError(t, Triage(ctx, db, rows[0].ID, "operator", OwnerIssueChange{Priority: "low"}))
	_, err = db.ExecContext(ctx, "UPDATE owner_github_sync SET retry_at=now()")
	require.NoError(t, err)
	require.NoError(t, a.Run(ctx, jobregistry.TypeOwnerGitHub))
	synced, unavailable, err = GitHubStatus(ctx, db)
	require.NoError(t, err)
	require.NotNil(t, synced)
	require.False(t, unavailable)
	require.NoError(t, a.Run(ctx, jobregistry.TypeOwnerGitHub))
	require.Equal(t, []string{"1", "2", "2", "1"}, pages)
	rows = list()
	require.Len(t, rows, 1)
	require.Equal(t, "low", rows[0].Priority)
	require.True(t, rows[0].PriorityOverride)
	require.Equal(t, "Access update", rows[0].Title)
	require.NoError(t, a.Run(ctx, jobregistry.TypeOwnerGitHub))
	rows = list()
	require.Len(t, rows, 2)
	require.Equal(t, "Access update", rows[1].Title)
}

type testDecision func(string) (string, error)

func (d testDecision) Evaluate(_ context.Context, r ai.EvaluationRequest) (ai.EvaluationResult, error) {
	level, err := d(string(r.State))
	return ai.EvaluationResult{Answers: map[string]ai.Answer{"priority": {Kind: ai.QuestionChoice, Choice: level}, "reason": {Kind: ai.QuestionChoice, Choice: "blocked"}}}, err
}

func TestAutomatedTriageAppliesOnceAndProtectsPrivateText(t *testing.T) {
	ctx, db := t.Context(), testdb.New(t)
	in := Input{Source: "feedback", DedupeKey: "private-key", Title: "private title", Summary: "private message", Category: "bug", Impact: 3}
	id, err := Upsert(ctx, db, in)
	require.NoError(t, err)
	var inputs []string
	a := NewAutomation(db, "cloud", "operator", testDecision(func(input string) (string, error) { inputs = append(inputs, input); return "high", nil }), "mock")
	require.NoError(t, a.Run(ctx, jobregistry.TypeOwnerTriage))
	require.Len(t, inputs, 1)
	require.NotContains(t, inputs[0], "private")
	require.Contains(t, inputs[0], "bug")
	in.Occurrences = 2
	_, err = Upsert(ctx, db, in)
	require.NoError(t, err)
	require.NoError(t, a.Run(ctx, jobregistry.TypeOwnerTriage))
	require.Len(t, inputs, 1)
	detail, err := Get(ctx, db, id)
	require.NoError(t, err)
	require.Equal(t, "high", detail.Issue.Priority)
	require.Equal(t, "blocked", detail.Issue.PriorityReason)
	in.Impact = 4
	_, err = Upsert(ctx, db, in)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, "UPDATE owner_ai_reviews SET requested_at=now()-interval '11 minutes'")
	require.NoError(t, err)
	require.NoError(t, a.Run(ctx, jobregistry.TypeOwnerTriage))
	require.Len(t, inputs, 2)
}

// previousSelection is how releases before unverified reports chose what to send
// to the decision model. They share the database during an upgrade or rollback.
const previousSelection = `SELECT i.source FROM owner_issues i LEFT JOIN owner_ai_reviews r ON r.issue_id=i.id
 WHERE i.state<>'resolved' AND NOT i.priority_override AND
 (r.issue_id IS NULL OR r.signal IS NULL OR (r.requested_at < now()-interval '10 minutes' AND (r.priority='' AND r.attempts<3)))
 ORDER BY i.source`

func TestIssuesAnyoneCanCreateAreNeverReviewed(t *testing.T) {
	ctx, db := t.Context(), testdb.New(t)
	_, err := db.ExecContext(ctx, "INSERT INTO users (id,email) VALUES ('operator','owner@example.org')")
	require.NoError(t, err)
	now := time.Now().UTC()
	report := Input{DedupeKey: "one-failure", Title: "A server request failed", Category: "api_5xx", FirstSeen: now, LastSeen: now}
	for network := range UnverifiedNetworks {
		_, err = RecordUnverified(ctx, db, report, Evidence{Network: fmt.Sprint(network), Day: now.Format(time.DateOnly), Received: now})
		require.NoError(t, err)
	}
	ours := report
	ours.Source = "diagnostic"
	_, err = RecordSample(ctx, db, ours, "installation", now)
	require.NoError(t, err)

	theirs := report
	theirs.Source = "browser"
	_, err = RecordSample(ctx, db, theirs, "installation", now)
	require.NoError(t, err)

	var inputs []string
	a := NewAutomation(db, "cloud", "operator", testDecision(func(input string) (string, error) { inputs = append(inputs, input); return "urgent", nil }), "mock")
	stranger := func() OwnerIssue {
		t.Helper()
		rows, _, err := List(ctx, db, Filter{Source: "unverified"})
		require.NoError(t, err)
		require.Len(t, rows, 1)
		return rows[0]
	}
	requireSkipped := func() {
		t.Helper()
		require.NoError(t, a.Run(ctx, jobregistry.TypeOwnerTriage))
		var selected []string
		require.NoError(t, db.NewRaw(previousSelection).Scan(ctx, &selected))
		require.Empty(t, selected, "an earlier worker skips them too")
		require.Len(t, inputs, 1)
		require.Contains(t, inputs[0], "diagnostic")
	}
	var selected []string
	require.NoError(t, db.NewRaw(previousSelection).Scan(ctx, &selected))
	require.Equal(t, []string{"diagnostic"}, selected, "only our own report waits for a review")
	requireSkipped()
	require.Equal(t, "normal", stranger().Priority)
	require.False(t, stranger().PriorityOverride, "the owner has not chosen anything yet")

	id := stranger().ID
	require.NoError(t, Triage(ctx, db, id, "operator", OwnerIssueChange{Priority: "high"}))
	require.Equal(t, "high", stranger().Priority)
	require.True(t, stranger().PriorityOverride)
	requireSkipped()

	require.NoError(t, Triage(ctx, db, id, "operator", OwnerIssueChange{Priority: "automatic"}))
	require.Equal(t, "normal", stranger().Priority)
	require.False(t, stranger().PriorityOverride)
	requireSkipped()
}

func TestTriagePreservesOperatorChangesAndDangerSignals(t *testing.T) {
	ctx, db := t.Context(), testdb.New(t)
	_, err := db.ExecContext(ctx, "INSERT INTO users (id,email) VALUES ('operator','owner@example.org')")
	require.NoError(t, err)
	manual, err := Create(ctx, db, "operator", Input{Title: "Manual", Priority: "normal"})
	require.NoError(t, err)
	_, err = Upsert(ctx, db, Input{Source: "github", DedupeKey: "3", Title: "Closed", State: "resolved"})
	require.NoError(t, err)
	urgent, err := Upsert(ctx, db, Input{Source: "posthog", DedupeKey: "risk", Title: "Crash", Priority: "urgent"})
	require.NoError(t, err)
	id, err := Upsert(ctx, db, Input{Source: "github", DedupeKey: "52", Title: "Cannot sign in"})
	require.NoError(t, err)
	calls := 0
	a := NewAutomation(db, "cloud", "operator", testDecision(func(input string) (string, error) {
		calls++
		if strings.Contains(input, "Cannot sign in") {
			require.NoError(t, Triage(ctx, db, id, "operator", OwnerIssueChange{Priority: "high"}))
		}
		return "low", nil
	}), "mock")
	require.NoError(t, a.Run(ctx, jobregistry.TypeOwnerTriage))
	require.Equal(t, 2, calls)
	for issue, want := range map[string]string{id: "high", urgent: "urgent", manual: "normal"} {
		d, err := Get(ctx, db, issue)
		require.NoError(t, err)
		require.Equal(t, want, d.Issue.Priority)
		require.Empty(t, d.Issue.PriorityReason)
	}
}

func TestTriageRetriesBoundedAndOtherReportsProceed(t *testing.T) {
	ctx, db := t.Context(), testdb.New(t)
	for i, key := range []string{"1", "2", "3", "4"} {
		_, err := Upsert(ctx, db, Input{Source: "github", DedupeKey: key, Title: "Sign in " + key, LastSeen: time.Unix(int64(i), 0)})
		require.NoError(t, err)
	}
	calls := 0
	a := NewAutomation(db, "cloud", "operator", testDecision(func(input string) (string, error) {
		calls++
		if strings.Contains(input, "Sign in 4") {
			return "", errors.New("unavailable")
		}
		return "high", nil
	}), "mock")
	require.Error(t, a.Run(ctx, jobregistry.TypeOwnerTriage))
	require.Equal(t, 3, calls)
	require.NoError(t, a.Run(ctx, jobregistry.TypeOwnerTriage))
	require.Equal(t, 4, calls)
	for attempt := 2; attempt <= 4; attempt++ {
		_, err := db.ExecContext(ctx, "UPDATE owner_ai_reviews SET requested_at=now()-interval '11 minutes'")
		require.NoError(t, err)
		err = a.Run(ctx, jobregistry.TypeOwnerTriage)
		require.Equal(t, attempt < 4, err != nil)
	}
	require.Equal(t, 6, calls)
	rows, _, err := List(ctx, db, Filter{Priority: "high"})
	require.NoError(t, err)
	require.Len(t, rows, 3)
}

func TestGitHubBackfillBoundsEachRun(t *testing.T) {
	ctx, db := t.Context(), testdb.New(t)
	a := NewAutomation(db, "cloud", "operator", nil, "")
	var pages []string
	a.github.Transport = githubTransport(func(req *http.Request) *http.Response {
		pages = append(pages, req.URL.Query().Get("page"))
		return githubResponse("[]", len(pages) < 4)
	})
	require.NoError(t, a.Run(ctx, jobregistry.TypeOwnerGitHub))
	require.Equal(t, []string{"1", "2", "3"}, pages)
	require.NoError(t, a.Run(ctx, jobregistry.TypeOwnerGitHub))
	require.Equal(t, []string{"1", "2", "3", "4"}, pages)
	synced, unavailable, err := GitHubStatus(ctx, db)
	require.NoError(t, err)
	require.NotNil(t, synced)
	require.False(t, unavailable)
	require.WithinDuration(t, time.Now(), *synced, time.Minute)
}

func TestAutomaticPriorityResetReusesReview(t *testing.T) {
	ctx, db := t.Context(), testdb.New(t)
	_, err := db.ExecContext(ctx, "INSERT INTO users (id,email) VALUES ('operator','owner@example.org')")
	require.NoError(t, err)
	id, err := Create(ctx, db, "operator", Input{Title: "Manual"})
	require.NoError(t, err)
	calls := 0
	a := NewAutomation(db, "cloud", "operator", testDecision(func(string) (string, error) { calls++; return "high", nil }), "mock")
	check := func(priority string, manual bool) {
		t.Helper()
		detail, err := Get(ctx, db, id)
		require.NoError(t, err)
		require.Equal(t, priority, detail.Issue.Priority)
		require.Equal(t, manual, detail.Issue.PriorityOverride)
	}
	require.NoError(t, a.Run(ctx, jobregistry.TypeOwnerTriage))
	check("high", false)
	require.NoError(t, Triage(ctx, db, id, "operator", OwnerIssueChange{Priority: "low"}))
	check("low", true)
	require.NoError(t, Triage(ctx, db, id, "operator", OwnerIssueChange{Priority: "automatic"}))
	check("high", false)
	require.NoError(t, a.Run(ctx, jobregistry.TypeOwnerTriage))
	require.Equal(t, 1, calls)
}

func TestGitHubDuplicateInPageAndInvalidPage(t *testing.T) {
	ctx, db := t.Context(), testdb.New(t)
	a := NewAutomation(db, "cloud", "operator", nil, "")
	a.github.Transport = githubTransport(func(_ *http.Request) *http.Response {
		return githubResponse(`[
 {"number":1,"title":"Updated","state":"open","created_at":"2026-03-19T13:00:00Z","updated_at":"2026-03-21T13:00:00Z"},
 {"number":1,"title":"Obsolete","state":"closed","created_at":"2026-03-19T13:00:00Z","updated_at":"2026-03-19T14:00:00Z"}
 ]`, false)
	})
	require.NoError(t, a.Run(ctx, jobregistry.TypeOwnerGitHub))
	rows, _, err := List(ctx, db, Filter{Source: "github", State: "active"})
	require.NoError(t, err)
	require.Len(t, rows, 1)
	require.Equal(t, "Updated", rows[0].Title)
	synced, _, err := GitHubStatus(ctx, db)
	require.NoError(t, err)
	a.github.Transport = githubTransport(func(_ *http.Request) *http.Response { return githubResponse(`[{"number":123}]`, false) })
	require.Error(t, a.Run(ctx, jobregistry.TypeOwnerGitHub))
	after, unavailable, err := GitHubStatus(ctx, db)
	require.NoError(t, err)
	require.True(t, unavailable)
	require.Equal(t, synced, after)
}

func TestTriageIgnoresSupersededEvidence(t *testing.T) {
	ctx, db := t.Context(), testdb.New(t)
	in := Input{Source: "diagnostic", DedupeKey: "private-key", Title: "private failure", Category: "publish_failed", Summary: "private detail", Impact: 1}
	id, err := Upsert(ctx, db, in)
	require.NoError(t, err)
	a := NewAutomation(db, "cloud", "operator", testDecision(func(input string) (string, error) {
		require.NotContains(t, input, "private")
		require.Contains(t, input, "publish_failed")
		// The evaluator finished after several new installations reported the issue.
		in.Impact = 5
		_, err := Upsert(ctx, db, in)
		require.NoError(t, err)
		return "low", nil
	}), "mock")
	require.NoError(t, a.Run(ctx, jobregistry.TypeOwnerTriage))
	detail, err := Get(ctx, db, id)
	require.NoError(t, err)
	require.Equal(t, 5, detail.Issue.Impact)
	require.Equal(t, "normal", detail.Issue.Priority)
	require.Empty(t, detail.Issue.PriorityReason)
}
