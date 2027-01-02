package diagnostics

import (
	"context"
	"errors"
	"net/http"
	"sync/atomic"

	"github.com/openpost/backend/internal/database"
)

type statusKey struct{}

// operationDatabase stands for every request and job an unreachable database
// stopped, so one outage is one report.
const operationDatabase = "database"

// WithResponseTracking collects what RequestReport needs to know about a
// request while handlers run.
func WithResponseTracking(ctx context.Context) context.Context {
	ctx = database.TrackAvailability(ctx)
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

// RequestReport decides whether an answered request is a failure of OpenPost
// and describes it. These are not:
//   - anything below 500. An outside service that failed is answered with 424,
//     so it never gets here.
//   - 501, which says this installation does not have the feature.
//   - a status its handler announced with ExpectStatus.
//   - a request nobody waited for.
//
// An unreachable database is one report, whatever it stopped.
func RequestReport(ctx context.Context, method, route string, status int, err error) (Report, bool) {
	if status < http.StatusInternalServerError || status == http.StatusNotImplemented ||
		IsExpectedStatus(ctx, status) || errors.Is(ctx.Err(), context.Canceled) {
		return Report{}, false
	}
	if database.Lost(ctx) || database.IsUnavailable(err) {
		return DatabaseReport(), true
	}
	return Report{
		Surface: SurfaceBackend, Operation: route, ErrorCode: CodeAPI5xx,
		HTTPStatus: status, HTTPMethod: method, ErrorKind: ErrorKind(err),
	}, true
}

// DatabaseReport says that this installation cannot reach its database.
func DatabaseReport() Report {
	return Report{
		Surface: SurfaceBackend, Operation: operationDatabase, ErrorCode: CodeAPI5xx,
		HTTPStatus: http.StatusServiceUnavailable,
	}
}
