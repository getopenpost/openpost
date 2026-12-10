package main

import (
	"compress/gzip"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/labstack/echo/v4"
	"github.com/stretchr/testify/require"
)

func TestJSONResponsesAreCompressedForClientsThatAcceptGzip(t *testing.T) {
	t.Parallel()
	large := map[string]string{"text": strings.Repeat("post body ", 400)}
	e := echo.New()
	e.GET("/api/v1/large", func(c echo.Context) error { return c.JSON(http.StatusOK, large) })
	e.GET("/api/v1/small", func(c echo.Context) error { return c.JSON(http.StatusOK, map[string]string{"ok": "yes"}) })
	e.GET("/api/v1/failure", func(c echo.Context) error {
		return echo.NewHTTPError(http.StatusConflict, strings.Repeat("conflict ", 200))
	})
	e.GET("/_app/immutable/app.js", func(c echo.Context) error {
		c.Response().Header().Set(echo.HeaderContentEncoding, "br")
		return c.Blob(http.StatusOK, "text/javascript", []byte(strings.Repeat("x", 4096)))
	})
	e.GET("/media/video.mp4", func(c echo.Context) error {
		return c.Blob(http.StatusOK, "video/mp4", []byte(strings.Repeat("v", 4096)))
	})
	server := httptest.NewServer(compressJSONResponses(e))
	t.Cleanup(server.Close)

	get := func(path, acceptEncoding string) *http.Response {
		request, err := http.NewRequestWithContext(t.Context(), http.MethodGet, server.URL+path, nil)
		require.NoError(t, err)
		if acceptEncoding != "" {
			request.Header.Set("Accept-Encoding", acceptEncoding)
		}
		// A custom transport keeps Go from transparently decoding gzip.
		response, err := (&http.Transport{DisableCompression: true}).RoundTrip(request)
		require.NoError(t, err)
		t.Cleanup(func() { _ = response.Body.Close() })
		return response
	}

	response := get("/api/v1/large", "gzip, br")
	require.Equal(t, "gzip", response.Header.Get("Content-Encoding"))
	reader, err := gzip.NewReader(response.Body)
	require.NoError(t, err)
	var decoded map[string]string
	require.NoError(t, json.NewDecoder(reader).Decode(&decoded))
	require.Equal(t, large, decoded)

	failure := get("/api/v1/failure", "gzip")
	require.Equal(t, http.StatusConflict, failure.StatusCode)
	require.Equal(t, "gzip", failure.Header.Get("Content-Encoding"), "error responses are compressed too")
	reader, err = gzip.NewReader(failure.Body)
	require.NoError(t, err)
	body, err := io.ReadAll(reader)
	require.NoError(t, err)
	require.Contains(t, string(body), "conflict conflict")

	require.Empty(t, get("/api/v1/large", "").Header.Get("Content-Encoding"), "clients without gzip get identity")
	require.Empty(t, get("/api/v1/small", "gzip").Header.Get("Content-Encoding"), "small bodies are not worth compressing")
	require.Equal(t, "br", get("/_app/immutable/app.js", "gzip, br").Header.Get("Content-Encoding"), "precompressed assets keep their encoding")
	require.Empty(t, get("/media/video.mp4", "gzip").Header.Get("Content-Encoding"), "media is not recompressed")
}
