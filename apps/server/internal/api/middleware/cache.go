package middleware

import (
	"strings"

	"github.com/labstack/echo/v4"
)

// privateResponsePrefixes are the routes whose responses depend on the caller.
var privateResponsePrefixes = []string{"/api/", "/mcp", "/oauth/"}

// PrivateResponsesByDefault marks API, MCP and OAuth responses private unless
// the handler sets its own Cache-Control, so a shared cache or CDN in front of
// the server never stores one caller's response for another.
func PrivateResponsesByDefault() echo.MiddlewareFunc {
	return func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) error {
			// Token exchange and client registration can return credentials.
			// Revalidation alone still allows a private cache to retain them.
			switch c.Path() {
			case "/oauth/token", "/oauth/register":
				c.Response().Header().Set(echo.HeaderCacheControl, "private, no-store")
				c.Response().Header().Set("Pragma", "no-cache")
				return next(c)
			}
			path := c.Request().URL.Path
			for _, prefix := range privateResponsePrefixes {
				if strings.HasPrefix(path, prefix) {
					c.Response().Header().Set(echo.HeaderCacheControl, "private, no-cache")
					break
				}
			}
			return next(c)
		}
	}
}
