// Package inflight bounds work that holds memory, a process or a connection
// while it runs. A rate limit counts how often something starts; a Pool bounds
// how much of it exists at once, for the whole process and for each caller.
package inflight

import (
	"container/list"
	"context"
	"errors"
	"sync"
	"time"
)

var (
	// ErrNoCaller means the work has no identity to account it to. Shared
	// fallbacks such as "unknown" would let strangers use up each other's share.
	ErrNoCaller = errors.New("inflight: caller identity is required")
	// ErrTooLarge means the request can never fit, however long it waits.
	ErrTooLarge = errors.New("inflight: request exceeds the pool's limit")
	// ErrBusy means the caller already has as many requests waiting as allowed.
	ErrBusy = errors.New("inflight: too many requests are already waiting")
)

// Limits describe a Pool. Units are the caller's choice: bytes held, or one
// per running process.
type Limits struct {
	// Total is the number of units in use across the process.
	Total int64
	// PerCaller is the number of units one caller may use. It must be below
	// Total for other callers to always have room.
	PerCaller int64
	// WaitingPerCaller is how many requests of one caller may queue. Further
	// ones fail with ErrBusy at once instead of holding a connection open.
	WaitingPerCaller int
}

// Pool hands out units in arrival order, passing over callers that are at
// their own limit. The zero value is not usable; call New.
type Pool struct {
	limits Limits

	mu      sync.Mutex
	used    int64
	callers map[string]*callerUse
	queue   list.List // of *request
}

type callerUse struct {
	used    int64
	waiting int
}

type request struct {
	caller string
	units  int64
	ready  chan struct{}
}

// New panics on limits that could never admit work, because pools are built
// from constants at startup.
func New(limits Limits) *Pool {
	if limits.PerCaller <= 0 || limits.Total < limits.PerCaller || limits.WaitingPerCaller < 0 {
		panic("inflight: invalid limits")
	}
	return &Pool{limits: limits, callers: map[string]*callerUse{}}
}

// Acquire waits until the units fit within both limits. The returned release
// is never nil when err is nil and may be called more than once.
func (p *Pool) Acquire(ctx context.Context, caller string, units int64) (release func(), err error) {
	r, err := p.reserve(ctx, caller, units)
	if err != nil {
		return nil, err
	}
	return r.Release, nil
}

// Reservation tracks units in use until the last consumer releases them.
type Reservation struct {
	pool   *Pool
	caller string
	units  int64 // protected by pool.mu
}

// ReserveBriefly gives short operations time to finish without tying up
// connections indefinitely. Caller cancellation still takes precedence.
func (p *Pool) ReserveBriefly(ctx context.Context, caller string, units int64) (*Reservation, error) {
	wait, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	r, err := p.reserve(wait, caller, units)
	if err == context.DeadlineExceeded && ctx.Err() == nil {
		return nil, ErrBusy
	}
	return r, err
}

func (p *Pool) reserve(ctx context.Context, caller string, units int64) (*Reservation, error) {
	switch {
	case caller == "":
		return nil, ErrNoCaller
	case units <= 0 || units > p.limits.PerCaller:
		return nil, ErrTooLarge
	case ctx.Err() != nil:
		return nil, ctx.Err()
	}

	p.mu.Lock()
	use := p.callers[caller]
	if use == nil {
		use = &callerUse{}
		p.callers[caller] = use
	}
	// A caller's own earlier requests go first; others waiting for their own
	// limit do not hold this one up.
	if use.waiting == 0 && !p.someoneAheadLocked() && p.fitsLocked(use, units) {
		p.takeLocked(use, units)
		p.mu.Unlock()
		return &Reservation{pool: p, caller: caller, units: units}, nil
	}
	if use.waiting >= p.limits.WaitingPerCaller {
		p.forgetIdleLocked(caller, use)
		p.mu.Unlock()
		return nil, ErrBusy
	}
	use.waiting++
	waiting := &request{caller: caller, units: units, ready: make(chan struct{})}
	position := p.queue.PushBack(waiting)
	p.mu.Unlock()

	select {
	case <-waiting.ready:
		return &Reservation{pool: p, caller: caller, units: units}, nil
	case <-ctx.Done():
		p.mu.Lock()
		defer p.mu.Unlock()
		select {
		case <-waiting.ready:
			// Admitted while giving up: hand the units straight back.
			p.giveBackLocked(caller, units)
		default:
			p.queue.Remove(position)
			use.waiting--
			p.forgetIdleLocked(caller, use)
			p.admitLocked()
		}
		return nil, ctx.Err()
	}
}

// someoneAheadLocked reports whether a queued request only waits for room in
// the whole pool. Letting a later one pass it could starve large requests.
func (p *Pool) someoneAheadLocked() bool {
	for element := p.queue.Front(); element != nil; element = element.Next() {
		waiting := element.Value.(*request)
		if p.callers[waiting.caller].used+waiting.units <= p.limits.PerCaller {
			return true
		}
	}
	return false
}

func (p *Pool) fitsLocked(use *callerUse, units int64) bool {
	return units <= p.limits.Total-p.used && units <= p.limits.PerCaller-use.used
}

func (p *Pool) takeLocked(use *callerUse, units int64) {
	p.used += units
	use.used += units
}

// Shrink returns unused capacity without giving up the units still held.
func (r *Reservation) Shrink(units int64) {
	r.pool.mu.Lock()
	defer r.pool.mu.Unlock()
	if units >= 0 && units < r.units {
		r.pool.giveBackLocked(r.caller, r.units-units)
		r.units = units
	}
}

// Release returns the remaining units. Repeated calls are safe.
func (r *Reservation) Release() { r.Shrink(0) }

func (p *Pool) giveBackLocked(caller string, units int64) {
	use := p.callers[caller]
	p.used -= units
	use.used -= units
	p.forgetIdleLocked(caller, use)
	p.admitLocked()
}

func (p *Pool) forgetIdleLocked(caller string, use *callerUse) {
	if use.used == 0 && use.waiting == 0 {
		delete(p.callers, caller)
	}
}

// admitLocked starts queued requests in order. One that only lacks room in the
// whole pool stops the scan, so smaller requests cannot keep passing it.
func (p *Pool) admitLocked() {
	for element := p.queue.Front(); element != nil; {
		next := element.Next()
		waiting := element.Value.(*request)
		use := p.callers[waiting.caller]
		if waiting.units <= p.limits.PerCaller-use.used {
			if waiting.units > p.limits.Total-p.used {
				return
			}
			p.takeLocked(use, waiting.units)
			use.waiting--
			p.queue.Remove(element)
			close(waiting.ready)
		}
		element = next
	}
}
