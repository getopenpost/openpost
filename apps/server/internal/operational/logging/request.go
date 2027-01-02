package logging

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"path"
	"strings"

	"github.com/labstack/echo/v4"
	"github.com/labstack/echo/v4/middleware"
	"github.com/openpost/backend/internal/netguard"
)

// requestConsumerClass keeps API reachability evidence low-cardinality and
// avoids retaining full User-Agent strings. It is an operational hint, not an
// authentication or billing boundary, because callers control the header.
func requestConsumerClass(route, userAgent, clientHint string) string {
	route = strings.ToLower(strings.TrimSpace(route))
	userAgent = strings.ToLower(strings.TrimSpace(userAgent))

	switch {
	case clientHint == "native":
		return "native"
	case strings.HasPrefix(userAgent, "openpost-cli/"):
		return "cli"
	case strings.HasPrefix(userAgent, "openpost-mcp-media/"):
		return "mcp-media"
	case strings.HasPrefix(userAgent, "openpost-mcp/") || strings.HasPrefix(route, "/api/v1/mcp"):
		return "mcp"
	case strings.HasPrefix(userAgent, "n8n-nodes-openpost/"):
		return "n8n"
	case strings.Contains(userAgent, "mozilla/"):
		return "web"
	default:
		return "api"
	}
}

const StaticAssetKey = "openpost.static_asset"

func RequestLogger() echo.MiddlewareFunc {
	return middleware.RequestLoggerWithConfig(middleware.RequestLoggerConfig{
		BeforeNextFunc: func(c echo.Context) {
			r := c.Request()
			c.SetRequest(r.WithContext(context.WithValue(r.Context(), causeKey{}, new(error))))
		},
		LogLatency:      true,
		LogRemoteIP:     true,
		LogMethod:       true,
		LogURIPath:      true,
		LogRoutePath:    true,
		LogRequestID:    true,
		LogUserAgent:    true,
		LogStatus:       true,
		LogError:        true,
		LogResponseSize: true,
		HandleError:     true,
		LogValuesFunc: func(c echo.Context, values middleware.RequestLoggerValues) error {
			route := values.RoutePath
			if route == "" {
				route = "unmatched"
			}
			status := values.Status
			if status == 0 {
				status = http.StatusOK
			}
			if omitRequest(c, route, values.URIPath, status) {
				return nil
			}
			level := slog.LevelInfo
			cause := values.Error
			if status >= http.StatusInternalServerError {
				level = slog.LevelError
				if tracked := responseCause(c.Request().Context()); cause == nil && tracked != nil {
					cause = tracked
				}
				if cause == nil {
					cause = errors.New(http.StatusText(status))
				}
			}
			slog.Log(c.Request().Context(), level,
				"http_request",
				"method", values.Method,
				"path", values.URIPath,
				"route", route,
				"consumer", requestConsumerClass(route, values.UserAgent, c.Request().Header.Get("X-OpenPost-Client")),
				"status", status,
				"latency_ms", values.Latency.Milliseconds(),
				"bytes_out", values.ResponseSize,
				"remote_ip", values.RemoteIP,
				"request_id", values.RequestID,
				"error", netguard.SanitizeError(cause),
			)
			return nil
		},
	})
}

func omitRequest(c echo.Context, route, uriPath string, status int) bool {
	if status >= http.StatusInternalServerError {
		return false
	}
	switch route {
	case "/api/v1/health", "/api/v1/ready":
		return status < http.StatusBadRequest
	case "/*":
		if status == http.StatusNotFound && path.Ext(uriPath) != "" && !strings.HasPrefix(uriPath, "/api/") {
			return true
		}
	}
	return c.Get(StaticAssetKey) == true
}

type causeKey struct{}

// RecordCause keeps private error details out of the response. The request
// logger attaches them to the same event as the final status and request ID.
func RecordCause(ctx context.Context, cause error) {
	if slot, ok := ctx.Value(causeKey{}).(*error); ok {
		*slot = cause
	}
}

func responseCause(ctx context.Context) error {
	if slot, ok := ctx.Value(causeKey{}).(*error); ok {
		return *slot
	}
	return nil
}
