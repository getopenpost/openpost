package handlers

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/stretchr/testify/require"
)

// Safari plays a video only when the media URL answers byte ranges, and every
// browser needs them to seek.
func TestMediaAnswersByteRangesForVideoPlayback(t *testing.T) {
	t.Parallel()
	storage := mediastore.NewLocalStorage(t.TempDir(), "/media")
	srv := newMediaDirectUploadTestServer(t, storage, entitlements.NewSelfHostedService())
	key, err := storage.Save(t.Context(), "clip.mp4", strings.NewReader("0123456789"))
	require.NoError(t, err)
	_, err = srv.db.NewInsert().Model(&models.MediaAttachment{ID: "clip", WorkspaceID: "ws-1", FilePath: key, MimeType: "video/mp4", Size: 10, ProcessingStatus: "ready"}).Exec(t.Context())
	require.NoError(t, err)

	get := func(byteRange string) *httptest.ResponseRecorder {
		req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/media/clip", nil)
		req.Header.Set("Authorization", "Bearer web-token")
		if byteRange != "" {
			req.Header.Set("Range", byteRange)
		}
		response := httptest.NewRecorder()
		srv.echo.ServeHTTP(response, req)
		return response
	}

	partial := get("bytes=2-5")
	require.Equal(t, http.StatusPartialContent, partial.Code, partial.Body.String())
	require.Equal(t, "bytes 2-5/10", partial.Header().Get("Content-Range"))
	require.Equal(t, "2345", partial.Body.String())
	require.Equal(t, "video/mp4", partial.Header().Get("Content-Type"))

	full := get("")
	require.Equal(t, http.StatusOK, full.Code)
	require.Equal(t, "bytes", full.Header().Get("Accept-Ranges"))
	require.Equal(t, "10", full.Header().Get("Content-Length"))
	require.Equal(t, "0123456789", full.Body.String())

	require.Equal(t, http.StatusRequestedRangeNotSatisfiable, get("bytes=20-30").Code)
}

type unreachableMediaStore struct{ *mediastore.LocalStorage }

func (unreachableMediaStore) OpenSeeker(context.Context, string) (io.ReadSeekCloser, error) {
	return nil, errors.New("object store unreachable")
}

// A missing file is a permanent 404; a failing store is not, so clients retry.
func TestMediaTellsAMissingFileFromAFailingStore(t *testing.T) {
	t.Parallel()
	get := func(storage mediastore.BlobStorage) *httptest.ResponseRecorder {
		srv := newMediaDirectUploadTestServer(t, storage, entitlements.NewSelfHostedService())
		_, err := srv.db.NewInsert().Model(&models.MediaAttachment{ID: "clip", WorkspaceID: "ws-1", FilePath: "clip.mp4", MimeType: "video/mp4", Size: 10, ProcessingStatus: "ready"}).Exec(t.Context())
		require.NoError(t, err)
		req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/media/clip", nil)
		req.Header.Set("Authorization", "Bearer web-token")
		response := httptest.NewRecorder()
		srv.echo.ServeHTTP(response, req)
		return response
	}
	local := mediastore.NewLocalStorage(t.TempDir(), "/media")
	missing := get(local)
	require.Equal(t, http.StatusNotFound, missing.Code)
	require.Contains(t, missing.Header().Get("Content-Type"), "application/json")
	failing := get(unreachableMediaStore{local})
	require.Equal(t, http.StatusInternalServerError, failing.Code)
	require.Contains(t, failing.Header().Get("Content-Type"), "application/json")
}
