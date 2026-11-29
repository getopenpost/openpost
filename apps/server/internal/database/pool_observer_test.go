package database

import (
	"context"
	"fmt"
	"os"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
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

	var messages []string
	observer := newPoolObserver(func(format string, args ...any) {
		messages = append(messages, fmt.Sprintf(format, args...))
	})
	observer.Observe(db.Stats())
	require.Len(t, messages, 1)
	require.Contains(t, messages[0], "max_open=1")
	require.Contains(t, messages[0], "in_use=1")
	require.Contains(t, messages[0], "wait_count=1")
	require.Contains(t, messages[0], "wait_delta=1")

	observer.Observe(db.Stats())
	require.Len(t, messages, 1, "unchanged saturation must not flood logs")
}
