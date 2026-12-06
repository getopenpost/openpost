package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/platform"
	"github.com/stretchr/testify/require"
)

func withoutSchema(t *testing.T, raw []byte) string {
	t.Helper()
	var fields map[string]any
	require.NoError(t, json.Unmarshal(raw, &fields))
	delete(fields, "$schema")
	out, err := json.Marshal(fields)
	require.NoError(t, err)
	return string(out)
}

func TestLinkPreviewEndpoint(t *testing.T) {
	original := linkPreviewFetcher
	t.Cleanup(func() { linkPreviewFetcher = original })

	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	NewLinkPreviewHandler(testAuthenticator{}).RegisterRoutes(api)

	get := func(target string, authorized bool) *httptest.ResponseRecorder {
		req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, target, nil)
		if authorized {
			req.Header.Set("Authorization", "Bearer web-token")
		}
		rec := httptest.NewRecorder()
		e.ServeHTTP(rec, req)
		return rec
	}

	linkPreviewFetcher = func(_ context.Context, rawURL string) (platform.LinkPreview, error) {
		return platform.LinkPreview{URL: rawURL, Title: "Launch", Description: "Notes", ImageURL: "https://example.com/i.png", SiteName: "Example"}, nil
	}
	rec := get("/api/v1/link-previews?url=https%3A%2F%2Fexample.com%2Fpost", true)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.JSONEq(t, `{"url":"https://example.com/post","title":"Launch","description":"Notes","image_url":"https://example.com/i.png","site_name":"Example"}`, withoutSchema(t, rec.Body.Bytes()))

	linkPreviewFetcher = func(context.Context, string) (platform.LinkPreview, error) {
		return platform.LinkPreview{}, errors.New("timeout")
	}
	rec = get("/api/v1/link-previews?url=https%3A%2F%2Fexample.com%2Fdown", true)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.JSONEq(t, `{"url":"https://example.com/down"}`, withoutSchema(t, rec.Body.Bytes()))

	linkPreviewFetcher = func(context.Context, string) (platform.LinkPreview, error) {
		t.Fatal("blocked URL must not be fetched")
		return platform.LinkPreview{}, nil
	}
	require.Equal(t, http.StatusUnprocessableEntity, get("/api/v1/link-previews?url=http%3A%2F%2F127.0.0.1%2Fadmin", true).Code)
	require.Equal(t, http.StatusUnprocessableEntity, get("/api/v1/link-previews?url=ftp%3A%2F%2Fexample.com", true).Code)
	require.Equal(t, http.StatusUnauthorized, get("/api/v1/link-previews?url=https%3A%2F%2Fexample.com", false).Code)
}
