package handlers

import (
	"errors"
	"io/fs"
	"net/http"
	"sync"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/labstack/echo/v4"
	echoMiddleware "github.com/labstack/echo/v4/middleware"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/database/migrations"
	"github.com/openpost/backend/internal/services/instancebackup"
	"github.com/uptrace/bun"
)

const (
	instanceBackupMaxUploadBytes = 64 << 30
	instanceBackupRestartDelay   = time.Second
	instanceBackupConfirmWord    = "restore"
)

type InstanceBackupConfig struct {
	MediaSnapshotMu *sync.RWMutex
	Paths           instancebackup.Paths
	AppVersion      string
	DatabaseDriver  string
	StorageDriver   string
	EncryptionKey   string
	ProcessRole     string
	Restart         func()
}

type InstanceBackupHandler struct {
	db         *bun.DB
	authn      middleware.Authenticator
	config     InstanceBackupConfig
	busy       sync.Mutex
	restarting bool
	now        func() time.Time

	restartDelay time.Duration
}

type instanceBackupSummary struct {
	CreatedAt     time.Time `json:"created_at"`
	AppVersion    string    `json:"app_version"`
	DatabaseBytes int64     `json:"database_bytes"`
	MediaFiles    int       `json:"media_files"`
	MediaBytes    int64     `json:"media_bytes"`
	SchemaVersion int64     `json:"schema_version"`
	StagedAt      time.Time `json:"staged_at,omitzero"`
}

type instanceRestorePoint struct {
	Name      string    `json:"name"`
	CreatedAt time.Time `json:"created_at"`
	Bytes     int64     `json:"bytes"`
}

type instanceBackupStatus struct {
	Supported         bool                   `json:"supported"`
	UnsupportedReason string                 `json:"unsupported_reason,omitempty"`
	Pending           *instanceBackupSummary `json:"pending,omitempty"`
	RestorePoints     []instanceRestorePoint `json:"restore_points"`
}

func NewInstanceBackupHandler(db *bun.DB, authenticator middleware.Authenticator, config InstanceBackupConfig) *InstanceBackupHandler {
	return &InstanceBackupHandler{db: db, authn: authenticator, config: config, now: time.Now, restartDelay: instanceBackupRestartDelay}
}

func (h *InstanceBackupHandler) RegisterRoutes(e *echo.Echo) {
	auth := middleware.BearerMiddleware(h.authn)
	e.GET("/api/v1/admin/backup", h.status, auth)
	e.GET("/api/v1/admin/backup/export", h.export, auth)
	e.POST("/api/v1/admin/backup/restore/upload", h.upload, echoMiddleware.BodyLimit("64G"), auth)
	e.POST("/api/v1/admin/backup/restore/confirm", h.confirm, auth)
	e.DELETE("/api/v1/admin/backup/restore/pending", h.cancel, auth)
	e.DELETE("/api/v1/admin/backup/restore-points/:name", h.deleteRestorePoint, auth)
}

func (h *InstanceBackupHandler) unsupportedReason() string {
	switch {
	case h.config.DatabaseDriver != "sqlite" || h.config.Paths.DatabaseFile == "":
		return "database"
	case h.config.StorageDriver != "local":
		return "storage"
	case h.config.Paths.Validate() != nil:
		return "storage"
	case h.config.ProcessRole != "all":
		return "process_role"
	}
	return ""
}

func (h *InstanceBackupHandler) authorize(c echo.Context) error {
	if err := requireBrowserSessionInstanceAdmin(c.Request().Context(), h.db); err != nil {
		var statusErr huma.StatusError
		if errors.As(err, &statusErr) {
			return c.JSON(statusErr.GetStatus(), map[string]string{fieldError: statusErr.Error()})
		}
		return writeProblem(c, http.StatusForbidden, "", "instance admin role required")
	}
	if reason := h.unsupportedReason(); reason != "" {
		return writeProblem(c, http.StatusConflict, "unsupported_"+reason, "backup is not available for this setup")
	}
	return nil
}

func (h *InstanceBackupHandler) current() (instancebackup.Current, error) {
	latest, err := migrations.LatestVersion()
	if err != nil {
		return instancebackup.Current{}, err
	}
	return instancebackup.Current{
		DatabaseDriver:           h.config.DatabaseDriver,
		StorageDriver:            h.config.StorageDriver,
		SchemaVersion:            latest,
		EncryptionKeyFingerprint: instancebackup.KeyFingerprint(h.config.EncryptionKey),
	}, nil
}

func (h *InstanceBackupHandler) status(c echo.Context) error {
	if err := requireBrowserSessionInstanceAdmin(c.Request().Context(), h.db); err != nil {
		var statusErr huma.StatusError
		if errors.As(err, &statusErr) {
			return c.JSON(statusErr.GetStatus(), map[string]string{fieldError: statusErr.Error()})
		}
		return writeProblem(c, http.StatusForbidden, "", "instance admin role required")
	}
	response := instanceBackupStatus{RestorePoints: []instanceRestorePoint{}}
	if reason := h.unsupportedReason(); reason != "" {
		response.UnsupportedReason = reason
		return c.JSON(http.StatusOK, response)
	}
	response.Supported = true
	pending, err := instancebackup.ReadPending(h.config.Paths)
	if err != nil {
		return writeProblem(c, http.StatusInternalServerError, "", "failed to read the staged restore")
	}
	if pending != nil {
		summary := summarizeBackup(pending.Manifest)
		summary.StagedAt = pending.StagedAt
		response.Pending = &summary
	}
	points, err := instancebackup.ListRestorePoints(h.config.Paths)
	if err != nil {
		return writeProblem(c, http.StatusInternalServerError, "", "failed to list restore points")
	}
	for _, point := range points {
		response.RestorePoints = append(response.RestorePoints, instanceRestorePoint{Name: point.Name, CreatedAt: point.CreatedAt, Bytes: point.Bytes})
	}
	return c.JSON(http.StatusOK, response)
}

func (h *InstanceBackupHandler) export(c echo.Context) error {
	if err := h.authorize(c); err != nil || c.Response().Committed {
		return err
	}
	if !h.busy.TryLock() {
		return writeProblem(c, http.StatusConflict, "busy", "another backup operation is in progress")
	}
	defer h.busy.Unlock()
	if h.restarting {
		return writeProblem(c, http.StatusConflict, "busy", "the server is restarting")
	}

	filename := "openpost-backup-" + h.now().UTC().Format("20060102-150405") + ".zip"
	response := c.Response()
	response.Header().Set(echo.HeaderContentType, "application/zip")
	response.Header().Set(echo.HeaderContentDisposition, `attachment; filename="`+filename+`"`)
	response.Header().Set("Cache-Control", "no-store")
	response.WriteHeader(http.StatusOK)

	_, err := instancebackup.WriteArchive(c.Request().Context(), h.db, instancebackup.ExportOptions{
		AppVersion:               h.config.AppVersion,
		DatabaseDriver:           h.config.DatabaseDriver,
		StorageDriver:            h.config.StorageDriver,
		EncryptionKeyFingerprint: instancebackup.KeyFingerprint(h.config.EncryptionKey),
		Paths:                    h.config.Paths,
		MediaSnapshotMu:          h.config.MediaSnapshotMu,
		Now:                      h.now,
	}, response)
	if err != nil {
		c.Logger().Errorf("instance backup export failed: %v", err)
		panic(http.ErrAbortHandler)
	}
	return nil
}

func (h *InstanceBackupHandler) upload(c echo.Context) error {
	if err := h.authorize(c); err != nil || c.Response().Committed {
		return err
	}
	if !h.busy.TryLock() {
		return writeProblem(c, http.StatusConflict, "busy", "another backup operation is in progress")
	}
	defer h.busy.Unlock()
	if h.restarting {
		return writeProblem(c, http.StatusConflict, "busy", "the server is restarting")
	}

	current, err := h.current()
	if err != nil {
		return writeProblem(c, http.StatusInternalServerError, "", "failed to read the schema version")
	}
	body := http.MaxBytesReader(c.Response(), c.Request().Body, instanceBackupMaxUploadBytes)
	manifest, err := instancebackup.Stage(c.Request().Context(), h.config.Paths, current, body, h.now())
	if err != nil {
		return h.stageFailure(c, err)
	}
	summary := summarizeBackup(manifest)
	summary.StagedAt = h.now().UTC()
	return c.JSON(http.StatusOK, summary)
}

func (h *InstanceBackupHandler) stageFailure(c echo.Context, err error) error {
	switch {
	case errors.Is(err, instancebackup.ErrInvalidArchive):
		return writeProblem(c, http.StatusBadRequest, "invalid_backup", err.Error())
	case errors.Is(err, instancebackup.ErrUnsupportedBackup):
		return writeProblem(c, http.StatusUnprocessableEntity, "incompatible_backup", err.Error())
	case errors.Is(err, instancebackup.ErrBackupTooNew):
		return writeProblem(c, http.StatusUnprocessableEntity, "backup_too_new", err.Error())
	case errors.Is(err, instancebackup.ErrKeyMismatch):
		return writeProblem(c, http.StatusUnprocessableEntity, "key_mismatch", err.Error())
	}
	c.Logger().Errorf("instance backup staging failed: %v", err)
	return writeProblem(c, http.StatusInternalServerError, "stage_failed", "failed to prepare the backup for restore")
}

func (h *InstanceBackupHandler) confirm(c echo.Context) error {
	if err := h.authorize(c); err != nil || c.Response().Committed {
		return err
	}
	var body struct {
		Confirm string `json:"confirm"`
	}
	if err := c.Bind(&body); err != nil || body.Confirm != instanceBackupConfirmWord {
		return writeProblem(c, http.StatusBadRequest, "confirmation_required", "confirmation text does not match")
	}
	if !h.busy.TryLock() {
		return writeProblem(c, http.StatusConflict, "busy", "another backup operation is in progress")
	}
	defer h.busy.Unlock()
	if h.restarting {
		return writeProblem(c, http.StatusConflict, "busy", "the server is restarting")
	}

	pending, err := instancebackup.ReadPending(h.config.Paths)
	if err != nil {
		return writeProblem(c, http.StatusInternalServerError, "", "failed to read the staged restore")
	}
	if pending == nil {
		return writeProblem(c, http.StatusConflict, "nothing_staged", "no backup is staged for restore")
	}
	if h.config.Restart == nil {
		return writeProblem(c, http.StatusConflict, "restart_unavailable", "this server cannot restart itself")
	}
	if err := instancebackup.ConfirmPending(h.config.Paths); err != nil {
		return writeProblem(c, http.StatusInternalServerError, "", "failed to confirm the staged restore")
	}
	h.restarting = true
	restart := h.config.Restart
	time.AfterFunc(h.restartDelay, restart)
	return c.JSON(http.StatusAccepted, map[string]bool{"restarting": true})
}

func (h *InstanceBackupHandler) cancel(c echo.Context) error {
	if err := h.authorize(c); err != nil || c.Response().Committed {
		return err
	}
	if !h.busy.TryLock() {
		return writeProblem(c, http.StatusConflict, "busy", "another backup operation is in progress")
	}
	defer h.busy.Unlock()
	if h.restarting {
		return writeProblem(c, http.StatusConflict, "busy", "the server is restarting")
	}
	if err := instancebackup.CancelPending(h.config.Paths); err != nil {
		return writeProblem(c, http.StatusInternalServerError, "", "failed to discard the staged restore")
	}
	return c.NoContent(http.StatusNoContent)
}

func (h *InstanceBackupHandler) deleteRestorePoint(c echo.Context) error {
	if err := h.authorize(c); err != nil || c.Response().Committed {
		return err
	}
	if !h.busy.TryLock() {
		return writeProblem(c, http.StatusConflict, "busy", "another backup operation is in progress")
	}
	defer h.busy.Unlock()
	if h.restarting {
		return writeProblem(c, http.StatusConflict, "busy", "the server is restarting")
	}
	err := instancebackup.DeleteRestorePoint(h.config.Paths, c.Param("name"))
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return writeProblem(c, http.StatusNotFound, "", "restore point not found")
	case err != nil:
		return writeProblem(c, http.StatusInternalServerError, "", "failed to delete the restore point")
	}
	return c.NoContent(http.StatusNoContent)
}

func summarizeBackup(manifest instancebackup.Manifest) instanceBackupSummary {
	return instanceBackupSummary{
		CreatedAt:     manifest.CreatedAt,
		AppVersion:    manifest.AppVersion,
		DatabaseBytes: manifest.DatabaseBytes,
		MediaFiles:    manifest.MediaFiles,
		MediaBytes:    manifest.MediaBytes,
		SchemaVersion: manifest.SchemaVersion,
	}
}
