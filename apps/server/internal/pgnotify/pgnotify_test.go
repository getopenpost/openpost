package pgnotify_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/openpost/backend/internal/pgnotify"
	"github.com/openpost/backend/internal/pgnotify/pgnotifytest"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func fired(sub *pgnotify.Subscription, within time.Duration) bool {
	select {
	case <-sub.C:
		return true
	case <-time.After(within):
		return false
	}
}

func TestNotificationFromAnotherProcessWakesMatchingWaiter(t *testing.T) {
	url := testdb.NewURL(t)
	listener := pgnotifytest.Start(t, url)
	writer := testdb.Open(t, url) // a separate pool, as another process would have
	workspace := listener.Subscribe(pgnotify.ChannelInbox, func(payload string) bool { return payload == "w1:3" })
	defer workspace.Close()
	other := listener.Subscribe(pgnotify.ChannelInbox, func(payload string) bool { return payload == "w2:1" })
	defer other.Close()

	start := time.Now()
	require.NoError(t, pgnotify.Notify(t.Context(), writer, pgnotify.ChannelInbox, "w1:3"))
	require.True(t, fired(workspace, 2*time.Second))
	require.Less(t, time.Since(start), 500*time.Millisecond)
	require.False(t, fired(other, 100*time.Millisecond), "a waiter of another key must not wake")
}

func TestNotificationIsSentOnlyOnCommit(t *testing.T) {
	url := testdb.NewURL(t)
	listener := pgnotifytest.Start(t, url)
	writer := testdb.Open(t, url)
	sub := listener.Subscribe(pgnotify.ChannelJobs, nil)
	defer sub.Close()

	rollback := errors.New("rollback")
	require.ErrorIs(t, writer.RunInTx(t.Context(), nil, func(ctx context.Context, tx bun.Tx) error {
		require.NoError(t, pgnotify.Notify(ctx, tx, pgnotify.ChannelJobs, "rolled-back"))
		return rollback
	}), rollback)
	require.False(t, fired(sub, 300*time.Millisecond), "a rolled-back transaction must not notify")

	tx, err := writer.BeginTx(t.Context(), nil)
	require.NoError(t, err)
	require.NoError(t, pgnotify.Notify(t.Context(), tx, pgnotify.ChannelJobs, "committed"))
	require.False(t, fired(sub, 200*time.Millisecond), "notifications wait for commit")
	require.NoError(t, tx.Commit())
	require.True(t, fired(sub, 2*time.Second))
}

func TestReconnectWakesWaitersThatMissedNotifications(t *testing.T) {
	url := testdb.NewURL(t)
	listener := pgnotifytest.Start(t, url)
	writer := testdb.Open(t, url)
	sub := listener.Subscribe(pgnotify.ChannelInbox, func(payload string) bool { return payload == "w1:1" })
	defer sub.Close()

	_, err := writer.NewRaw(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND query LIKE 'LISTEN %'`).Exec(t.Context())
	require.NoError(t, err)
	require.Eventually(t, func() bool {
		select {
		case <-listener.Ready():
			return false
		default:
			return true
		}
	}, 5*time.Second, 5*time.Millisecond, "listener should notice the disconnect")
	// Sent while nobody listens: PostgreSQL drops it.
	require.NoError(t, pgnotify.Notify(t.Context(), writer, pgnotify.ChannelInbox, "w1:1"))
	select {
	case <-listener.Ready():
	case <-time.After(10 * time.Second):
		t.Fatal("listener did not reconnect")
	}
	require.True(t, fired(sub, time.Second), "reconnect must wake every waiter to re-check")
}

func TestPayloadLimit(t *testing.T) {
	db := testdb.New(t)
	require.Error(t, pgnotify.Notify(t.Context(), db, pgnotify.ChannelInbox, string(make([]byte, 8000))))
}

func TestNilListenerSubscriptionNeverFires(t *testing.T) {
	var listener *pgnotify.Listener
	sub := listener.Subscribe(pgnotify.ChannelInbox, nil)
	sub.Close()
	require.False(t, fired(sub, 10*time.Millisecond))
}
