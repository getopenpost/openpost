// Package pgnotify carries PostgreSQL NOTIFY wake-ups to in-process waiters.
//
// One Listener per process holds a dedicated connection that LISTENs on every
// OpenPost channel and fans notifications out to subscribers. A notification
// means "check now", never the data itself: NOTIFY is lost while the listener
// is disconnected, so every (re)connect wakes every subscriber once, and
// waiters keep a slow safety re-check of their own.
package pgnotify

import (
	"context"
	"errors"
	"fmt"
	"log"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/uptrace/bun"
)

// Channels. Payloads are short ids; PostgreSQL caps them at 8000 bytes.
const (
	// ChannelInbox carries "<workspace id>:<revision>" for inbox journal heads.
	ChannelInbox = "op_inbox"
	// ChannelJobs carries a job type when a job becomes pending (trigger on jobs).
	ChannelJobs = "op_jobs"
	// ChannelEditorAgent carries "s:<session id>" or "r:<request id>".
	ChannelEditorAgent = "op_editor"
	// ChannelGrants carries an OAuth grant id when a refresh lease ends.
	ChannelGrants = "op_grant"
	// ChannelInboxCollect carries a workspace or account id when foreground
	// inbox activity or a collection schedule changes.
	ChannelInboxCollect = "op_collect"
	// ChannelPlanning carries a planning run id when the run is cancelled.
	ChannelPlanning = "op_planning"
)

var channels = []string{ChannelInbox, ChannelJobs, ChannelEditorAgent, ChannelGrants, ChannelInboxCollect, ChannelPlanning}

const maxPayloadBytes = 7999

var errPayloadTooLarge = errors.New("notification payload exceeds 8000 bytes")

// Notify queues a notification in db's transaction. PostgreSQL delivers it only
// when the transaction commits and drops it on rollback; outside a
// transaction it is sent at once.
func Notify(ctx context.Context, db bun.IDB, channel, payload string) error {
	if len(payload) > maxPayloadBytes {
		return errPayloadTooLarge
	}
	_, err := db.NewRaw("SELECT pg_notify(?, ?)", channel, payload).Exec(ctx)
	return err
}

// Listener owns the LISTEN connection of one process.
type Listener struct {
	pool       *pgxpool.Pool
	minBackoff time.Duration
	maxBackoff time.Duration

	mu    sync.Mutex
	subs  map[string]map[*Subscription]struct{}
	ready chan struct{}
}

// New returns a listener on pool. Call Run to connect.
func New(pool *pgxpool.Pool) *Listener {
	return &Listener{
		pool:       pool,
		minBackoff: 100 * time.Millisecond,
		maxBackoff: 10 * time.Second,
		subs:       map[string]map[*Subscription]struct{}{},
		ready:      make(chan struct{}),
	}
}

// Subscription signals C when a matching notification arrives or the listener
// reconnects. C has a buffer of one, so a signal that arrives while the
// subscriber is reading the database is kept for its next wait.
type Subscription struct {
	C        <-chan struct{}
	c        chan struct{}
	channel  string
	match    func(string) bool
	listener *Listener
}

// Subscribe registers a waiter on channel. match filters payloads; nil
// matches every payload. Subscribe before reading state, so a change committed
// between the read and the wait still wakes the waiter. A nil listener returns
// a subscription that never fires, leaving the caller's safety re-check.
func (l *Listener) Subscribe(channel string, match func(payload string) bool) *Subscription {
	c := make(chan struct{}, 1)
	sub := &Subscription{C: c, c: c, channel: channel, match: match, listener: l}
	if l == nil {
		return sub
	}
	l.mu.Lock()
	if l.subs[channel] == nil {
		l.subs[channel] = map[*Subscription]struct{}{}
	}
	l.subs[channel][sub] = struct{}{}
	l.mu.Unlock()
	return sub
}

// Close removes the subscription. It is safe to call more than once.
func (s *Subscription) Close() {
	if s == nil || s.listener == nil {
		return
	}
	s.listener.mu.Lock()
	delete(s.listener.subs[s.channel], s)
	s.listener.mu.Unlock()
}

func (s *Subscription) signal() {
	select {
	case s.c <- struct{}{}:
	default:
	}
}

// Ready is closed while the listener is connected and listening.
func (l *Listener) Ready() <-chan struct{} {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.ready
}

func (l *Listener) dispatch(channel, payload string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	for sub := range l.subs[channel] {
		if sub.match == nil || sub.match(payload) {
			sub.signal()
		}
	}
}

// connected wakes every subscriber: notifications sent while the listener
// was away are lost, so each waiter must re-check its state.
func (l *Listener) connected() {
	l.mu.Lock()
	defer l.mu.Unlock()
	close(l.ready)
	for _, subs := range l.subs {
		for sub := range subs {
			sub.signal()
		}
	}
}

func (l *Listener) disconnected() {
	l.mu.Lock()
	defer l.mu.Unlock()
	select {
	case <-l.ready:
		l.ready = make(chan struct{})
	default:
	}
}

// Run listens until ctx ends, reconnecting with capped exponential backoff.
func (l *Listener) Run(ctx context.Context) {
	backoff := l.minBackoff
	for ctx.Err() == nil {
		listened, err := l.listen(ctx)
		l.disconnected()
		if ctx.Err() != nil {
			return
		}
		if listened {
			backoff = l.minBackoff
		}
		log.Printf("PostgreSQL notification listener disconnected, retrying in %s: %v", backoff, err)
		timer := time.NewTimer(backoff)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
		backoff = min(backoff*2, l.maxBackoff)
	}
}

func (l *Listener) listen(ctx context.Context) (bool, error) {
	pooled, err := l.pool.Acquire(ctx)
	if err != nil {
		return false, err
	}
	// The connection leaves the pool for good: its lifetime limits and idle
	// checks must not close a LISTEN session.
	conn := pooled.Hijack()
	defer func() { _ = conn.Close(context.WithoutCancel(ctx)) }()
	statements := make([]string, len(channels))
	for i, channel := range channels {
		statements[i] = "LISTEN " + pgx.Identifier{channel}.Sanitize()
	}
	if _, err := conn.Exec(ctx, strings.Join(statements, "; ")); err != nil {
		return false, fmt.Errorf("listen: %w", err)
	}
	l.connected()
	for {
		notification, err := conn.WaitForNotification(ctx)
		if err != nil {
			return true, err
		}
		l.dispatch(notification.Channel, notification.Payload)
	}
}

// listeners maps database handles to the listener of their database, so
// services that hold only a *bun.DB find the process listener, and tests can
// attach one per test database.
var listeners sync.Map

// Attach makes l the listener for db until Detach.
func Attach(db *bun.DB, l *Listener) { listeners.Store(db, l) }

// Detach removes db's listener.
func Detach(db *bun.DB) { listeners.Delete(db) }

// Of returns db's listener, or nil when none is attached.
func Of(db *bun.DB) *Listener {
	if l, ok := listeners.Load(db); ok {
		return l.(*Listener)
	}
	return nil
}

// Wait blocks until sub fires, timeout elapses or ctx ends. It returns
// ctx.Err() only when ctx ended.
func Wait(ctx context.Context, sub *Subscription, timeout time.Duration) error {
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-sub.C:
	case <-timer.C:
	}
	return nil
}
