package handlers

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/services/mediauploadverify"
	"github.com/stretchr/testify/require"
)

func deferredTestVideo(size int) []byte {
	content := bytes.Repeat([]byte("v"), size)
	copy(content, "\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom")
	return content
}

func completeUpload(t *testing.T, srv *mediaDirectUploadTestServer, mediaID string, acceptPending bool) *httptest.ResponseRecorder {
	t.Helper()
	body := map[string]any{"workspace_id": "ws-1"}
	if acceptPending {
		body["accept_pending"] = true
	}
	return srv.postJSON(t, "/api/v1/media/upload-session/"+mediaID+"/complete", body)
}

func requireVerifying(t *testing.T, response *httptest.ResponseRecorder, mediaID string) {
	t.Helper()
	require.Equal(t, http.StatusAccepted, response.Code, response.Body.String())
	require.Equal(t, "2", response.Header().Get("Retry-After"))
	var pending MediaUploadResult
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &pending))
	require.Equal(t, mediaID, pending.ID)
	require.Equal(t, "verifying", pending.ProcessingStatus)
}

// runVerifyJobs claims each pending verification job the way a worker does,
// taking a new lease generation, and runs it. It returns how many ran.
func runVerifyJobs(t *testing.T, srv *mediaDirectUploadTestServer, mediaID string) int {
	t.Helper()
	var jobs []models.Job
	require.NoError(t, srv.db.NewSelect().Model(&jobs).
		Where("type = ? AND scope_id = ? AND status = 'pending'", jobregistry.TypeMediaUploadVerify, mediaID).Scan(t.Context()))
	for i := range jobs {
		job := &jobs[i]
		require.NoError(t, srv.db.NewUpdate().Model(job).
			Set("status = 'processing'").Set("lease_generation = lease_generation + 1").
			Where("id = ?", job.ID).Returning("lease_generation").Scan(t.Context()))
		require.NoError(t, mediauploadverify.HandleJob(t.Context(), srv.db, srv.handler.storage, job))
		_, err := srv.db.NewUpdate().Model(job).Set("status = 'completed'").Where("id = ?", job.ID).Exec(t.Context())
		require.NoError(t, err)
	}
	return len(jobs)
}

func lowerDeferredVerificationThreshold(t *testing.T, bytes int64) {
	t.Helper()
	previous := DeferredUploadVerificationBytes
	DeferredUploadVerificationBytes = bytes
	t.Cleanup(func() { DeferredUploadVerificationBytes = previous })
}

// The threshold is package state, so these tests do not run in parallel.
//
//nolint:paralleltest // mutates DeferredUploadVerificationBytes
func TestDeferredUploadVerification(t *testing.T) {
	lowerDeferredVerificationThreshold(t, 1024)

	t.Run("multipart upload completes after the job verifies it", func(t *testing.T) {
		storage := newFakeMultipartStorage()
		srv := newMediaDirectUploadTestServer(t, storage, entitlements.NewSelfHostedService())
		session := createMultipartSession(t, srv, true)
		row := loadUploadRow(t, srv, session.MediaID)
		content := deferredTestVideo(int(multipartTestSize))
		for partNumber := int32(1); partNumber <= 5; partNumber++ {
			start := int64(partNumber-1) * 16 * mib
			storage.putPart(t, row.MultipartUploadID, partNumber, content[start:min(start+16*mib, multipartTestSize)])
		}

		requireVerifying(t, completeUpload(t, srv, session.MediaID, true), session.MediaID)
		requireVerifying(t, completeUpload(t, srv, session.MediaID, true), session.MediaID)
		require.Equal(t, 1, storage.completed, "a pending call never assembles the object twice")
		row = loadUploadRow(t, srv, session.MediaID)
		require.Empty(t, row.MultipartUploadID)
		require.Equal(t, mediaProcessingStatus, row.ProcessingStatus)

		require.Equal(t, 1, runVerifyJobs(t, srv, session.MediaID), "repeated calls share one active job")
		complete := completeUpload(t, srv, session.MediaID, true)
		require.Equal(t, http.StatusOK, complete.Code, complete.Body.String())
		var result MediaUploadResult
		require.NoError(t, json.Unmarshal(complete.Body.Bytes(), &result))
		require.Equal(t, session.MediaID, result.ID)
		require.Equal(t, multipartTestSize, result.Size)
		require.False(t, result.Deduped)
		hash := sha256.Sum256(content)
		row = loadUploadRow(t, srv, session.MediaID)
		require.Equal(t, mediaReadyStatus, row.ProcessingStatus)
		require.Equal(t, hex.EncodeToString(hash[:]), row.FileHash)
		require.Equal(t, "video/mp4", row.MimeType)
	})

	t.Run("an identical existing file is reused", func(t *testing.T) {
		storage := newFakeDirectUploadStorage()
		srv := newMediaDirectUploadTestServer(t, storage, entitlements.NewSelfHostedService())
		content := deferredTestVideo(4096)
		hash := sha256.Sum256(content)
		storage.objects["existing.mp4"] = content
		_, err := srv.db.NewInsert().Model(&models.MediaAttachment{
			ID: "existing", WorkspaceID: "ws-1", FilePath: "existing.mp4", FileHash: hex.EncodeToString(hash[:]),
			Size: int64(len(content)), AssetKind: "library", MimeType: "video/mp4", ProcessingStatus: mediaReadyStatus,
			CreatedAt: time.Now().UTC(),
		}).Exec(t.Context())
		require.NoError(t, err)

		mediaID := srv.createUploadSession(t, "again.mp4", "video/mp4", int64(len(content)))
		storage.objects[mediaID+".mp4"] = content
		requireVerifying(t, completeUpload(t, srv, mediaID, true), mediaID)
		require.Equal(t, 1, runVerifyJobs(t, srv, mediaID))
		complete := completeUpload(t, srv, mediaID, true)
		require.Equal(t, http.StatusOK, complete.Code, complete.Body.String())
		var result MediaUploadResult
		require.NoError(t, json.Unmarshal(complete.Body.Bytes(), &result))
		require.True(t, result.Deduped)
		require.Equal(t, "existing", result.ID)
		require.Equal(t, mediaFailedStatus, loadUploadRow(t, srv, mediaID).ProcessingStatus, "the duplicate reservation is retired")
	})

	t.Run("repair only copies the verified video", func(t *testing.T) {
		storage := newFakeDirectUploadStorage()
		srv := newMediaDirectUploadTestServer(t, storage, entitlements.NewSelfHostedService())
		content := deferredTestVideo(4096)
		hash := sha256.Sum256(content)
		_, err := srv.db.NewInsert().Model(&models.MediaAttachment{
			ID: "missing", WorkspaceID: "ws-1", FilePath: "missing.mp4", FileHash: hex.EncodeToString(hash[:]),
			Size: int64(len(content)), MimeType: "video/mp4", ProcessingStatus: mediaReadyStatus,
		}).Exec(t.Context())
		require.NoError(t, err)
		id := srv.createUploadSession(t, "again.mp4", "video/mp4", int64(len(content)))
		storage.objects[id+".mp4"] = content
		requireVerifying(t, completeUpload(t, srv, id, true), id)
		require.Equal(t, 1, runVerifyJobs(t, srv, id))
		sealed := loadUploadRow(t, srv, id).FilePath
		storage.objects[id+".mp4"] = bytes.Repeat([]byte("y"), len(content))
		storage.objects[sealed] = bytes.Repeat([]byte("x"), len(content))
		failed := completeUpload(t, srv, id, true)
		require.Equal(t, http.StatusServiceUnavailable, failed.Code)
		require.NotContains(t, storage.objects, "missing.mp4")
		storage.objects[sealed] = content
		repaired := completeUpload(t, srv, id, true)
		require.Equal(t, http.StatusOK, repaired.Code, repaired.Body.String())
		require.Equal(t, content, storage.objects["missing.mp4"])
		require.NotContains(t, storage.objects, sealed)
		runStorageDeletes(t, srv, time.Now())
		require.NotContains(t, storage.objects, id+".mp4")
	})

	t.Run("a size mismatch found by the job fails completion", func(t *testing.T) {
		storage := newFakeDirectUploadStorage()
		srv := newMediaDirectUploadTestServer(t, storage, entitlements.NewSelfHostedService())
		content := deferredTestVideo(4096)
		mediaID := srv.createUploadSession(t, "short.mp4", "video/mp4", int64(len(content)))
		storage.objects[mediaID+".mp4"] = content[:3000]
		requireVerifying(t, completeUpload(t, srv, mediaID, true), mediaID)
		require.Equal(t, 1, runVerifyJobs(t, srv, mediaID))
		complete := completeUpload(t, srv, mediaID, true)
		require.Equal(t, http.StatusBadRequest, complete.Code, complete.Body.String())
		require.Contains(t, complete.Body.String(), "The file changed while it was uploading")
		row := loadUploadRow(t, srv, mediaID)
		require.Equal(t, mediaFailedStatus, row.ProcessingStatus)
		require.True(t, strings.HasPrefix(row.FileHash, "pending:"))
		require.Contains(t, storage.deleted, mediaID+".mp4")
	})

	t.Run("a job that lost its lease records nothing", func(t *testing.T) {
		storage := newFakeDirectUploadStorage()
		srv := newMediaDirectUploadTestServer(t, storage, entitlements.NewSelfHostedService())
		content := deferredTestVideo(4096)
		mediaID := srv.createUploadSession(t, "clip.mp4", "video/mp4", int64(len(content)))
		storage.objects[mediaID+".mp4"] = content
		requireVerifying(t, completeUpload(t, srv, mediaID, true), mediaID)
		var job models.Job
		require.NoError(t, srv.db.NewUpdate().Model(&job).
			Set("status = 'processing'").Set("lease_generation = lease_generation + 1").
			Where("type = ? AND scope_id = ?", jobregistry.TypeMediaUploadVerify, mediaID).Returning("id, type, payload, lease_generation").Scan(t.Context()))
		stale := job
		stale.LeaseGeneration--
		require.Error(t, mediauploadverify.HandleJob(t.Context(), srv.db, storage, &stale))
		require.Empty(t, loadUploadRow(t, srv, mediaID).UploadVerifiedHash)
		requireVerifying(t, completeUpload(t, srv, mediaID, true), mediaID)
	})

	t.Run("without accept_pending a large upload completes inline", func(t *testing.T) {
		storage := newFakeDirectUploadStorage()
		srv := newMediaDirectUploadTestServer(t, storage, entitlements.NewSelfHostedService())
		content := deferredTestVideo(4096)
		mediaID := srv.createUploadSession(t, "clip.mp4", "video/mp4", int64(len(content)))
		storage.objects[mediaID+".mp4"] = content
		complete := completeUpload(t, srv, mediaID, false)
		require.Equal(t, http.StatusOK, complete.Code, complete.Body.String())
		require.Empty(t, complete.Header().Get("Retry-After"))
		require.Equal(t, mediaReadyStatus, loadUploadRow(t, srv, mediaID).ProcessingStatus)
		count, err := srv.db.NewSelect().Model((*models.Job)(nil)).Where("type = ?", jobregistry.TypeMediaUploadVerify).Count(t.Context())
		require.NoError(t, err)
		require.Zero(t, count)
	})
}
