package database

import (
	"context"
	"database/sql/driver"
	"errors"
	"io"
	"net"
	"strings"
	"sync/atomic"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/uptrace/bun"
)

type availabilityKey struct{}

// TrackAvailability lets Lost say whether work under ctx failed to reach the
// database, even when the code in between replaced the error with its own.
func TrackAvailability(ctx context.Context) context.Context {
	return context.WithValue(ctx, availabilityKey{}, new(atomic.Bool))
}

// Lost reports whether a query under ctx could not reach the database.
func Lost(ctx context.Context) bool {
	lost, ok := ctx.Value(availabilityKey{}).(*atomic.Bool)
	return ok && lost.Load()
}

// IsUnavailable reports an error that says the database cannot be reached or
// is not taking connections, as opposed to a query it refused.
func IsUnavailable(err error) bool {
	if err == nil || errors.Is(err, context.Canceled) {
		return false
	}
	code := ErrorCode(err)
	switch {
	case strings.HasPrefix(code, "08"), // connection exceptions
		code == "53300",                                   // too many connections
		code == "57P01", code == "57P02", code == "57P03": // shutting down or starting
		return true
	}
	return errors.As(err, new(*pgconn.ConnectError)) || errors.Is(err, driver.ErrBadConn)
}

// availabilityHook marks the work a query belongs to when the query could not
// reach the database. Only here is a bare network error known to be about it.
type availabilityHook struct{}

func (availabilityHook) BeforeQuery(ctx context.Context, _ *bun.QueryEvent) context.Context {
	return ctx
}

func (availabilityHook) AfterQuery(ctx context.Context, event *bun.QueryEvent) {
	lost, ok := ctx.Value(availabilityKey{}).(*atomic.Bool)
	if ok && event.Err != nil && (IsUnavailable(event.Err) || connectionBroke(event.Err)) {
		lost.Store(true)
	}
}

// connectionBroke leaves out timeouts and cancellations, which end slow
// queries on a healthy connection too.
func connectionBroke(err error) bool {
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return false
	}
	var network net.Error
	return errors.Is(err, io.ErrUnexpectedEOF) || (errors.As(err, &network) && !network.Timeout())
}
