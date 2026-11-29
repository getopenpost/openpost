package api

import (
	"log/slog"
	"net/http"
	"strings"
	"sync"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/handlers"
)

// Problem responses carry text people may read. Server faults keep their
// cause in the log, never in the response: a busy database answers 503 with a
// retry hint, and every other 5xx drops the wrapped error messages.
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
	causes := make([]string, 0, len(errs))
	busy := false
	for _, err := range errs {
		if err == nil {
			continue
		}
		causes = append(causes, err.Error())
		busy = busy || isDatabaseBusy(err)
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

func isDatabaseBusy(err error) bool {
	message := strings.ToLower(err.Error())
	return strings.Contains(message, "database is locked") ||
		strings.Contains(message, "database table is locked") ||
		strings.Contains(message, "sqlite_busy")
}
