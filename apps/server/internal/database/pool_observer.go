package database

import (
	"context"
	"database/sql"
	"sync"
	"sync/atomic"
	"time"

	"github.com/uptrace/bun"
)

// poolCheckInterval spaces the pool checks. Reading the pool takes its lock and
// a busy pool changes state on every query, so checking each one logs the most
// exactly when the server has the least time. Waits are counted by the pool, so
// a later check still reports them.
const poolCheckInterval = 10 * time.Second

// poolObserver reports new connection waits and transitions into saturation.
// The PostgreSQL query hook calls it without a separate monitoring goroutine.
type poolObserver struct {
	mu            sync.Mutex
	logf          func(string, ...any)
	lastWaitCount int64
	saturated     bool
}

func newPoolObserver(logf func(string, ...any)) *poolObserver {
	return &poolObserver{logf: logf}
}

type poolObserverHook struct {
	observer  *poolObserver
	nextCheck atomic.Int64
}

func newPoolObserverHook(logf func(string, ...any)) *poolObserverHook {
	return &poolObserverHook{observer: newPoolObserver(logf)}
}

func (h *poolObserverHook) BeforeQuery(ctx context.Context, _ *bun.QueryEvent) context.Context {
	return ctx
}

func (h *poolObserverHook) AfterQuery(_ context.Context, event *bun.QueryEvent) {
	now := time.Now().UnixNano()
	next := h.nextCheck.Load()
	if now < next || !h.nextCheck.CompareAndSwap(next, now+int64(poolCheckInterval)) {
		return
	}
	h.observer.Observe(event.DB.Stats())
}

func (o *poolObserver) Observe(stats sql.DBStats) {
	if o == nil || o.logf == nil {
		return
	}

	o.mu.Lock()
	waitDelta := stats.WaitCount - o.lastWaitCount
	if waitDelta < 0 {
		waitDelta = stats.WaitCount
	}
	isSaturated := stats.MaxOpenConnections > 0 && stats.InUse >= stats.MaxOpenConnections
	shouldReport := waitDelta > 0 || isSaturated && !o.saturated
	o.lastWaitCount = stats.WaitCount
	o.saturated = isSaturated
	if !shouldReport {
		o.mu.Unlock()
		return
	}
	o.mu.Unlock()

	o.logf(
		"database connection pool pressure: max_open=%d open=%d in_use=%d idle=%d wait_count=%d wait_delta=%d wait_duration=%s",
		stats.MaxOpenConnections,
		stats.OpenConnections,
		stats.InUse,
		stats.Idle,
		stats.WaitCount,
		waitDelta,
		stats.WaitDuration,
	)
}
