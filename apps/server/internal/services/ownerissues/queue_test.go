package ownerissues

import (
	"database/sql"
	"testing"
	"time"

	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func TestTriageSurvivesImportsAndReopensOnImpact(t *testing.T) {
	ctx := t.Context()
	db := testdb.New(t)
	_, err := db.ExecContext(ctx, "INSERT INTO users (id,email) VALUES ('operator','owner@example.org')")
	require.NoError(t, err)
	in := Input{Source: "posthog", DedupeKey: "group-123", Title: "Crash for user@example.org", Summary: "Request https://private.test/api?key=danger Bearer token-123", ExternalURL: "https://posthog.example/issue/123?token=abcdef", Impact: 3, Occurrences: 10, LastSeen: time.Now()}
	id, err := Upsert(ctx, db, in)
	require.NoError(t, err)
	require.NoError(t, Triage(ctx, db, id, "operator", OwnerIssueChange{State: "resolved", Priority: "high", Note: "Fixed in next release"}))
	again, err := Upsert(ctx, db, in)
	require.NoError(t, err)
	require.Equal(t, id, again)
	d, err := Get(ctx, db, id)
	require.NoError(t, err)
	require.Equal(t, "resolved", d.Issue.State)
	require.Equal(t, 10, d.Issue.Occurrences)
	require.NotContains(t, d.Issue.Title, "example.org")
	require.NotContains(t, d.Issue.Summary, "private.test")
	require.NotContains(t, d.Issue.Summary, "token-123")
	require.EqualValues(t, "https://posthog.example/issue/123", d.Issue.ExternalURL)
	require.Len(t, d.Notes, 1)
	require.Equal(t, "Fixed in next release", d.Notes[0].Body)
	in.Occurrences = 11
	in.Impact = 4
	in.LastSeen = in.LastSeen.Add(time.Minute)
	_, err = Upsert(ctx, db, in)
	require.NoError(t, err)
	rows, more, err := List(ctx, db, Filter{Priority: "high", State: "active", Search: "CRASH", Source: "posthog"})
	require.NoError(t, err)
	require.False(t, more)
	require.Len(t, rows, 1)
	require.Equal(t, "open", rows[0].State)
	require.Equal(t, 4, rows[0].Impact)
	require.ErrorIs(t, Triage(ctx, db, id, "operator", OwnerIssueChange{Priority: "critical"}), ErrInvalid)
	require.ErrorIs(t, Triage(ctx, db, "missing", "operator", OwnerIssueChange{State: "resolved"}), sql.ErrNoRows)
}

func TestCustomerIssuesAndFeedbackStaySeparate(t *testing.T) {
	ctx := t.Context()
	db := testdb.New(t)
	_, err := db.ExecContext(ctx, "INSERT INTO users (id,email,display_name) VALUES ('operator','owner@example.org','Rodrigo'),('customer','user@example.org','Ana')")
	require.NoError(t, err)
	_, err = Upsert(ctx, db, Input{Source: "feedback", DedupeKey: "question", Title: "Need help"})
	require.NoError(t, err)
	id, err := Create(ctx, db, "operator", Input{UserID: "customer", Title: "Cannot publish", Priority: "urgent"})
	require.NoError(t, err)
	require.NoError(t, Triage(ctx, db, id, "operator", OwnerIssueChange{Note: "Ask about the provider"}))
	rows, _, err := List(ctx, db, Filter{UserID: "customer"})
	require.NoError(t, err)
	require.Len(t, rows, 1)
	require.Equal(t, "Ana", rows[0].UserName)
	require.Equal(t, "manual", rows[0].Source)
	require.Equal(t, 1, rows[0].Impact)
	d, err := Get(ctx, db, id)
	require.NoError(t, err)
	require.Len(t, d.Notes, 2)
	require.Equal(t, "Ask about the provider", d.Notes[0].Body)
	require.Equal(t, "operator", d.Notes[0].OperatorID)
	rows, _, err = List(ctx, db, Filter{Feedback: true})
	require.NoError(t, err)
	require.Len(t, rows, 1)
	require.Equal(t, "Need help", rows[0].Title)
	_, err = Create(ctx, db, "operator", Input{Source: "feedback", UserID: "customer", Title: "More scheduling options"})
	require.NoError(t, err)
	rows, _, err = List(ctx, db, Filter{Feedback: true, UserID: "customer"})
	require.NoError(t, err)
	require.Len(t, rows, 1)
	require.Equal(t, "More scheduling options", rows[0].Title)
	require.Equal(t, "manual", rows[0].Category)
}

func TestKnownReleaseDoesNotReopenResolvedDiagnostic(t *testing.T) {
	ctx := t.Context()
	db := testdb.New(t)
	_, err := db.ExecContext(ctx, "INSERT INTO users (id,email) VALUES ('operator','owner@example.org')")
	require.NoError(t, err)
	now := time.Now()
	in := Input{Source: "diagnostic", DedupeKey: "cause", Title: "Upgrade failed", Version: "v9.10.0", ReceiverVersion: "v9.11.0", FirstSeen: now, LastSeen: now, Occurrences: 10}
	send := func() { _, err := RecordSample(ctx, db, in, "installation", now); require.NoError(t, err) }
	send()
	rows, _, err := List(ctx, db, Filter{})
	require.NoError(t, err)
	require.Len(t, rows, 1)
	id := rows[0].ID
	require.NoError(t, Triage(ctx, db, id, "operator", OwnerIssueChange{State: "resolved"}))
	in.Occurrences = 11
	send()
	d, err := Get(ctx, db, id)
	require.NoError(t, err)
	require.Equal(t, "resolved", d.Issue.State)
	notify, err := RecordSample(ctx, db, in, "another", now)
	require.NoError(t, err)
	require.False(t, notify)
	in.Version = "v9.9.7"
	send()
	d, err = Get(ctx, db, id)
	require.NoError(t, err)
	require.Equal(t, "resolved", d.Issue.State)
	require.Equal(t, 2, d.Issue.Impact)
	require.Equal(t, 33, d.Issue.Occurrences)
	in.Version = "v9.10.1"
	send()
	d, err = Get(ctx, db, id)
	require.NoError(t, err)
	require.Equal(t, "open", d.Issue.State)
	require.Len(t, d.Versions, 3)
	require.Equal(t, 2, d.Issue.Impact)
	require.Equal(t, 44, d.Issue.Occurrences)
	in.Version = "v9.10.0"
	in.LastSeen = now.Add(time.Minute)
	notify, err = RecordSample(ctx, db, in, "still-outdated", in.LastSeen)
	require.NoError(t, err)
	require.False(t, notify)
	d, err = Get(ctx, db, id)
	require.NoError(t, err)
	require.Equal(t, "v9.10.1", d.Issue.Version)
	require.Equal(t, 55, d.Issue.Occurrences)
}

func TestUnreleasedVersionCannotSilenceReleasedBuilds(t *testing.T) {
	ctx, db := t.Context(), testdb.New(t)
	_, err := db.ExecContext(ctx, "INSERT INTO users (id,email) VALUES ('operator','owner@example.org')")
	require.NoError(t, err)
	now := time.Now()
	in := Input{Source: "diagnostic", DedupeKey: "cause", Title: "Upgrade failed", Version: "v999.0.0", ReceiverVersion: "v9.11.0", FirstSeen: now, LastSeen: now}
	_, err = RecordSample(ctx, db, in, "custom", now)
	require.NoError(t, err)
	rows, _, err := List(ctx, db, Filter{})
	require.NoError(t, err)
	require.Len(t, rows, 1)
	require.NoError(t, Triage(ctx, db, rows[0].ID, "operator", OwnerIssueChange{State: "resolved"}))
	in.Version = "v9.11.0"
	notify, err := RecordSample(ctx, db, in, "stable", now)
	require.NoError(t, err)
	require.True(t, notify)
}
