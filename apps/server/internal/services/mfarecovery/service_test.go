package mfarecovery

import (
	"context"
	"database/sql"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

// synchronizeRecoveryCodeReadsHook holds each successful reader of the
// recovery-code table in AfterQuery until two readers have finished. bun calls
// AfterQuery after the row has been scanned, so both reads have their result in
// hand before either consumer can issue its write. The production conditional
// UPDATE never issues a SELECT and is unaffected.
type synchronizeRecoveryCodeReadsHook struct {
	mu       sync.Mutex
	arrivals int
	release  chan struct{}
}

func (*synchronizeRecoveryCodeReadsHook) BeforeQuery(ctx context.Context, _ *bun.QueryEvent) context.Context {
	return ctx
}

func (hook *synchronizeRecoveryCodeReadsHook) AfterQuery(ctx context.Context, event *bun.QueryEvent) {
	if event.Err != nil || event.Operation() != "SELECT" || !strings.Contains(event.Query, "user_mfa_recovery_codes") {
		return
	}

	hook.mu.Lock()
	hook.arrivals++
	if hook.arrivals == 2 {
		close(hook.release)
	}
	hook.mu.Unlock()

	select {
	case <-hook.release:
	case <-ctx.Done():
	}
}

func TestConsumeIsSingleUseAndReplacementRevokesTheOldBatch(t *testing.T) {
	t.Parallel()

	db := newRecoveryTestDB(t)
	service := NewService(db)
	ctx := context.Background()
	now := time.Now().UTC()

	first, err := service.Generate()
	require.NoError(t, err)
	require.NoError(t, db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		return service.ReplaceWithDB(txCtx, tx, "user-1", first, now)
	}))

	remaining, err := service.CountRemaining(ctx, "user-1")
	require.NoError(t, err)
	require.Equal(t, CodeCount, remaining)

	consumed, err := service.ConsumeWithDB(ctx, db, "user-1", first.Codes[0], now.Add(time.Second))
	require.NoError(t, err)
	require.True(t, consumed)
	consumed, err = service.ConsumeWithDB(ctx, db, "user-1", first.Codes[0], now.Add(2*time.Second))
	require.NoError(t, err)
	require.False(t, consumed)

	second, err := service.Generate()
	require.NoError(t, err)
	require.NoError(t, db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		return service.ReplaceWithDB(txCtx, tx, "user-1", second, now.Add(3*time.Second))
	}))

	consumed, err = service.ConsumeWithDB(ctx, db, "user-1", first.Codes[1], now.Add(4*time.Second))
	require.NoError(t, err)
	require.False(t, consumed)
	consumed, err = service.ConsumeWithDB(ctx, db, "user-1", second.Codes[0], now.Add(4*time.Second))
	require.NoError(t, err)
	require.True(t, consumed)
}

func TestConcurrentConsumeAllowsExactlyOneAttempt(t *testing.T) {
	t.Parallel()

	db := newRecoveryTestDB(t)
	// A single-connection pool serializes both attempts and hides a
	// check-then-write Consume, so this test needs real concurrent connections.
	db.SetMaxOpenConns(4)
	service := NewService(db)
	ctx := context.Background()
	now := time.Now().UTC()
	set, err := service.Generate()
	require.NoError(t, err)
	require.NoError(t, db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		return service.ReplaceWithDB(txCtx, tx, "user-1", set, now)
	}))

	db.AddQueryHook(&synchronizeRecoveryCodeReadsHook{release: make(chan struct{})})

	start := make(chan struct{})
	results := make(chan bool, 2)
	errors := make(chan error, 2)
	consumeCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	for range 2 {
		go func() {
			<-start
			consumed, consumeErr := service.ConsumeWithDB(consumeCtx, db, "user-1", set.Codes[0], now.Add(time.Second))
			results <- consumed
			errors <- consumeErr
		}()
	}
	close(start)
	successes := 0
	for range 2 {
		require.NoError(t, <-errors)
		if <-results {
			successes++
		}
	}
	require.Equal(t, 1, successes)
}

func newRecoveryTestDB(t *testing.T) *bun.DB {
	t.Helper()
	db := testdb.New(t)
	ctx := context.Background()
	_, err := db.NewInsert().Model(&models.User{ID: "user-1", Email: "user@example.com"}).Exec(ctx)
	require.NoError(t, err)
	return db
}
