package api

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"sync"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/handlers"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/database"
)

// Problem responses carry text people may read. Server faults keep their
// cause in the log, never in the response: database contention (serialization
// failure, deadlock or lock timeout) answers 503 with a retry hint, work canceled
// because the client left is a closed request, and every other 5xx drops the
// wrapped error messages.
const (
	busyRetryAfterSeconds = "5"
	busyDetail            = "OpenPost is busy right now. Try again in a few seconds."
)

var installProblemDetailsOnce sync.Once

// InstallProblemDetails replaces Huma's error constructor for the process:
// every error is a problem with a stable code, and server faults drop their
// causes before that problem is built.
func InstallProblemDetails() {
	installProblemDetailsOnce.Do(func() {
		handlers.InstallProblemDetails()
		base := huma.NewErrorWithContext
		huma.NewErrorWithContext = func(ctx huma.Context, status int, msg string, errs ...error) huma.StatusError {
			return publicProblem(base, ctx, status, msg, errs...)
		}
	})
}

type problemConstructor func(huma.Context, int, string, ...error) huma.StatusError

func publicProblem(base problemConstructor, ctx huma.Context, status int, msg string, errs ...error) huma.StatusError {
	if status < http.StatusInternalServerError || len(errs) == 0 {
		return base(ctx, status, msg, errs...)
	}
	if ctx != nil && middleware.ClientClosedRequest(ctx.Context()) && onlyCanceled(errs) {
		return base(ctx, middleware.StatusClientClosedRequest, "client closed request")
	}
	causes := make([]string, 0, len(errs))
	busy := false
	for _, err := range errs {
		if err == nil {
			continue
		}
		causes = append(causes, err.Error())
		busy = busy || database.IsContention(err)
	}
	attrs := []any{"status", status, "detail", msg, "causes", causes}
	if ctx != nil {
		attrs = append(attrs, "method", ctx.Method(), "path", ctx.URL().Path)
	}
	if busy {
		slog.Warn("api request hit a busy database", attrs...)
		if ctx != nil {
			ctx.SetHeader("Retry-After", busyRetryAfterSeconds)
		}
		return base(ctx, http.StatusServiceUnavailable, busyDetail)
	}
	slog.Error("api request failed", attrs...)
	return base(ctx, status, msg)
}

// onlyCanceled keeps a real failure in the log even when the client has left.
func onlyCanceled(errs []error) bool {
	canceled := false
	for _, err := range errs {
		if err == nil {
			continue
		}
		if !errors.Is(err, context.Canceled) {
			return false
		}
		canceled = true
	}
	return canceled
}
