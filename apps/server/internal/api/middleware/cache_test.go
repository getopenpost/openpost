package middleware

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/labstack/echo/v4"
	"github.com/stretchr/testify/require"
)

func TestOAuthCredentialsAreNeverStored(t *testing.T) {
	t.Parallel()
	e := echo.New()
	e.Use(PrivateResponsesByDefault())
	for _, path := range []string{"/oauth/token", "/oauth/register"} {
		e.POST(path, func(c echo.Context) error { return c.JSON(http.StatusOK, map[string]string{"value": "credential"}) })
		recorder := httptest.NewRecorder()
		e.ServeHTTP(recorder, httptest.NewRequestWithContext(t.Context(), http.MethodPost, path, nil))
		require.Equal(t, http.StatusOK, recorder.Code)
		require.Contains(t, recorder.Header().Get(echo.HeaderCacheControl), "no-store", path)
		require.Equal(t, "no-cache", recorder.Header().Get("Pragma"), path)
	}
}

func TestCallerDependentResponsesArePrivateUnlessTheHandlerChooses(t *testing.T) {
	t.Parallel()
	e := echo.New()
	e.Use(PrivateResponsesByDefault())
	ok := func(c echo.Context) error { return c.String(http.StatusOK, "audit,row") }
	e.GET("/api/v1/organizations/:id/audit/export", ok)
	e.GET("/api/v1/themes/resolved", func(c echo.Context) error {
		c.Response().Header().Set(echo.HeaderCacheControl, "private, max-age=60")
		return c.String(http.StatusOK, "theme")
	})
	e.POST("/api/v1/auth/login", ok)
	e.POST("/mcp", ok)
	e.GET("/oauth/authorize", ok)
	e.GET("/_app/immutable/app.js", func(c echo.Context) error {
		c.Response().Header().Set(echo.HeaderCacheControl, "public, max-age=31536000, immutable")
		return c.String(http.StatusOK, "js")
	})
	e.GET("/login", ok)

	cacheControl := func(method, path string) string {
		recorder := httptest.NewRecorder()
		e.ServeHTTP(recorder, httptest.NewRequestWithContext(t.Context(), method, path, nil))
		require.Equal(t, http.StatusOK, recorder.Code, path)
		return recorder.Header().Get(echo.HeaderCacheControl)
	}

	require.Equal(t, "private, no-cache", cacheControl(http.MethodGet, "/api/v1/organizations/o1/audit/export"))
	require.Equal(t, "private, no-store", cacheControl(http.MethodPost, "/api/v1/auth/login"), "answers to changes can carry a new token")
	require.Equal(t, "private, no-store", cacheControl(http.MethodPost, "/mcp"))
	require.Equal(t, "private, no-cache", cacheControl(http.MethodGet, "/oauth/authorize"))
	require.Equal(t, "private, max-age=60", cacheControl(http.MethodGet, "/api/v1/themes/resolved"), "a handler's own policy wins")
	require.Equal(t, "public, max-age=31536000, immutable", cacheControl(http.MethodGet, "/_app/immutable/app.js"))
	require.Empty(t, cacheControl(http.MethodGet, "/login"), "pages keep the web handler's policy")
}
