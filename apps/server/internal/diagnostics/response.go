package diagnostics

import (
	"context"
	"sync/atomic"
)

type statusKey struct{}

// WithResponseTracking lets a handler distinguish a documented, expected
// response from an unexpected server failure with the very same status.
func WithResponseTracking(ctx context.Context) context.Context {
	return context.WithValue(ctx, statusKey{}, new(atomic.Int64))
}

// ExpectStatus marks only the specific outcome the handler is about to return.
// Never take the marker from request data or from the response code alone.
func ExpectStatus(ctx context.Context, status int) {
	if marker, ok := ctx.Value(statusKey{}).(*atomic.Int64); ok {
		marker.Store(int64(status))
	}
}

func IsExpectedStatus(ctx context.Context, status int) bool {
	marker, ok := ctx.Value(statusKey{}).(*atomic.Int64)
	return ok && status >= 500 && marker.Load() == int64(status)
}
