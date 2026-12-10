package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/apitokens"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/services/medialifecycle"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/services/usage"
	"github.com/stretchr/testify/require"
)

const mib = 1024 * 1024

// fakeMultipartStorage holds parts the way S3 does: by upload ID, separate
// from objects, until completion assembles them.
type fakeMultipartStorage struct {
	*fakeDirectUploadStorage
	uploads   map[string]*fakeMultipartObject
	signed    []mediastore.PresignUploadPartInput
	aborted   []string
	completed int
}

type fakeMultipartObject struct {
	key   string
	parts map[int32][]byte
}

func newFakeMultipartStorage() *fakeMultipartStorage {
	return &fakeMultipartStorage{fakeDirectUploadStorage: newFakeDirectUploadStorage(), uploads: map[string]*fakeMultipartObject{}}
}

func (s *fakeMultipartStorage) CreateMultipartUpload(_ context.Context, key, _ string) (string, error) {
	uploadID := fmt.Sprintf("mpu-%d", len(s.uploads)+len(s.aborted)+s.completed+1)
	s.uploads[uploadID] = &fakeMultipartObject{key: key, parts: map[int32][]byte{}}
	return uploadID, nil
}

func (s *fakeMultipartStorage) PresignUploadPart(_ context.Context, input mediastore.PresignUploadPartInput) (*mediastore.DirectUploadSession, error) {
	s.signed = append(s.signed, input)
	return &mediastore.DirectUploadSession{
		Method:    http.MethodPut,
		URL:       fmt.Sprintf("https://uploads.openpost.test/%s?partNumber=%d&uploadId=%s", input.Key, input.PartNumber, input.UploadID),
		Headers:   map[string]string{},
		Key:       input.Key,
		ExpiresAt: time.Now().UTC().Add(input.ExpiresIn),
	}, nil
}

func (s *fakeMultipartStorage) CompleteMultipartUpload(_ context.Context, key, uploadID string, layout mediastore.MultipartLayout) error {
	upload := s.uploads[uploadID]
	if upload == nil || upload.key != key {
		return mediastore.ErrMultipartUploadNotFound
	}
	var assembled bytes.Buffer
	for partNumber := int32(1); partNumber <= int32(layout.PartCount()); partNumber++ {
		expected, _ := layout.PartLength(partNumber)
		if int64(len(upload.parts[partNumber])) != expected {
			return mediastore.ErrMultipartUploadIncomplete
		}
		assembled.Write(upload.parts[partNumber])
	}
	s.objects[key] = assembled.Bytes()
	delete(s.uploads, uploadID)
	s.completed++
	return nil
}

func (s *fakeMultipartStorage) AbortMultipartUpload(_ context.Context, _ string, uploadID string) error {
	s.aborted = append(s.aborted, uploadID)
	delete(s.uploads, uploadID)
	return nil
}

func (s *fakeMultipartStorage) putPart(t *testing.T, uploadID string, partNumber int32, body []byte) {
	t.Helper()
	require.NotNil(t, s.uploads[uploadID])
	s.uploads[uploadID].parts[partNumber] = body
}

type multipartSessionResponse struct {
	MediaID string `json:"media_id"`
	Upload  struct {
		Mode      string                    `json:"mode"`
		Method    string                    `json:"method"`
		URL       string                    `json:"url"`
		Multipart *MultipartMediaUploadPlan `json:"multipart"`
	} `json:"upload"`
}

// multipartTestSize is four 16 MiB parts and a one-byte remainder.
const multipartTestSize = int64(64*mib + 1)

func createMultipartSession(t *testing.T, srv *mediaDirectUploadTestServer, accept bool) multipartSessionResponse {
	t.Helper()
	resp := srv.postJSON(t, "/api/v1/media/upload-session", map[string]any{
		"workspace_id": "ws-1", "filename": "clip.mp4", "mime_type": "video/mp4", "size": multipartTestSize, "accept_multipart": accept,
	})
	require.Equal(t, http.StatusOK, resp.Code, resp.Body.String())
	var session multipartSessionResponse
	require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &session))
	return session
}

func signParts(t *testing.T, srv *mediaDirectUploadTestServer, mediaID, workspaceID string, partNumbers ...int32) (int, []SignedMediaUploadPart) {
	t.Helper()
	resp := srv.postJSON(t, "/api/v1/media/upload-session/"+mediaID+"/parts", map[string]any{"workspace_id": workspaceID, "part_numbers": partNumbers})
	var out struct {
		Parts []SignedMediaUploadPart `json:"parts"`
	}
	if resp.Code == http.StatusOK {
		require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &out))
	}
	return resp.Code, out.Parts
}

func loadUploadRow(t *testing.T, srv *mediaDirectUploadTestServer, mediaID string) models.MediaAttachment {
	t.Helper()
	var media models.MediaAttachment
	require.NoError(t, srv.db.NewSelect().Model(&media).Where("id = ?", mediaID).Scan(t.Context()))
	return media
}

func TestMultipartUploadSessionCompletesFromStoredParts(t *testing.T) {
	t.Parallel()
	storage := newFakeMultipartStorage()
	srv := newMediaDirectUploadTestServer(t, storage, entitlements.NewSelfHostedService())
	size := multipartTestSize

	legacy := createMultipartSession(t, srv, false)
	require.Equal(t, "single", legacy.Upload.Mode, "clients that do not accept parts keep one presigned PUT")
	require.Nil(t, legacy.Upload.Multipart)
	require.Empty(t, storage.uploads)

	session := createMultipartSession(t, srv, true)
	require.Equal(t, "multipart", session.Upload.Mode)
	plan := session.Upload.Multipart
	require.NotNil(t, plan)
	require.Equal(t, int64(16*mib), plan.PartSize)
	require.Equal(t, 5, plan.PartCount, "four 16 MiB parts and a one-byte remainder")
	require.Equal(t, "/api/v1/media/upload-session/"+session.MediaID+"/parts", plan.PartsURL)
	require.Equal(t, "/api/v1/media/upload-session/"+session.MediaID+"/abort", plan.AbortURL)
	require.Equal(t, plan.PartsURL, session.Upload.URL)
	row := loadUploadRow(t, srv, session.MediaID)
	require.NotEmpty(t, row.MultipartUploadID)
	require.Contains(t, storage.uploads, row.MultipartUploadID)

	code, parts := signParts(t, srv, session.MediaID, "ws-1", 1, 5)
	require.Equal(t, http.StatusOK, code)
	require.Len(t, parts, 2)
	require.Equal(t, int64(16*mib), parts[0].Size)
	require.Equal(t, int64(1), parts[1].Size)
	require.Equal(t, []int64{16 * mib, 1}, []int64{storage.signed[0].Size, storage.signed[1].Size}, "storage signs each part with its exact length")
	require.LessOrEqual(t, storage.signed[0].ExpiresIn, time.Hour)
	for _, invalid := range [][]int32{{0}, {6}, {2, 2}} {
		code, _ = signParts(t, srv, session.MediaID, "ws-1", invalid...)
		require.Equal(t, http.StatusBadRequest, code, "part numbers %v", invalid)
	}
	code, _ = signParts(t, srv, session.MediaID, "ws-2", 1)
	require.Equal(t, http.StatusForbidden, code, "another Workspace cannot sign this upload")

	content := bytes.Repeat([]byte("a"), int(size))
	copy(content, "\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom")
	for partNumber := int32(1); partNumber <= 4; partNumber++ {
		start := int64(partNumber-1) * 16 * mib
		storage.putPart(t, row.MultipartUploadID, partNumber, content[start:start+16*mib])
	}
	complete := srv.postJSON(t, "/api/v1/media/upload-session/"+session.MediaID+"/complete", map[string]any{"workspace_id": "ws-1"})
	require.Equal(t, http.StatusBadRequest, complete.Code, complete.Body.String())
	require.Contains(t, complete.Body.String(), "parts of this upload are missing")
	row = loadUploadRow(t, srv, session.MediaID)
	require.Equal(t, mediaProcessingStatus, row.ProcessingStatus, "a missing part leaves the session resumable")
	require.Empty(t, storage.aborted)

	storage.putPart(t, row.MultipartUploadID, 5, content[size-1:])
	complete = srv.postJSON(t, "/api/v1/media/upload-session/"+session.MediaID+"/complete", map[string]any{"workspace_id": "ws-1"})
	require.Equal(t, http.StatusOK, complete.Code, complete.Body.String())
	var result MediaUploadResult
	require.NoError(t, json.Unmarshal(complete.Body.Bytes(), &result))
	require.Equal(t, size, result.Size)
	row = loadUploadRow(t, srv, session.MediaID)
	require.Equal(t, mediaReadyStatus, row.ProcessingStatus)
	require.Empty(t, row.MultipartUploadID)
	require.False(t, strings.HasPrefix(row.FileHash, "pending:"))
	require.Equal(t, 1, storage.completed)

	code, _ = signParts(t, srv, session.MediaID, "ws-1", 1)
	require.Equal(t, http.StatusBadRequest, code, "a finished upload accepts no more parts")
	abort := srv.postJSON(t, "/api/v1/media/upload-session/"+session.MediaID+"/abort", map[string]any{"workspace_id": "ws-1"})
	require.Equal(t, http.StatusConflict, abort.Code, "cancelling cannot remove finished media")
}

func TestMultipartUploadRoutesRequireMediaWriteScope(t *testing.T) {
	t.Parallel()
	storage := newFakeMultipartStorage()
	authenticator := &mutableMediaScopeAuthenticator{scope: apitokens.ScopeAPIWrite, workspaceID: "ws-1"}
	srv := newMediaDirectUploadTestServerWithAuthenticator(t, storage, entitlements.NewSelfHostedService(), authenticator)
	session := createMultipartSession(t, srv, true)

	authenticator.scope = apitokens.ScopeAPIRead
	code, _ := signParts(t, srv, session.MediaID, "ws-1", 1)
	require.Equal(t, http.StatusForbidden, code)
	abort := srv.postJSON(t, "/api/v1/media/upload-session/"+session.MediaID+"/abort", map[string]any{"workspace_id": "ws-1"})
	require.Equal(t, http.StatusForbidden, abort.Code)
	require.Empty(t, storage.aborted)

	authenticator.scope = apitokens.ScopeAPIWrite
	code, _ = signParts(t, srv, session.MediaID, "ws-1", 1)
	require.Equal(t, http.StatusOK, code)
}

func TestMultipartUploadAbortAndExpiryReleaseStorage(t *testing.T) {
	t.Parallel()
	base := newMCPTestServer(t)
	for _, model := range []any{(*models.VideoProjectRevision)(nil), (*models.VideoProjectMutation)(nil), (*models.VideoProjectCheckpoint)(nil), (*models.VideoProjectConflict)(nil)} {
		_, err := base.db.NewCreateTable().Model(model).IfNotExists().Exec(t.Context())
		require.NoError(t, err)
	}
	storage := newFakeMultipartStorage()
	handler := NewMediaHandler(base.db, storage, nil, testAuthenticator{}, nil)
	handler.SetEntitlement(entitlements.NewSelfHostedService())
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Multipart", "1"))
	handler.RegisterRoutes(api)
	handler.RegisterLegacyRoutes(e)
	srv := &mediaDirectUploadTestServer{echo: e, db: base.db, handler: handler, usage: usage.NewService(base.db)}

	cancelled := createMultipartSession(t, srv, true)
	cancelledRow := loadUploadRow(t, srv, cancelled.MediaID)
	contentReq := httptest.NewRequestWithContext(t.Context(), http.MethodPut, "/api/v1/media/upload-session/"+cancelled.MediaID+"/content", strings.NewReader("abc"))
	contentReq.Header.Set("Authorization", "Bearer web-token")
	content := httptest.NewRecorder()
	srv.echo.ServeHTTP(content, contentReq)
	require.Equal(t, http.StatusBadRequest, content.Code, "parts never stream through the server")
	for range 2 {
		abort := srv.postJSON(t, "/api/v1/media/upload-session/"+cancelled.MediaID+"/abort", map[string]any{"workspace_id": "ws-1"})
		require.Equal(t, http.StatusNoContent, abort.Code, abort.Body.String())
	}
	require.Contains(t, storage.aborted, cancelledRow.MultipartUploadID)
	require.Equal(t, mediaFailedStatus, loadUploadRow(t, srv, cancelled.MediaID).ProcessingStatus)
	code, _ := signParts(t, srv, cancelled.MediaID, "ws-1", 1)
	require.Equal(t, http.StatusBadRequest, code)

	expired := createMultipartSession(t, srv, true)
	expiredRow := loadUploadRow(t, srv, expired.MediaID)
	_, err := base.db.NewUpdate().Model((*models.MediaAttachment)(nil)).Set("created_at = ?", time.Now().UTC().Add(-7*time.Hour)).Where("id = ?", expired.MediaID).Exec(t.Context())
	require.NoError(t, err)
	code, _ = signParts(t, srv, expired.MediaID, "ws-1", 1)
	require.Equal(t, http.StatusGone, code)
	require.NotContains(t, storage.aborted, expiredRow.MultipartUploadID, "expiry leaves the abort to durable cleanup")

	lifecycle := medialifecycle.NewService(base.db, nil)
	require.NoError(t, lifecycle.Sweep(t.Context(), "ws-1", time.Now().UTC().Add(25*time.Hour)))
	var jobs []models.Job
	require.NoError(t, base.db.NewSelect().Model(&jobs).Where("type = ?", "storage_delete").Scan(t.Context()))
	aborts := map[string]string{}
	for _, job := range jobs {
		var payload struct {
			MultipartUploads []struct {
				Key      string `json:"key"`
				UploadID string `json:"upload_id"`
			} `json:"multipart_uploads"`
		}
		require.NoError(t, json.Unmarshal([]byte(job.Payload), &payload))
		for _, upload := range payload.MultipartUploads {
			aborts[upload.UploadID] = upload.Key
		}
	}
	require.Equal(t, expiredRow.FilePath, aborts[expiredRow.MultipartUploadID], "the sweep durably aborts an expired upload")
	require.Equal(t, cancelledRow.FilePath, aborts[cancelledRow.MultipartUploadID], "the sweep repeats a best-effort abort")
}

func TestMultipartUploadReservationFailureAbortsStorageUpload(t *testing.T) {
	t.Parallel()
	storage := newFakeMultipartStorage()
	srv := newMediaDirectUploadTestServer(t, storage, entitlements.NewSelfHostedService())
	failRowsWith(t, srv.db, "media_attachments", "BEFORE INSERT", "", "reservation failed")
	resp := srv.postJSON(t, "/api/v1/media/upload-session", map[string]any{
		"workspace_id": "ws-1", "filename": "clip.mp4", "mime_type": "video/mp4", "size": 64*mib + 1, "accept_multipart": true,
	})
	require.Equal(t, http.StatusInternalServerError, resp.Code, resp.Body.String())
	require.Equal(t, []string{"mpu-1"}, storage.aborted)
	require.Empty(t, storage.uploads)
}

var _ middleware.Authenticator = (*mutableMediaScopeAuthenticator)(nil)
