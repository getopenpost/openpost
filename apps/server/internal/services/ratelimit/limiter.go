package ratelimit

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/uptrace/bun"
)

// ErrLimited says that the caller has used up the rule's allowance.
var ErrLimited = errors.New("rate limit reached")

// ErrNoCaller refuses a request that does not say whose allowance it uses.
var ErrNoCaller = errors.New("rate limit has no caller")

// Rule is an allowance each caller has for themselves.
type Rule struct {
	Name   string
	Limit  int
	Window time.Duration
}

// Per is a Rule written in the order people say it: login, 20 in 15 minutes.
func Per(name string, limit int, window time.Duration) Rule {
	return Rule{Name: name, Limit: limit, Window: window}
}

// Budget is spending that everybody shares, such as the requests one API key
// may make. PerCaller is the part one caller can use and must leave some over.
type Budget struct {
	Name      string
	Total     int
	PerCaller int
	Window    time.Duration
}

// everybody holds the shared part of a Budget. It is not a caller anyone can
// build, so it cannot stand in for a missing identity.
var everybody = Caller{kind: "everybody", id: "everybody"}

type Limiter struct {
	db          *bun.DB
	mu          sync.Mutex
	buckets     map[string]*bucket
	lastCleanup time.Time
}

type bucket struct {
	windowStart time.Time
	window      time.Duration
	count       int
	lastSeen    time.Time
}

const (
	cleanupInterval = time.Minute
	cleanupTimeout  = 10 * time.Minute
)

// New counts in this process only. Use it where the limit protects this
// process, such as the CPU of a preview render: another replica has its own
// CPU, and the count needs no database round trip.
func New() *Limiter {
	return &Limiter{
		buckets:     make(map[string]*bucket),
		lastCleanup: time.Now().UTC(),
	}
}

// NewShared uses an atomic database counter across all web replicas. Use it
// where replicas must not multiply the limit: guesses at a secret, email we
// send, and quota or money spent at another service. Keys are hashed so
// credentials, email addresses and IPs are not stored in this table.
func NewShared(db *bun.DB) *Limiter { l := New(); l.db = db; return l }

func (l *Limiter) countShared(ctx context.Context, key string, limit int, window time.Duration) error {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	now := time.Now().UTC()
	digest := sha256.Sum256([]byte(key))
	hashed := hex.EncodeToString(digest[:])
	result, err := l.db.NewRaw(`INSERT INTO auth_rate_limits (key_hash, expires_at, attempts) VALUES (?, ?, 1)
 ON CONFLICT (key_hash) DO UPDATE SET
 attempts = CASE WHEN auth_rate_limits.expires_at <= ? THEN 1 ELSE auth_rate_limits.attempts + 1 END,
 expires_at = CASE WHEN auth_rate_limits.expires_at <= ? THEN excluded.expires_at ELSE auth_rate_limits.expires_at END
 WHERE auth_rate_limits.expires_at <= ? OR auth_rate_limits.attempts < ?`, hashed, now.Add(window).UnixMilli(), now.UnixMilli(), now.UnixMilli(), now.UnixMilli(), limit).Exec(ctx)
	if err != nil {
		return fmt.Errorf("count rate limit: %w", err)
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("count rate limit: %w", err)
	}
	if affected != 1 {
		return ErrLimited
	}
	l.mu.Lock()
	cleanup := now.Sub(l.lastCleanup) >= cleanupInterval
	if cleanup {
		l.lastCleanup = now
	}
	l.mu.Unlock()
	if cleanup {
		_, _ = l.db.NewRaw("DELETE FROM auth_rate_limits WHERE expires_at < ?", now.Add(-cleanupTimeout).UnixMilli()).Exec(ctx)
	}
	return nil
}

// Allow counts one use by caller and reports whether the rule still has room.
// A nil limiter, an incomplete rule and a caller without an identity are refused.
func (l *Limiter) Allow(rule Rule, caller Caller) bool {
	return l.Take(context.Background(), rule, caller) == nil
}

// Take is Allow for work that can be tried again later. Only ErrLimited means
// that the allowance is used up. Any other error means that the use could not be
// counted, which is no reason to turn the caller away for good.
func (l *Limiter) Take(ctx context.Context, rule Rule, caller Caller) error {
	if !caller.Identified() {
		return ErrNoCaller
	}
	if l == nil || rule.Name == "" || rule.Limit <= 0 || rule.Window <= 0 {
		return errors.New("rate limit is not set up")
	}
	key := rule.Name + "\x00" + caller.kind + "\x00" + caller.id
	if l.db != nil {
		return l.countShared(ctx, key, rule.Limit, rule.Window)
	}
	return l.countHere(key, rule.Limit, rule.Window)
}

// Spend takes one unit for caller from every budget given, such as the hour and
// the month of one key. The caller's own parts are checked first, so a caller
// who is over any of them takes nothing more from the others.
func (l *Limiter) Spend(caller Caller, budgets ...Budget) bool {
	for _, budget := range budgets {
		if budget.PerCaller >= budget.Total || !l.Allow(Per(budget.Name, budget.PerCaller, budget.Window), caller) {
			return false
		}
	}
	for _, budget := range budgets {
		if !l.Allow(Per(budget.Name, budget.Total, budget.Window), everybody) {
			return false
		}
	}
	return len(budgets) > 0
}

func (l *Limiter) countHere(key string, limit int, window time.Duration) error {
	now := time.Now().UTC()
	l.mu.Lock()
	defer l.mu.Unlock()

	if now.Sub(l.lastCleanup) >= cleanupInterval {
		l.cleanup(now)
		l.lastCleanup = now
	}

	current, ok := l.buckets[key]
	if !ok || now.Sub(current.windowStart) >= window {
		l.buckets[key] = &bucket{
			windowStart: now,
			window:      window,
			count:       1,
			lastSeen:    now,
		}
		return nil
	}

	if current.count >= limit {
		return ErrLimited
	}

	current.count++
	current.lastSeen = now
	return nil
}

func (l *Limiter) cleanup(now time.Time) {
	for key, b := range l.buckets {
		if now.Sub(b.windowStart) >= b.window && now.Sub(b.lastSeen) > cleanupTimeout {
			delete(l.buckets, key)
		}
	}
}
