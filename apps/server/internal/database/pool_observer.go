package database

import (
	"context"
	"database/sql"
	"log/slog"
	"sync/atomic"
	"time"

	"github.com/uptrace/bun"
)

// poolCheckInterval spaces the pool checks. Reading the pool takes its lock and
// a busy pool changes state on every query, so checking each one logs the most
// exactly when the server has the least time. Waits are counted by the pool, so
// a later check still reports them.
const poolCheckInterval = 10 * time.Second

// poolWaitWarning keeps the harmless waits quiet: workers that look for work in
// the same moment wait a few milliseconds for each other.
const poolWaitWarning = time.Second

// A single query wins each interval. WaitDuration increases only once
// someone finishes waiting, possibly well after WaitCount went up.
type poolObserverHook struct {
	logger    *slog.Logger
	nextCheck atomic.Int64
	lastWait  atomic.Int64
}

func newPoolObserverHook(logger *slog.Logger) *poolObserverHook {
	return &poolObserverHook{logger: logger}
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
	h.observe(event.DB.Stats())
}

func (h *poolObserverHook) observe(stats sql.DBStats) {
	waited := stats.WaitDuration - time.Duration(h.lastWait.Swap(int64(stats.WaitDuration)))
	if waited >= poolWaitWarning {
		h.logger.Warn("database_pool_wait", "max_open", stats.MaxOpenConnections, "wait_duration", waited.String())
	}
}
