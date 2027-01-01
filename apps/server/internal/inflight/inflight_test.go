package inflight

import (
	"context"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/stretchr/testify/require"
)

func TestPoolBoundsEachCallerAndTheProcess(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		pool := New(Limits{Total: 3, PerCaller: 2, WaitingPerCaller: 50})
		var running, peak atomic.Int64
		perCaller := map[string]*atomic.Int64{"a": {}, "b": {}, "c": {}}
		var wg sync.WaitGroup
		for caller, active := range perCaller {
			for range 40 {
				wg.Go(func() {
					release, err := pool.Acquire(t.Context(), caller, 1)
					if !assertNoError(t, err) {
						return
					}
					defer release()
					if active.Add(1) > 2 {
						t.Errorf("caller %s exceeded its own limit", caller)
					}
					if now := running.Add(1); now > peak.Load() {
						peak.Store(now)
					}
					time.Sleep(time.Millisecond)
					running.Add(-1)
					active.Add(-1)
				})
			}
		}
		wg.Wait()
		require.EqualValues(t, 3, peak.Load(), "the pool should be used fully and never beyond its total")
		require.Empty(t, pool.callers, "idle callers should not be remembered")
		require.Zero(t, pool.used)
	})
}

func TestPoolKeepsRoomForOtherCallers(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		pool := New(Limits{Total: 3, PerCaller: 2, WaitingPerCaller: 1})
		first := acquire(t, pool, "busy", 2)
		queued := make(chan error, 1)
		go func() {
			release, err := pool.Acquire(t.Context(), "busy", 2)
			if err == nil {
				release()
			}
			queued <- err
		}()
		synctest.Wait()

		_, err := pool.Acquire(t.Context(), "busy", 1)
		require.ErrorIs(t, err, ErrBusy, "a caller's queue is bounded")

		other := acquire(t, pool, "other", 1)
		other()
		first()
		require.NoError(t, <-queued)
	})
}

func TestPoolDoesNotStarveALargeRequest(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		pool := New(Limits{Total: 4, PerCaller: 4, WaitingPerCaller: 4})
		small := acquire(t, pool, "small", 1)
		var order []string
		done := make(chan struct{}, 2)
		start := func(caller string, units int64) {
			go func() {
				release, err := pool.Acquire(t.Context(), caller, units)
				if assertNoError(t, err) {
					order = append(order, caller)
					release()
				}
				done <- struct{}{}
			}()
			synctest.Wait()
		}
		start("large", 4)
		start("late", 1)
		require.Empty(t, order, "a later small request must not pass the large one")
		small()
		<-done
		<-done
		require.Equal(t, []string{"large", "late"}, order)
	})
}

func TestPoolReturnsUnitsWhenAWaiterGivesUp(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		pool := New(Limits{Total: 1, PerCaller: 1, WaitingPerCaller: 2})
		held := acquire(t, pool, "a", 1)
		ctx, cancel := context.WithTimeout(t.Context(), time.Second)
		defer cancel()
		_, err := pool.Acquire(ctx, "b", 1)
		require.ErrorIs(t, err, context.DeadlineExceeded)
		held()
		held() // Releasing twice must not free somebody else's units.
		again := acquire(t, pool, "b", 1)
		_, err = pool.Acquire(ctx, "c", 1)
		require.ErrorIs(t, err, context.DeadlineExceeded)
		again()
		require.Zero(t, pool.used)
		require.Empty(t, pool.callers)
	})
}

func TestPoolRefusesWorkItCannotAccountFor(t *testing.T) {
	pool := New(Limits{Total: 8, PerCaller: 4, WaitingPerCaller: 1})
	_, err := pool.Acquire(t.Context(), "", 1)
	require.ErrorIs(t, err, ErrNoCaller)
	for _, units := range []int64{0, -1, 5} {
		_, err = pool.Acquire(t.Context(), "a", units)
		require.ErrorIs(t, err, ErrTooLarge)
	}
	require.Empty(t, pool.callers)
}

func acquire(t *testing.T, pool *Pool, caller string, units int64) func() {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), time.Second)
	defer cancel()
	release, err := pool.Acquire(ctx, caller, units)
	require.NoError(t, err)
	return release
}

func assertNoError(t *testing.T, err error) bool {
	t.Helper()
	if err != nil {
		t.Errorf("unexpected error: %v", err)
	}
	return err == nil
}
