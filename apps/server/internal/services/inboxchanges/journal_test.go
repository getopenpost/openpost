package inboxchanges_test

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/pgnotify/pgnotifytest"
	"github.com/openpost/backend/internal/services/inboxchanges"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func journalDB(t *testing.T, _ bool) *bun.DB {
	t.Helper()
	db := testdb.New(t)
	journalFixtures(t, db)
	return db
}
func appendChange(ctx context.Context, db bun.IDB, id string) error {
	return inboxchanges.Append(ctx, db, "w", inboxchanges.Change{Kind: "message", ConversationID: "c", MessageID: id})
}

func TestJournalRollbackBatchReplayAndWorkspaceFence(t *testing.T) {
	db := journalDB(t, false)
	ctx := t.Context()
	start, err := inboxchanges.Read(ctx, db, "w", "")
	require.NoError(t, err)
	rejected := errors.New("rollback")
	require.ErrorIs(t, db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		require.NoError(t, appendChange(ctx, tx, "rolled-back"))
		return rejected
	}), rejected)
	changes := make([]inboxchanges.Change, 201)
	for i := range changes {
		changes[i] = inboxchanges.Change{Kind: "message", ConversationID: "c", MessageID: fmt.Sprint(i)}
	}
	before := db.DBStats().Queries
	require.NoError(t, db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error { return inboxchanges.Append(ctx, tx, "w", changes...) }))
	require.LessOrEqual(t, db.DBStats().Queries-before, uint32(9), "append a whole page without one insert per change")
	page, err := inboxchanges.Read(ctx, db, "w", start.Cursor)
	require.NoError(t, err)
	require.Len(t, page.Changes, 200)
	require.Equal(t, int64(1), page.Changes[0].Revision)
	require.Equal(t, "0", page.Changes[0].MessageID)
	tail, err := inboxchanges.Read(ctx, db, "w", page.Cursor)
	require.NoError(t, err)
	require.Len(t, tail.Changes, 1)
	require.Equal(t, "200", tail.Changes[0].MessageID)
	_, err = inboxchanges.Read(ctx, db, "other", tail.Cursor)
	require.ErrorIs(t, err, inboxchanges.ErrInvalidCursor)
}

func TestJournalPostgresCannotSkipLateCommit(t *testing.T) {
	db := journalDB(t, true)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	start, err := inboxchanges.Read(ctx, db, "w", "")
	require.NoError(t, err)
	slow, err := db.BeginTx(ctx, nil)
	require.NoError(t, err)
	defer func() { _ = slow.Rollback() }()
	require.NoError(t, appendChange(ctx, slow, "slow"))
	before, err := inboxchanges.Read(ctx, db, "w", start.Cursor)
	require.NoError(t, err)
	require.Empty(t, before.Changes)
	done := make(chan error, 1)
	go func() {
		done <- db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error { return appendChange(ctx, tx, "fast") })
	}()
	select {
	case err := <-done:
		t.Fatalf("second writer escaped uncommitted revision fence: %v", err)
	case <-time.After(100 * time.Millisecond):
	}
	require.NoError(t, slow.Commit())
	require.NoError(t, <-done)
	page, err := inboxchanges.Read(ctx, db, "w", start.Cursor)
	require.NoError(t, err)
	require.Len(t, page.Changes, 2)
	require.Equal(t, "slow", page.Changes[0].MessageID)
	require.Equal(t, "fast", page.Changes[1].MessageID)
}

func journalFixtures(t *testing.T, db *bun.DB) {
	t.Helper()
	for _, row := range []any{&models.User{ID: "u", Email: "journal@example.test", PasswordHash: "hash"}, &models.Organization{ID: "o", Name: "Org", CreatedByID: "u"}, &models.Workspace{ID: "w", Name: "Workspace", OrganizationID: "o"}} {
		_, err := db.NewInsert().Model(row).Exec(t.Context())
		require.NoError(t, err)
	}
}

type waitResult struct {
	page    inboxchanges.Page
	err     error
	elapsed time.Duration
}

// startWait returns once the wait has read the journal head, so a change
// committed afterwards can only be seen by waking up.
func startWait(t *testing.T, db *bun.DB, cursor string) <-chan waitResult {
	t.Helper()
	headRead := testdb.AfterQuery(db, "inbox_heads")
	done := make(chan waitResult, 1)
	go func() {
		start := time.Now()
		page, err := inboxchanges.Wait(t.Context(), db, "w", cursor, 20*time.Second, func(context.Context) error { return nil })
		done <- waitResult{page, err, time.Since(start)}
	}()
	select {
	case <-headRead:
	case result := <-done:
		t.Fatalf("wait returned without reading the journal: %v", result.err)
	}
	return done
}

// A web process waiting on its own pool wakes when another process commits.
func TestWaitWakesOnCommitFromAnotherProcess(t *testing.T) {
	url := testdb.NewURL(t)
	waiter := testdb.Open(t, url)
	pgnotifytest.Attach(t, waiter, url)
	writer := testdb.Open(t, url)
	journalFixtures(t, writer)
	start, err := inboxchanges.Read(t.Context(), waiter, "w", "")
	require.NoError(t, err)

	done := startWait(t, waiter, start.Cursor)
	require.NoError(t, writer.RunInTx(t.Context(), nil, func(ctx context.Context, tx bun.Tx) error { return appendChange(ctx, tx, "m1") }))
	select {
	case result := <-done:
		require.NoError(t, result.err)
		require.Len(t, result.page.Changes, 1)
		// Without a notification only the safety re-check, 15 seconds in, would find it.
		require.Less(t, result.elapsed, 5*time.Second)
	case <-time.After(10 * time.Second):
		t.Fatal("wait did not return after a committed change")
	}
}

// A change committed while the listener is disconnected reaches the waiter
// through the reconnect re-check, long before the safety interval.
func TestWaitSeesChangeMissedWhileListenerWasDisconnected(t *testing.T) {
	url := testdb.NewURL(t)
	waiter := testdb.Open(t, url)
	listener := pgnotifytest.Attach(t, waiter, url)
	writer := testdb.Open(t, url)
	journalFixtures(t, writer)
	start, err := inboxchanges.Read(t.Context(), waiter, "w", "")
	require.NoError(t, err)

	done := startWait(t, waiter, start.Cursor)
	_, err = writer.NewRaw(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND query LIKE 'LISTEN %'`).Exec(t.Context())
	require.NoError(t, err)
	require.Eventually(t, func() bool {
		select {
		case <-listener.Ready():
			return false
		default:
			return true
		}
	}, 5*time.Second, time.Millisecond)
	require.NoError(t, appendChange(t.Context(), writer, "missed"))
	select {
	case result := <-done:
		require.NoError(t, result.err)
		require.Len(t, result.page.Changes, 1)
		require.Equal(t, "missed", result.page.Changes[0].MessageID)
		require.Less(t, result.elapsed, 5*time.Second)
	case <-time.After(10 * time.Second):
		t.Fatal("wait did not see the change after the listener reconnected")
	}
}
