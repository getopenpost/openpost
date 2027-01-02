package database

import (
	"bytes"
	"context"
	"log/slog"
	"os"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func TestPoolObserverReportsConnectionPressureOncePerChange(t *testing.T) {
	url := os.Getenv("OPENPOST_TEST_POSTGRES_URL")
	if url == "" {
		t.Fatal("OPENPOST_TEST_POSTGRES_URL is required")
	}
	db, err := Open(url, "all")
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, db.Close()) })
	db.SetMaxOpenConns(1)

	conn, err := db.Conn(t.Context())
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, conn.Close()) })

	waitCtx, cancel := context.WithTimeout(t.Context(), 20*time.Millisecond)
	defer cancel()
	_, err = db.Conn(waitCtx)
	require.ErrorIs(t, err, context.DeadlineExceeded)

	var logs bytes.Buffer
	observer := newPoolObserverHook(slog.New(slog.NewTextHandler(&logs, nil)))
	stats := db.Stats()
	observer.observe(stats)
	require.Contains(t, logs.String(), "max_open=1")
	require.Contains(t, logs.String(), "wait_duration="+stats.WaitDuration.String())
	logs.Reset()
	observer.observe(stats)
	require.Empty(t, logs.String())
	stats.WaitDuration += 3 * time.Millisecond
	observer.observe(stats)
	require.Contains(t, logs.String(), "wait_duration=3ms")
}

func TestPoolObserverHookChecksABusyPoolOncePerInterval(t *testing.T) {
	db := openSingleConnection(t, "")
	var logs bytes.Buffer
	db.AddQueryHook(newPoolObserverHook(slog.New(slog.NewTextHandler(&logs, nil))))

	// One connection is saturated by every query it runs, and idle in between.
	require.NoError(t, db.RunInTx(t.Context(), nil, func(ctx context.Context, tx bun.Tx) error {
		for range 50 {
			if _, err := tx.NewRaw("SELECT 1").Exec(ctx); err != nil {
				return err
			}
		}
		return nil
	}))
	require.Empty(t, logs.String(), "using the last connection did not delay anyone")
}
