package handlers

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/google/uuid"
	"github.com/openpost/backend/internal/inflight"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/netguard"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/services/medialifecycle"
	"github.com/openpost/backend/internal/services/usage"
	"github.com/uptrace/bun"
)

func reserveUploadBuffer(ctx context.Context, userID string, size int64) (context.Context, func(), error) {
	ctx, release, err := inflight.WithUploadBuffer(ctx, userID, size)
	if err != nil {
		return ctx, nil, uploadCapacityError(err)
	}
	return ctx, release, nil
}

func uploadCapacityError(err error) error {
	if errors.Is(err, inflight.ErrBusy) {
		return huma.Error429TooManyRequests("Too many uploads in progress. Try again shortly.")
	}
	return err
}

func remoteMediaHTTPClient() *http.Client {
	return netguard.NewHTTPClient(30*time.Second, mediaURLPolicy(), netguard.WithMaxRedirects(10))
}

func mediaURLPolicy() netguard.URLPolicy {
	return netguard.URLPolicy{
		Label:            "url",
		AllowedSchemes:   []string{"http", "https"},
		AllowCustomPorts: true,
	}
}

type remoteSource struct {
	url, userAgent string
	generatedImage bool
	// ownVideo is a video the person published on a connected account.
	ownVideo bool
}

const (
	maxRemoteVideoBytes = 1 << 30
	// The job that copies posts ends after ten minutes.
	remoteVideoTimeout = 8 * time.Minute
)

type remoteFile struct {
	URL           *url.URL
	ContentType   string
	Body          io.Reader
	Size, Limit   int64
	ReservationID string
}

// importRemote holds both the download slot and the Workspace reservation
// through the final save. A failed or duplicate import consumes no quota.
func (h *MediaHandler) importRemote(ctx context.Context, userID, workspaceID string, source remoteSource, consume func(remoteFile) error) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimSpace(source.url), nil)
	if err != nil || req.URL.Host == "" {
		return errors.New("url must be an absolute http(s) URL")
	}
	client := *h.mediaClient
	policy := mediaURLPolicy()
	limit := int64(maxRemoteMediaBytes)
	if source.generatedImage {
		limit = 32 << 20
		policy = netguard.URLPolicy{Label: "image", AllowedSchemes: []string{"https"}}
		client.Timeout = 45 * time.Second
		client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	} else {
		req.Header.Set("User-Agent", source.userAgent)
	}
	if source.ownVideo {
		limit, client.Timeout = maxRemoteVideoBytes, remoteVideoTimeout
	}

	release, err := inflight.AcquireDownload(ctx, userID)
	if err != nil {
		return err
	}
	defer release()
	if err := netguard.ValidateURL(ctx, req.URL, policy); err != nil {
		return err
	}
	pending, err := h.reserveRemote(ctx, workspaceID, limit)
	if err != nil {
		return err
	}
	defer h.releaseRemote(ctx, pending)
	resp, err := client.Do(req)
	if err != nil {
		return errors.New("failed to fetch media url")
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("media url returned HTTP %d", resp.StatusCode)
	}
	if err := netguard.ValidateURL(ctx, resp.Request.URL, policy); err != nil {
		return err
	}
	return h.consumeRemote(ctx, pending, limit, resp, consume)
}

func (h *MediaHandler) consumeRemote(ctx context.Context, pending models.MediaAttachment, limit int64, resp *http.Response, consume func(remoteFile) error) error {
	size := resp.ContentLength
	switch {
	case size == 0:
		return errors.New("remote media is empty")
	case size > limit:
		return errors.New(mediaUploadSizeError(limit))
	case size > pending.Size:
		return errors.New("media quota limit exceeded")
	case size > 0 && size < pending.Size:
		result, err := h.db.NewUpdate().Model(&pending).Set("size = ?", size).WherePK().Where("file_hash = ?", pending.FileHash).Exec(ctx)
		if err != nil {
			return errors.New("failed to reserve media upload")
		}
		if n, err := result.RowsAffected(); err != nil || n != 1 {
			return errors.New("failed to reserve media upload")
		}
		pending.Size = size
	}
	body := http.MaxBytesReader(nil, resp.Body, pending.Size)
	return consume(remoteFile{URL: resp.Request.URL, ContentType: resp.Header.Get("Content-Type"), Body: body, Size: size, Limit: pending.Size, ReservationID: pending.ID})
}

// Pending rows participate in StoredBytes and the abandoned upload sweep.
// Reserve the remaining allowance up to the file cap before GET, then give
// unused space back as soon as the server supplies a length.
func (h *MediaHandler) reserveRemote(ctx context.Context, workspaceID string, limit int64) (models.MediaAttachment, error) {
	id := uuid.NewString()
	now := time.Now().UTC()
	pending := models.MediaAttachment{
		ID: id, WorkspaceID: workspaceID, FilePath: id, FileHash: medialifecycle.RemoteReservationPrefix + id,
		StorageType: h.storage.Driver(), MimeType: defaultMediaMimeType, ProcessingStatus: mediaUploadingStatus,
		Source: "upload", AssetKind: "library", RetentionClass: "library", LastUsedAt: now, CreatedAt: now, Size: limit,
	}
	err := h.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if err := lockWorkspaceRow(ctx, tx, workspaceID); err != nil {
			return err
		}
		if err := medialifecycle.ExpireRemoteReservations(ctx, tx, workspaceID, now); err != nil {
			return err
		}
		for _, metric := range []entitlements.LimitKey{entitlements.LimitMediaBytesStored, entitlements.LimitMediaBytesUploadedMonthly} {
			decision, err := entitlements.CheckWithDB(ctx, h.quota, tx, entitlements.Request{WorkspaceID: workspaceID, Limit: metric, Amount: 1})
			if err != nil {
				return err
			}
			if !decision.Allowed {
				return usage.ErrQuotaExceeded
			}
			if decision.Unlimited {
				continue
			}
			used, err := remoteQuotaUsed(ctx, tx, workspaceID, metric, now)
			if err != nil {
				return err
			}
			pending.Size = min(pending.Size, decision.Limit-used)
			if pending.Size <= 0 {
				return usage.ErrQuotaExceeded
			}
		}
		_, err := tx.NewInsert().Model(&pending).Exec(ctx)
		return err
	})
	if errors.Is(err, usage.ErrQuotaExceeded) {
		return pending, errors.New("media quota limit exceeded")
	}
	if err != nil {
		return pending, errors.New("failed to reserve media upload")
	}
	return pending, nil
}

func remoteQuotaUsed(ctx context.Context, db bun.IDB, workspaceID string, metric entitlements.LimitKey, now time.Time) (int64, error) {
	if metric == entitlements.LimitMediaBytesStored {
		return medialifecycle.StoredBytes(ctx, db, workspaceID, "")
	}
	var used int64
	err := db.NewSelect().Model((*models.UsageCounter)(nil)).ColumnExpr("COALESCE(SUM(value), 0)").Where("workspace_id = ? AND metric = ? AND period_start = ?", workspaceID, metric, usage.MonthStart(now)).Scan(ctx, &used)
	if err != nil {
		return 0, err
	}
	held, err := pendingRemoteBytes(ctx, db, workspaceID, "")
	return used + held, err
}

func pendingRemoteBytes(ctx context.Context, db bun.IDB, workspaceID, excludeID string) (int64, error) {
	var held int64
	err := db.NewSelect().Model((*models.MediaAttachment)(nil)).ColumnExpr("COALESCE(SUM(size), 0)").
		Where("workspace_id = ? AND file_hash LIKE ?", workspaceID, medialifecycle.RemoteReservationPrefix+"%").
		Where("id <> ? AND created_at > ?", excludeID, time.Now().UTC().Add(-medialifecycle.RemoteReservationAge)).Scan(ctx, &held)
	return held, err
}

func deleteRemoteReservation(ctx context.Context, db bun.IDB, workspaceID, id string, required bool) error {
	result, err := db.NewDelete().Model((*models.MediaAttachment)(nil)).Where("workspace_id = ? AND id = ? AND file_hash = ?", workspaceID, id, medialifecycle.RemoteReservationPrefix+id).Exec(ctx)
	if err == nil && required {
		if n, err := result.RowsAffected(); err != nil || n != 1 {
			return errors.New("media reservation expired")
		}
	}
	return err
}

func (h *MediaHandler) releaseRemote(ctx context.Context, pending models.MediaAttachment) {
	cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), mediaUploadCleanupTimeout)
	defer cancel()
	if err := deleteRemoteReservation(cleanup, h.db, pending.WorkspaceID, pending.ID, false); err != nil {
		log.Printf("failed to release media reservation %s: %v", pending.ID, err)
	}
}
