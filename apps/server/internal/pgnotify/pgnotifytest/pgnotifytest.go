// Package pgnotifytest attaches notification listeners to test databases.
package pgnotifytest

import (
	"context"
	"testing"
	"time"

	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/pgnotify"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

// New returns an isolated test database with a connected listener attached.
func New(t testing.TB) *bun.DB {
	t.Helper()
	url := testdb.NewURL(t)
	db := testdb.Open(t, url)
	Attach(t, db, url)
	return db
}

// Attach starts a listener on the database at url, attaches it to db and
// waits until it listens. Both stop when the test ends.
func Attach(t testing.TB, db *bun.DB, url string) *pgnotify.Listener {
	t.Helper()
	listener := Start(t, url)
	pgnotify.Attach(db, listener)
	t.Cleanup(func() { pgnotify.Detach(db) })
	return listener
}

// Start runs a listener on the database at url and waits until it listens.
func Start(t testing.TB, url string) *pgnotify.Listener {
	t.Helper()
	pool, err := database.OpenPool(context.Background(), url, "web")
	require.NoError(t, err)
	listener := pgnotify.New(pool)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { defer close(done); listener.Run(ctx) }()
	t.Cleanup(func() { cancel(); <-done; pool.Close() })
	select {
	case <-listener.Ready():
	case <-time.After(10 * time.Second):
		t.Fatal("notification listener did not connect")
	}
	return listener
}
