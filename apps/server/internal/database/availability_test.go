package database

import (
	"context"
	"os"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestLostTellsAnUnreachableDatabaseFromARefusedQuery(t *testing.T) {
	t.Parallel()
	ask := func(t *testing.T, url, query string) (context.Context, error) {
		t.Helper()
		db, err := Open(url, "all")
		require.NoError(t, err)
		t.Cleanup(func() { require.NoError(t, db.Close()) })
		ctx := TrackAvailability(t.Context())
		var one int
		return ctx, db.NewRaw(query).Scan(ctx, &one)
	}
	url := os.Getenv("OPENPOST_TEST_POSTGRES_URL")
	require.NotEmpty(t, url, "OPENPOST_TEST_POSTGRES_URL is required")

	ctx, err := ask(t, "postgres://openpost@127.0.0.1:1/openpost?sslmode=disable", "SELECT 1")
	require.Error(t, err)
	require.True(t, IsUnavailable(err), err.Error())
	require.True(t, Lost(ctx))

	ctx, err = ask(t, url, "SELECT nothing_here")
	require.Error(t, err)
	require.False(t, IsUnavailable(err), err.Error())
	require.False(t, Lost(ctx))

	// The server ends the connection, as it does while it shuts down.
	ctx, err = ask(t, url, "SELECT 1 FROM pg_terminate_backend(pg_backend_pid()), pg_sleep(5)")
	require.Error(t, err)
	require.True(t, Lost(ctx), err.Error())

	ctx, err = ask(t, url, "SELECT 1")
	require.NoError(t, err)
	require.False(t, Lost(ctx))
}
