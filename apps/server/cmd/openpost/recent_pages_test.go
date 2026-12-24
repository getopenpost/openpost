package main

import (
	"io/fs"
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/fstest"
	"time"

	"github.com/labstack/echo/v4"
	"github.com/stretchr/testify/require"
)

func pageVersion(files map[string]string) fstest.MapFS {
	version := fstest.MapFS{"index.html": {Data: []byte("<!doctype html>")}}
	for name, body := range files {
		version[name] = &fstest.MapFile{Data: []byte(body)}
	}
	return version
}

func requestPage(t *testing.T, webFS, recent fs.FS, target string) *httptest.ResponseRecorder {
	t.Helper()
	e := echo.New()
	registerSpaRoutesWithProfileMetadataAndMatcher(e, webFS, nil, "", false, true, spaRouteMatcher{}, recent)
	response := httptest.NewRecorder()
	e.ServeHTTP(response, httptest.NewRequestWithContext(t.Context(), http.MethodGet, target, nil))
	return response
}

func TestPageOpenedBeforeAnUpdateStillLoadsItsCode(t *testing.T) {
	recent := newRecentPages(t.TempDir())
	now := time.Date(2026, time.December, 24, 9, 0, 0, 0, time.UTC)
	before := pageVersion(map[string]string{
		"_app/immutable/nodes/checkout.OLD.js":   "export const version = 'before'",
		"_app/immutable/assets/checkout.OLD.css": ".before{}",
		"_app/immutable/assets/video.OLD.wasm":   "large",
	})
	after := pageVersion(map[string]string{"_app/immutable/nodes/checkout.NEW.js": "export const version = 'after'"})
	require.NoError(t, recent.keep(before, now))
	require.NoError(t, recent.keep(after, now.Add(time.Hour)))

	script := requestPage(t, after, recent.files(), "/_app/immutable/nodes/checkout.OLD.js")
	require.Equal(t, http.StatusOK, script.Code)
	require.Equal(t, "export const version = 'before'", script.Body.String())
	require.Contains(t, script.Header().Get("Content-Type"), "javascript")
	require.Equal(t, "public, max-age=31536000, immutable", script.Header().Get("Cache-Control"))
	require.Equal(t, http.StatusOK, requestPage(t, after, recent.files(), "/_app/immutable/assets/checkout.OLD.css").Code)

	require.Equal(t, http.StatusNotFound, requestPage(t, after, recent.files(), "/_app/immutable/nodes/never.js").Code)
	require.Equal(t, http.StatusNotFound, requestPage(t, after, recent.files(), "/_app/immutable/assets/video.OLD.wasm").Code)
	require.Equal(t, http.StatusNotFound, requestPage(t, after, nil, "/_app/immutable/nodes/checkout.OLD.js").Code)
}

func TestRecentPagesDropCodeNoVersionUsedForAWeek(t *testing.T) {
	recent := newRecentPages(t.TempDir())
	now := time.Date(2026, time.December, 24, 9, 0, 0, 0, time.UTC)
	const shared, replaced = "_app/immutable/chunks/shared.js", "_app/immutable/chunks/replaced.js"
	require.NoError(t, recent.keep(pageVersion(map[string]string{shared: "shared", replaced: "replaced"}), now))
	next := pageVersion(map[string]string{shared: "shared"})

	require.NoError(t, recent.keep(next, now.Add(6*24*time.Hour)))
	_, err := fs.Stat(recent.files(), replaced)
	require.NoError(t, err)

	require.NoError(t, recent.keep(next, now.Add(8*24*time.Hour)))
	_, err = fs.Stat(recent.files(), replaced)
	require.ErrorIs(t, err, fs.ErrNotExist)
	_, err = fs.Stat(recent.files(), shared)
	require.NoError(t, err)
}
