package main

import (
	"bytes"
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
	e.GET("/api/v1/failure", func(echo.Context) error {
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

	type result struct {
		status int
		header http.Header
		body   []byte
	}
	get := func(path, acceptEncoding string) result {
		request, err := http.NewRequestWithContext(t.Context(), http.MethodGet, server.URL+path, nil)
		require.NoError(t, err)
		if acceptEncoding != "" {
			request.Header.Set("Accept-Encoding", acceptEncoding)
		}
		// A custom transport keeps Go from transparently decoding gzip.
		response, err := (&http.Transport{DisableCompression: true}).RoundTrip(request)
		require.NoError(t, err)
		defer response.Body.Close()
		body, err := io.ReadAll(response.Body)
		require.NoError(t, err)
		return result{status: response.StatusCode, header: response.Header, body: body}
	}
	gunzip := func(body []byte) []byte {
		reader, err := gzip.NewReader(bytes.NewReader(body))
		require.NoError(t, err)
		decoded, err := io.ReadAll(reader)
		require.NoError(t, err)
		return decoded
	}

	response := get("/api/v1/large", "gzip, br")
	require.Equal(t, "gzip", response.header.Get("Content-Encoding"))
	var decoded map[string]string
	require.NoError(t, json.Unmarshal(gunzip(response.body), &decoded))
	require.Equal(t, large, decoded)

	failure := get("/api/v1/failure", "gzip")
	require.Equal(t, http.StatusConflict, failure.status)
	require.Equal(t, "gzip", failure.header.Get("Content-Encoding"), "error responses are compressed too")
	require.Contains(t, string(gunzip(failure.body)), "conflict conflict")

	require.Empty(t, get("/api/v1/large", "").header.Get("Content-Encoding"), "clients without gzip get identity")
	require.Empty(t, get("/api/v1/small", "gzip").header.Get("Content-Encoding"), "small bodies are not worth compressing")
	require.Equal(t, "br", get("/_app/immutable/app.js", "gzip, br").header.Get("Content-Encoding"), "precompressed assets keep their encoding")
	require.Empty(t, get("/media/video.mp4", "gzip").header.Get("Content-Encoding"), "media is not recompressed")
}
