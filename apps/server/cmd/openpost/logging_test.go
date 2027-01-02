package main

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/fstest"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/labstack/echo/v4/middleware"
	apiroutes "github.com/openpost/backend/internal/api"
	"github.com/openpost/backend/internal/operational/logging"
	"github.com/stretchr/testify/require"
)

func requestTestServer(t *testing.T) (*echo.Echo, *bytes.Buffer) {
	t.Helper()
	var logs bytes.Buffer
	logger := logging.New(&logs, "test", "v1")
	previous := slog.Default()
	slog.SetDefault(logger.Slog())
	t.Cleanup(func() { slog.SetDefault(previous) })
	e := echo.New()
	e.Use(middleware.RequestID(), logging.RequestLogger(), observeHTTPFailures(nil, nil))
	return e, &logs
}

func TestRequestFailureLog(t *testing.T) {
	e, logs := requestTestServer(t)
	api := humaecho.NewV4(e, apiroutes.OpenAPIConfig("1"))
	huma.Get(api, "/broken", func(context.Context, *struct{}) (*struct{}, error) {
		return nil, huma.Error500InternalServerError("failed to load notifications", errors.New("connection lost token=private-key"))
	})
	r := httptest.NewRecorder()
	e.ServeHTTP(r, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/broken", nil))
	require.Equal(t, 500, r.Code)
	require.NotContains(t, r.Body.String(), "connection lost")
	require.NotContains(t, logs.String(), "private-key")
	require.Contains(t, logs.String(), "connection lost")
	require.NotEmpty(t, r.Header().Get(echo.HeaderXRequestID))
	require.Contains(t, logs.String(), r.Header().Get(echo.HeaderXRequestID))
	require.Equal(t, 1, bytes.Count(logs.Bytes(), []byte(`"severity":"ERROR"`)))
}

func TestStaticAssetRecordsRangeStatus(t *testing.T) {
	e := echo.New()
	files := fstest.MapFS{"icon.svg": &fstest.MapFile{Data: []byte("abcdef")}}
	info, err := files.Stat("icon.svg")
	require.NoError(t, err)
	req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/icon.svg", nil)
	req.Header.Set("Range", "bytes=1-2")
	r := httptest.NewRecorder()
	c := e.NewContext(req, r)
	require.NoError(t, serveStaticAsset(c, files, "icon.svg", info))
	require.Equal(t, http.StatusPartialContent, r.Code)
	require.Equal(t, r.Code, c.Response().Status)
}

func TestRequestLogKeepsAPIAndFailedProbes(t *testing.T) {
	e, logs := requestTestServer(t)
	e.HEAD("/api/v1/health", func(c echo.Context) error { return c.NoContent(http.StatusOK) })
	e.GET("/api/v1/ready", func(c echo.Context) error {
		return echo.NewHTTPError(http.StatusServiceUnavailable, "database unavailable")
	})
	e.GET("/api/v1/posts", func(c echo.Context) error { return c.NoContent(http.StatusOK) })
	e.GET("/*", func(c echo.Context) error { return echo.ErrNotFound })
	for _, path := range []string{"/api/v1/health", "/llms.txt", "/api/v1/posts", "/api/v1/ready"} {
		method := http.MethodGet
		if path == "/api/v1/health" {
			method = http.MethodHead
		}
		e.ServeHTTP(httptest.NewRecorder(), httptest.NewRequestWithContext(t.Context(), method, path, nil))
	}
	require.Equal(t, 2, bytes.Count(logs.Bytes(), []byte("\n")), logs.String())
	require.Contains(t, logs.String(), "/api/v1/posts")
	require.Contains(t, logs.String(), "database unavailable")
}
