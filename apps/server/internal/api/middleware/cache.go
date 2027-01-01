package middleware

import (
	"net/http"
	"strings"

	"github.com/labstack/echo/v4"
)

// privateResponsePrefixes are the routes whose responses depend on the caller.
var privateResponsePrefixes = []string{"/api/", "/mcp", "/oauth/"}

// PrivateResponsesByDefault marks API, MCP and OAuth responses private unless
// the handler sets its own Cache-Control, so a shared cache or CDN in front of
// the server never stores one caller's response for another. Answers to
// changes are never stored at all: they are where new tokens, codes and
// secrets are handed out.
func PrivateResponsesByDefault() echo.MiddlewareFunc {
	return func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) error {
			request, header := c.Request(), c.Response().Header()
			for _, prefix := range privateResponsePrefixes {
				if !strings.HasPrefix(request.URL.Path, prefix) {
					continue
				}
				if request.Method == http.MethodGet || request.Method == http.MethodHead {
					header.Set(echo.HeaderCacheControl, "private, no-cache")
				} else {
					header.Set(echo.HeaderCacheControl, "private, no-store")
				}
				break
			}
			// RFC 6749 asks for both headers on answers that carry credentials.
			switch c.Path() {
			case "/oauth/token", "/oauth/register":
				header.Set("Pragma", "no-cache")
			}
			return next(c)
		}
	}
}
