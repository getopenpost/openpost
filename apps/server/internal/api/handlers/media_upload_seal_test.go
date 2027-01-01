package handlers

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/services/medialifecycle"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/stretchr/testify/require"
)

// uploadBucket speaks the S3 object protocol over HTTP. A signed PUT remains
// valid even after the app has finished the upload and deleted the object.
type uploadBucket struct {
	mu      sync.Mutex
	objects map[string][]byte
	// refuseDeletes stands in for a server that stops before it cleans up.
	refuseDeletes bool
	// loseCopyReplies stores a copy but answers as if it failed.
	loseCopyReplies bool
}

func (b *uploadBucket) set(change func()) {
	b.mu.Lock()
	defer b.mu.Unlock()
	change()
}

func objectTag(body []byte) string { return fmt.Sprintf(`"%x"`, sha256.Sum256(body)) }

func (b *uploadBucket) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	b.mu.Lock()
	defer b.mu.Unlock()
	key := strings.TrimPrefix(r.URL.Path, "/media/")
	switch r.Method {
	case http.MethodPut:
		if source := r.Header.Get("X-Amz-Copy-Source"); source != "" {
			body, ok := b.objects[strings.TrimPrefix(strings.TrimPrefix(source, "/"), "media/")]
			if !ok {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			if r.Header.Get("X-Amz-Copy-Source-If-Match") != "" {
				w.WriteHeader(http.StatusNotImplemented) // not every store supports it
				return
			}
			b.objects[key] = bytes.Clone(body)
			if b.loseCopyReplies {
				w.WriteHeader(http.StatusForbidden)
				return
			}
			w.Header().Set("Content-Type", "application/xml")
			fmt.Fprintf(w, "<CopyObjectResult><ETag>%s</ETag></CopyObjectResult>", objectTag(body))
			return
		}
		body, err := io.ReadAll(r.Body)
		if err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		b.objects[key] = body
		w.Header().Set("ETag", objectTag(body))
	case http.MethodHead, http.MethodGet:
		body, ok := b.objects[key]
		if !ok {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		if match := r.Header.Get("If-Match"); match != "" && match != objectTag(body) {
			w.WriteHeader(http.StatusPreconditionFailed)
			return
		}
		w.Header().Set("Content-Length", strconv.Itoa(len(body)))
		w.Header().Set("ETag", objectTag(body))
		if r.Method == http.MethodGet {
			_, _ = w.Write(body)
		}
	case http.MethodDelete:
		if b.refuseDeletes {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		delete(b.objects, key)
		w.WriteHeader(http.StatusNoContent)
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

func openBucketStorage(t *testing.T, bucket *uploadBucket) (*mediastore.S3Storage, error) {
	t.Helper()
	server := httptest.NewServer(bucket)
	t.Cleanup(server.Close)
	return mediastore.NewS3Storage(t.Context(), mediastore.S3Config{
		Endpoint: server.URL, ForcePathStyle: true, Bucket: "media", Region: "auto",
		AccessKeyID: "test", SecretAccessKey: "test",
	})
}

func createBucketUpload(t *testing.T, body []byte) (*mediaDirectUploadTestServer, *uploadBucket, CreateMediaUploadSessionResponse) {
	t.Helper()
	bucket := &uploadBucket{objects: map[string][]byte{}}
	srv := newMediaDirectUploadTestServer(t, nil, entitlements.NewSelfHostedService())
	storage, err := openBucketStorage(t, bucket)
	require.NoError(t, err)
	srv.handler.storage = storage
	resp := srv.postJSON(t, "/api/v1/media/upload-session", map[string]any{
		"workspace_id": "ws-1", "filename": "clip.mp4", "mime_type": "video/mp4", "size": len(body),
	})
	require.Equal(t, http.StatusOK, resp.Code, resp.Body.String())
	var session CreateMediaUploadSessionResponse
	require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &session))
	putToBucket(t, session.Upload, body)
	return srv, bucket, session
}

func putToBucket(t *testing.T, target DirectMediaUploadTarget, body []byte) {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), target.Method, target.URL, bytes.NewReader(body))
	require.NoError(t, err)
	require.NotEmpty(t, req.URL.Query().Get("X-Amz-Signature"))
	for name, value := range target.Headers {
		req.Header.Set(name, value)
	}
	resp, err := http.DefaultClient.Do(req)
	require.NoError(t, err)
	require.NoError(t, resp.Body.Close())
	require.Equal(t, http.StatusOK, resp.StatusCode)
}

func readUpload(t *testing.T, srv *mediaDirectUploadTestServer, id string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/media/"+id, nil)
	req.Header.Set("Authorization", "Bearer web-token")
	rec := httptest.NewRecorder()
	srv.echo.ServeHTTP(rec, req)
	return rec
}

// runStorageDeletes runs the cleanup that is due at the given time.
func runStorageDeletes(t *testing.T, srv *mediaDirectUploadTestServer, at time.Time) {
	t.Helper()
	var jobs []models.Job
	require.NoError(t, srv.db.NewSelect().Model(&jobs).
		Where("type = ? AND status = 'pending' AND run_at <= ?", jobregistry.TypeStorageDelete, at).Scan(t.Context()))
	for _, job := range jobs {
		var payload jobregistry.StorageDeletePayload
		require.NoError(t, json.Unmarshal([]byte(job.Payload), &payload))
		for _, key := range payload.Keys {
			require.NoError(t, srv.handler.storage.Delete(t.Context(), key))
		}
		_, err := srv.db.NewDelete().Model(&job).WherePK().Exec(t.Context())
		require.NoError(t, err)
	}
}

func (b *uploadBucket) keys() []string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return slices.Sorted(maps.Keys(b.objects))
}

//nolint:paralleltest // mutates DeferredUploadVerificationBytes
func TestUploadURLCannotChangeFinishedMedia(t *testing.T) {
	lowerDeferredVerificationThreshold(t, 1024)
	original := deferredTestVideo(2048)
	replacement := bytes.Clone(original)
	replacement[1024] = 'x'
	for _, deferred := range []bool{false, true} {
		t.Run(fmt.Sprintf("deferred=%t", deferred), func(t *testing.T) {
			srv, bucket, session := createBucketUpload(t, original)
			id := session.MediaID
			if deferred {
				requireVerifying(t, completeUpload(t, srv, id, true), id)
				require.Equal(t, 1, runVerifyJobs(t, srv, id))
				putToBucket(t, session.Upload, replacement)
			}
			rec := completeUpload(t, srv, id, deferred)
			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			row := loadUploadRow(t, srv, id)
			requireOriginal := func() {
				t.Helper()
				got := readUpload(t, srv, id)
				require.Equal(t, http.StatusOK, got.Code, got.Body.String())
				require.True(t, bytes.Equal(original, got.Body.Bytes()), "/media/ served replacement bytes after completion")
				published, err := mediastore.OpenMedia(t.Context(), srv.handler.storage, row)
				require.NoError(t, err)
				defer published.Close()
				content, err := io.ReadAll(published)
				require.NoError(t, err)
				require.True(t, bytes.Equal(original, content))
			}
			putToBucket(t, session.Upload, replacement)
			requireOriginal()
			require.Equal(t, fmt.Sprintf("%x", sha256.Sum256(original)), row.FileHash)

			// The URL outlives the first cleanup, so a second one follows its expiry.
			runStorageDeletes(t, srv, time.Now())
			require.Equal(t, []string{row.FilePath}, bucket.keys())
			putToBucket(t, session.Upload, replacement)
			requireOriginal()
			require.Equal(t, http.StatusOK, completeUpload(t, srv, id, deferred).Code, "completion can be repeated")
			runStorageDeletes(t, srv, row.CreatedAt.Add(25*time.Hour))
			require.Equal(t, []string{row.FilePath}, bucket.keys(), "a late upload is removed and the media stays")
			requireOriginal()
		})
	}
}

func TestInterruptedCompletionServesNothingAndCanBeRetried(t *testing.T) {
	srv, bucket, session := createBucketUpload(t, deferredTestVideo(2048))
	failRowsWith(t, srv.db, "media_attachments", "BEFORE UPDATE", "NEW.file_hash NOT LIKE 'pending:%'", "finalization interrupted")
	id := session.MediaID
	require.Equal(t, http.StatusNotFound, readUpload(t, srv, id).Code, "an upload is not media yet")
	bucket.set(func() { bucket.refuseDeletes = true })
	require.Equal(t, http.StatusInternalServerError, completeUpload(t, srv, id, false).Code)
	require.Equal(t, http.StatusNotFound, readUpload(t, srv, id).Code)
	require.Len(t, bucket.keys(), 2, "the sealed copy exists without an owner")
	bucket.set(func() { bucket.refuseDeletes = false })
	runStorageDeletes(t, srv, time.Now())
	require.Equal(t, []string{session.Upload.ObjectKey}, bucket.keys(), "the upload itself stays for the retry")
	_, err := srv.db.ExecContext(t.Context(), "DROP TRIGGER fail_media_attachments ON media_attachments")
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, completeUpload(t, srv, id, false).Code)
	require.Equal(t, http.StatusOK, readUpload(t, srv, id).Code)
}

func TestStorageThatCannotCopyIsNotReady(t *testing.T) {
	bucket := &uploadBucket{objects: map[string][]byte{}, loseCopyReplies: true}
	_, err := openBucketStorage(t, bucket)
	require.ErrorContains(t, err, "must allow CopyObject")
	require.Empty(t, bucket.keys(), "the check leaves nothing behind")
}

// The verification job can seal an upload while another request gives it up.
//
//nolint:paralleltest // mutates DeferredUploadVerificationBytes
func TestGivingUpAnUploadRemovesTheCopyItPointsAtNow(t *testing.T) {
	lowerDeferredVerificationThreshold(t, 1024)
	srv, bucket, session := createBucketUpload(t, deferredTestVideo(2048))
	before := loadUploadRow(t, srv, session.MediaID)
	requireVerifying(t, completeUpload(t, srv, session.MediaID, true), session.MediaID)
	require.Equal(t, 1, runVerifyJobs(t, srv, session.MediaID))
	sealed := loadUploadRow(t, srv, session.MediaID).FilePath
	require.NotEqual(t, before.FilePath, sealed)
	require.NoError(t, srv.handler.retirePendingDirectUpload(t.Context(), &before))
	require.Equal(t, mediaFailedStatus, loadUploadRow(t, srv, session.MediaID).ProcessingStatus)
	require.NotContains(t, bucket.keys(), sealed)
}

func TestCopyThatFinishesAfterItsRequestFailedIsRemoved(t *testing.T) {
	srv, bucket, session := createBucketUpload(t, deferredTestVideo(2048))
	bucket.set(func() { bucket.loseCopyReplies = true })
	require.NotEqual(t, http.StatusOK, completeUpload(t, srv, session.MediaID, false).Code)
	require.Len(t, bucket.keys(), 2, "storage kept a copy OpenPost was told had failed")
	runStorageDeletes(t, srv, time.Now())
	require.Len(t, bucket.keys(), 2, "the copy may still be running, so its cleanup waits")
	runStorageDeletes(t, srv, time.Now().Add(medialifecycle.AbandonedUploadAge))
	require.Equal(t, []string{session.Upload.ObjectKey}, bucket.keys())
}

// A release before sealing recorded digests of the client's own object.
func TestCompletionIgnoresADigestOfAWritableObject(t *testing.T) {
	original := deferredTestVideo(2048)
	srv, _, session := createBucketUpload(t, original)
	_, err := srv.db.NewUpdate().Model((*models.MediaAttachment)(nil)).
		Set("upload_verified_hash = ?, upload_verified_size = ?, upload_verified_prefix = ?", strings.Repeat("a", 64), len(original), original[:512]).
		Where("id = ?", session.MediaID).Exec(t.Context())
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, completeUpload(t, srv, session.MediaID, true).Code)
	require.Equal(t, fmt.Sprintf("%x", sha256.Sum256(original)), loadUploadRow(t, srv, session.MediaID).FileHash)
}

func TestLocalUploadWritesEachAttemptToItsOwnFile(t *testing.T) {
	directory := t.TempDir()
	srv := newMediaDirectUploadTestServer(t, mediastore.NewLocalStorage(directory, "/media"), entitlements.NewSelfHostedService())
	first, second := deferredTestVideo(2048), deferredTestVideo(2048)
	second[1024] = 'x'
	id := srv.createUploadSession(t, "clip.mp4", "video/mp4", int64(len(first)))
	put := func(body []byte) {
		t.Helper()
		req := httptest.NewRequestWithContext(t.Context(), http.MethodPut, "/api/v1/media/upload-session/"+id+"/content", bytes.NewReader(body))
		req.Header.Set("Authorization", "Bearer web-token")
		rec := httptest.NewRecorder()
		srv.echo.ServeHTTP(rec, req)
		require.Equal(t, http.StatusNoContent, rec.Code, rec.Body.String())
	}
	put(first)
	firstPath := loadUploadRow(t, srv, id).FilePath
	put(second)
	secondPath := loadUploadRow(t, srv, id).FilePath
	require.NotEqual(t, firstPath, secondPath)
	kept, err := os.ReadFile(firstPath)
	require.NoError(t, err)
	require.Equal(t, first, kept, "a completion that reads the first file keeps reading the same bytes")
	require.Equal(t, http.StatusOK, completeUpload(t, srv, id, false).Code)
	require.Equal(t, second, readUpload(t, srv, id).Body.Bytes())
	runStorageDeletes(t, srv, time.Now().Add(25*time.Hour))
	require.NoFileExists(t, firstPath)
	require.FileExists(t, secondPath)
}
