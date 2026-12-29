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

func TestMediaHeadDoesNotCopyStreamingObject(t *testing.T) {
	t.Parallel()
	storage := &recordingCaptionStorage{}
	storage.objects = map[string][]byte{"clip.mp4": []byte("0123456789")}
	srv := newMediaReadTestServer(t, storage)
	response := mediaRead{method: http.MethodHead, bearer: "web-token"}.serve(t, srv)
	require.Equal(t, http.StatusOK, response.Code)
	require.Equal(t, "video/mp4", response.Header().Get("Content-Type"))
	require.Equal(t, []string{"clip.mp4"}, storage.openedKeys())
	require.Empty(t, response.Body.Bytes())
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

// presigningMediaStore stands in for S3: it keeps local bytes for streamed
// reads and records each presigned read it issues.
type presigningMediaStore struct {
	*mediastore.LocalStorage
	reads []mediastore.PresignedReadInput
}

func (s *presigningMediaStore) PresignRead(_ context.Context, input mediastore.PresignedReadInput) (string, error) {
	s.reads = append(s.reads, input)
	return "https://account.r2.cloudflarestorage.com/openpost/" + input.Key + "?X-Amz-Signature=signed", nil
}

func newMediaReadTestServer(t *testing.T, storage mediastore.BlobStorage) *mediaDirectUploadTestServer {
	t.Helper()
	srv := newMediaDirectUploadTestServer(t, storage, entitlements.NewSelfHostedService())
	for _, media := range []models.MediaAttachment{
		{ID: "clip", WorkspaceID: "ws-1", FilePath: "clip.mp4", MimeType: "video/mp4", Size: 10, FileHash: "clip-hash", ProcessingStatus: "ready"},
		{ID: "page", WorkspaceID: "ws-1", FilePath: "page.html", MimeType: "text/html", OriginalFilename: "page.html", Size: 10, FileHash: "page-hash", ProcessingStatus: "ready"},
	} {
		_, err := srv.db.NewInsert().Model(&media).Exec(t.Context())
		require.NoError(t, err)
	}
	return srv
}

type mediaRead struct {
	method, path, mode, dest, cookie, bearer, byteRange string
}

func (r mediaRead) serve(t *testing.T, srv *mediaDirectUploadTestServer) *httptest.ResponseRecorder {
	t.Helper()
	method := r.method
	if method == "" {
		method = http.MethodGet
	}
	path := r.path
	if path == "" {
		path = "/media/clip.mp4"
	}
	req := httptest.NewRequestWithContext(t.Context(), method, path, nil)
	if r.mode != "" {
		req.Header.Set("Sec-Fetch-Mode", r.mode)
	}
	if r.dest != "" {
		req.Header.Set("Sec-Fetch-Dest", r.dest)
	}
	if r.cookie != "" {
		req.AddCookie(&http.Cookie{Name: "openpost_session", Value: r.cookie})
	}
	if r.bearer != "" {
		req.Header.Set("Authorization", "Bearer "+r.bearer)
	}
	if r.byteRange != "" {
		req.Header.Set("Range", r.byteRange)
	}
	response := httptest.NewRecorder()
	srv.echo.ServeHTTP(response, req)
	return response
}

// Hosted browsers play originals from the object store, so video does not
// stream through the app server or its proxy.
func TestBrowserMediaPlaybackRedirectsToAPresignedStoreURL(t *testing.T) {
	t.Parallel()
	local := mediastore.NewLocalStorage(t.TempDir(), "/media")
	for name, content := range map[string]string{"clip.mp4": "0123456789", "page.html": "<script>1</script>"} {
		_, err := local.Save(t.Context(), name, strings.NewReader(content))
		require.NoError(t, err)
	}
	store := &presigningMediaStore{LocalStorage: local}
	srv := newMediaReadTestServer(t, store)

	for name, read := range map[string]mediaRead{
		"video element":   {mode: "no-cors", dest: "video", cookie: "web-token", byteRange: "bytes=0-"},
		"audio element":   {mode: "no-cors", dest: "audio", cookie: "web-token"},
		"open in new tab": {mode: "navigate", dest: "document", cookie: "web-token"},
	} {
		response := read.serve(t, srv)
		require.Equal(t, http.StatusFound, response.Code, name)
		require.Equal(t, "https://account.r2.cloudflarestorage.com/openpost/clip.mp4?X-Amz-Signature=signed", response.Header().Get("Location"), name)
		require.Equal(t, "private, no-store", response.Header().Get("Cache-Control"), name)
		require.Equal(t, "no-referrer", response.Header().Get("Referrer-Policy"), name)
		require.Contains(t, response.Header().Get("Vary"), "Sec-Fetch-Dest", name)
		require.Empty(t, response.Body.String(), name)
	}
	require.Len(t, store.reads, 3)
	require.Equal(t, mediastore.PresignedReadInput{Key: "clip.mp4", ContentType: "video/mp4"}, store.reads[0])

	unauthorized := mediaRead{mode: "no-cors", dest: "video"}.serve(t, srv)
	require.Equal(t, http.StatusUnauthorized, unauthorized.Code)
	require.Empty(t, unauthorized.Header().Get("Location"))
	wrongSession := mediaRead{mode: "navigate", dest: "document", cookie: "stolen"}.serve(t, srv)
	require.Equal(t, http.StatusUnauthorized, wrongSession.Code)
	require.Len(t, store.reads, 3, "no URL is signed before authorization succeeds")

	for name, read := range map[string]mediaRead{
		// Native apps and the CLI send a bearer header, which S3 rejects alongside a presigned query.
		"mobile bearer": {bearer: "web-token", byteRange: "bytes=2-5"},
		// Editors fetch media for decoding; following a redirect would need bucket CORS.
		"editor fetch":        {mode: "cors", dest: "empty", cookie: "web-token", byteRange: "bytes=2-5"},
		"canvas image source": {mode: "no-cors", dest: "image", cookie: "web-token", byteRange: "bytes=2-5"},
		"head":                {method: http.MethodHead, mode: "navigate", dest: "document", cookie: "web-token", byteRange: "bytes=2-5"},
	} {
		response := read.serve(t, srv)
		require.Equal(t, http.StatusPartialContent, response.Code, name)
		require.Empty(t, response.Header().Get("Location"), name)
		require.Equal(t, "video/mp4", response.Header().Get("Content-Type"), name)
		require.Equal(t, "bytes 2-5/10", response.Header().Get("Content-Range"), name)
		if read.method != http.MethodHead {
			require.Equal(t, "2345", response.Body.String(), name)
		}
	}

	// Active documents keep their forced download from the app server.
	page := mediaRead{path: "/media/page", mode: "navigate", dest: "document", cookie: "web-token"}.serve(t, srv)
	require.Equal(t, http.StatusOK, page.Code)
	require.Empty(t, page.Header().Get("Location"))
	require.Contains(t, page.Header().Get("Content-Disposition"), "attachment")
	require.Len(t, store.reads, 3)
}

// Self-hosted local storage has nothing to redirect to and keeps streaming.
func TestLocalStorageStreamsBrowserMediaPlayback(t *testing.T) {
	t.Parallel()
	local := mediastore.NewLocalStorage(t.TempDir(), "/media")
	_, err := local.Save(t.Context(), "clip.mp4", strings.NewReader("0123456789"))
	require.NoError(t, err)
	srv := newMediaReadTestServer(t, local)

	response := mediaRead{mode: "no-cors", dest: "video", cookie: "web-token"}.serve(t, srv)
	require.Equal(t, http.StatusOK, response.Code)
	require.Empty(t, response.Header().Get("Location"))
	require.Equal(t, "0123456789", response.Body.String())
}
