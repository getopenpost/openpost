//go:build dev

package main

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/labstack/echo/v4"
	"github.com/stretchr/testify/require"
)

func TestDevAPIStartsWithoutPackagedWeb(t *testing.T) {
	t.Setenv("OPENPOST_WEB_PATH", t.TempDir())
	t.Setenv("OPENPOST_DEV_API_ONLY", "1")
	require.Equal(t, "127.0.0.1:8080", listenAddress("8080"))
	e := echo.New()
	e.GET("/api/ready", func(c echo.Context) error { return c.NoContent(http.StatusOK) })
	RegisterSpaRoutes(e, nil, "", false, false, nil)
	response := httptest.NewRecorder()
	e.ServeHTTP(response, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/ready", nil))
	require.Equal(t, http.StatusOK, response.Code)
	t.Setenv("OPENPOST_DEV_API_ONLY", "")
	require.Panics(t, func() { RegisterSpaRoutes(e, nil, "", false, false, nil) })
}
