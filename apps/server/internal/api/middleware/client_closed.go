package middleware

import (
	"context"
	"errors"
	"net/http"

	"github.com/labstack/echo/v4"
)

// StatusClientClosedRequest records a request whose client left before the
// answer. Nobody receives it; it keeps departures out of the 5xx counts.
const StatusClientClosedRequest = 499

// ClientClosedRequest reports whether the client left. Pass the request's own
// context: a deadline the server set is a timeout, not a departure.
func ClientClosedRequest(ctx context.Context) bool {
	return errors.Is(ctx.Err(), context.Canceled)
}

// RecordClientClosedRequests turns any 5xx written after the client left into
// StatusClientClosedRequest, however the handler described its canceled work.
func RecordClientClosedRequests() echo.MiddlewareFunc {
	return func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) error {
			response := c.Response()
			response.Before(func() {
				if response.Status >= http.StatusInternalServerError && ClientClosedRequest(c.Request().Context()) {
					response.Status = StatusClientClosedRequest
				}
			})
			return next(c)
		}
	}
}
