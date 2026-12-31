package handlers

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/instancebackup"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

type instanceBackupTestServer struct {
	echo     *echo.Echo
	restarts *atomic.Int32
	paths    instancebackup.Paths
}

func newInstanceBackupTestServer(t *testing.T, isAdmin bool, authenticator middleware.Authenticator) *instanceBackupTestServer {
	t.Helper()
	db := testdb.New(t)
	_, err := db.NewInsert().Model(&models.User{
		ID: "user-1", Email: "user@example.com", PasswordHash: "hash", IsAdmin: isAdmin, CreatedAt: time.Now().UTC(),
	}).Exec(context.Background())
	require.NoError(t, err)

	root := t.TempDir()
	paths := instancebackup.Paths{DataDir: root, MediaDir: filepath.Join(root, "media")}
	require.NoError(t, os.MkdirAll(paths.MediaDir, 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(paths.MediaDir, "photo.png"), []byte("photo"), 0o644))

	restarts := &atomic.Int32{}
	config := InstanceBackupConfig{
		Paths:         paths,
		AppVersion:    "test",
		StorageDriver: "local",
		EncryptionKey: strings.Repeat("k", 32),
		ProcessRole:   "all",
		Restart:       func() { restarts.Add(1) },
	}
	handler := NewInstanceBackupHandler(db, authenticator, config)
	handler.restartDelay = time.Millisecond
	e := echo.New()
	handler.RegisterRoutes(e)
	return &instanceBackupTestServer{echo: e, restarts: restarts, paths: paths}
}

func (s *instanceBackupTestServer) do(t *testing.T, method, path string, body []byte, contentType string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequestWithContext(t.Context(), method, path, bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer web-token")
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	rec := httptest.NewRecorder()
	s.echo.ServeHTTP(rec, req)
	return rec
}

func TestInstanceBackupRequiresBrowserSessionAdmin(t *testing.T) {
	t.Run("non-admin session", func(t *testing.T) {
		server := newInstanceBackupTestServer(t, false, browserSessionTestAuthenticator())
		for _, path := range []string{"/api/v1/admin/backup", "/api/v1/admin/backup/export"} {
			response := server.do(t, http.MethodGet, path, nil, "")
			require.Equal(t, http.StatusForbidden, response.Code, path+": "+response.Body.String())
		}
		response := server.do(t, http.MethodPost, "/api/v1/admin/backup/restore/upload", []byte("x"), "application/zip")
		require.Equal(t, http.StatusForbidden, response.Code, response.Body.String())
	})

	t.Run("API token", func(t *testing.T) {
		server := newInstanceBackupTestServer(t, true, unboundCLIFullTestAuthenticator())
		response := server.do(t, http.MethodGet, "/api/v1/admin/backup/export", nil, "")
		require.Equal(t, http.StatusForbidden, response.Code, response.Body.String())
	})
}

func TestInstanceBackupBoundsRestoreConfirmation(t *testing.T) {
	t.Parallel()
	server := newInstanceBackupTestServer(t, true, browserSessionTestAuthenticator())
	body := []byte(`{"extra":"` + strings.Repeat("x", 70<<10) + `","confirm":"restore"}`)
	response := server.do(t, http.MethodPost, "/api/v1/admin/backup/restore/confirm", body, "application/json")
	require.Equal(t, http.StatusRequestEntityTooLarge, response.Code, response.Body.String())
	require.Zero(t, server.restarts.Load())
}

func TestInstanceBackupExportAndStagedRestore(t *testing.T) {
	t.Parallel()
	server := newInstanceBackupTestServer(t, true, browserSessionTestAuthenticator())

	export := server.do(t, http.MethodGet, "/api/v1/admin/backup/export", nil, "")
	require.Equal(t, http.StatusOK, export.Code, export.Body.String())
	require.Equal(t, "application/zip", export.Header().Get("Content-Type"))
	require.Contains(t, export.Header().Get("Content-Disposition"), "openpost-backup-")
	archive, err := zip.NewReader(bytes.NewReader(export.Body.Bytes()), int64(export.Body.Len()))
	require.NoError(t, err)
	names := make([]string, 0, len(archive.File))
	for _, file := range archive.File {
		names = append(names, file.Name)
	}
	require.Contains(t, names, "manifest.json")
	require.Contains(t, names, "media/photo.png")
	require.Contains(t, names, "database/users.copy")

	upload := server.do(t, http.MethodPost, "/api/v1/admin/backup/restore/upload", export.Body.Bytes(), "application/zip")
	require.Equal(t, http.StatusOK, upload.Code, upload.Body.String())
	var summary instanceBackupSummary
	require.NoError(t, json.Unmarshal(upload.Body.Bytes(), &summary))
	require.Equal(t, 1, summary.MediaFiles)

	status := server.do(t, http.MethodGet, "/api/v1/admin/backup", nil, "")
	var body instanceBackupStatus
	require.NoError(t, json.Unmarshal(status.Body.Bytes(), &body))
	require.True(t, body.Supported)
	require.NotNil(t, body.Pending)
	staged, err := instancebackup.ReadPending(server.paths)
	require.NoError(t, err)
	require.False(t, staged.Confirmed)

	rejected := server.do(t, http.MethodPost, "/api/v1/admin/backup/restore/confirm", []byte(`{"confirm":"yes"}`), "application/json")
	require.Equal(t, http.StatusBadRequest, rejected.Code, rejected.Body.String())
	require.Zero(t, server.restarts.Load())

	confirmed := server.do(t, http.MethodPost, "/api/v1/admin/backup/restore/confirm", []byte(`{"confirm":"restore"}`), "application/json")
	require.Equal(t, http.StatusAccepted, confirmed.Code, confirmed.Body.String())
	staged, err = instancebackup.ReadPending(server.paths)
	require.NoError(t, err)
	require.True(t, staged.Confirmed)
	require.Equal(t, http.StatusConflict, server.do(t, http.MethodDelete, "/api/v1/admin/backup/restore/pending", nil, "").Code)
	require.Eventually(t, func() bool { return server.restarts.Load() == 1 }, time.Second, 5*time.Millisecond)
}

func TestInstanceBackupRejectsInvalidUploadAndCancelsStagedRestore(t *testing.T) {
	t.Parallel()
	server := newInstanceBackupTestServer(t, true, browserSessionTestAuthenticator())

	invalid := server.do(t, http.MethodPost, "/api/v1/admin/backup/restore/upload", []byte("not a backup"), "application/zip")
	require.Equal(t, http.StatusBadRequest, invalid.Code, invalid.Body.String())
	require.Contains(t, invalid.Body.String(), "invalid_backup")

	nothing := server.do(t, http.MethodPost, "/api/v1/admin/backup/restore/confirm", []byte(`{"confirm":"restore"}`), "application/json")
	require.Equal(t, http.StatusConflict, nothing.Code, nothing.Body.String())

	export := server.do(t, http.MethodGet, "/api/v1/admin/backup/export", nil, "")
	require.Equal(t, http.StatusOK, export.Code)
	require.Equal(t, http.StatusOK, server.do(t, http.MethodPost, "/api/v1/admin/backup/restore/upload", export.Body.Bytes(), "application/zip").Code)

	cancelled := server.do(t, http.MethodDelete, "/api/v1/admin/backup/restore/pending", nil, "")
	require.Equal(t, http.StatusNoContent, cancelled.Code, cancelled.Body.String())
	pending, err := instancebackup.ReadPending(server.paths)
	require.NoError(t, err)
	require.Nil(t, pending)
}
