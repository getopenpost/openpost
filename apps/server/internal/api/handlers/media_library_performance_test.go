package handlers

import (
	"bytes"
	"context"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/services/medialifecycle"
	"github.com/openpost/backend/internal/services/usage"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

type queryCounterHook struct {
	count atomic.Int64
}

func (h *queryCounterHook) BeforeQuery(ctx context.Context, _ *bun.QueryEvent) context.Context {
	return ctx
}

func (h *queryCounterHook) AfterQuery(_ context.Context, _ *bun.QueryEvent) {
	h.count.Add(1)
}

func TestListMediaFilterUsedUnusedUntaggedAndRecentlyUsedSort(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	ctx := context.WithValue(t.Context(), middleware.UserIDKey, "user-1")
	now := time.Date(2026, time.October, 1, 12, 0, 0, 0, time.UTC)

	_, err := db.ExecContext(ctx, `INSERT INTO users (id, email, created_at) VALUES ('user-1', 'u@example.test', now())`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `INSERT INTO workspaces (id, name, created_at) VALUES ('ws-1', 'WS 1', now()), ('ws-2', 'WS 2', now())`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at) VALUES ('ws-1', 'user-1', 'admin', 'active', now()), ('ws-2', 'user-1', 'admin', 'active', now())`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `INSERT INTO social_accounts (id, workspace_id, slug, platform, account_id, access_token_encrypted, created_at) VALUES ('acc-1', 'ws-1', 'acc-1', 'x', 'ext-1', ''::bytea, now())`)
	require.NoError(t, err)

	usedIDs := []string{
		"u-pub-asset",
		"u-pub-seg-media",
		"u-rend-media",
		"u-rend-seg-media",
		"u-design-ref",
		"u-design-rev-ref",
		"u-design-tmpl-ref",
		"u-ss-tmpl-ref",
		"u-ss-recipe-ref",
		"u-brand-font",
		"u-design-cover",
		"u-page-preview",
		"u-page-export",
		"u-tmpl-preview",
	}
	unusedIDs := []string{
		"free-plain",
		"free-deleted-design",
	}
	allIDs := append(append([]string{}, usedIDs...), unusedIDs...)
	for i, id := range allIDs {
		createdAt := now.Add(time.Duration(i) * time.Minute)
		lastUsedAt := createdAt
		if id == "free-plain" {
			// Explicitly newer last_used_at than everything else to verify sort=recently_used
			// reads the stored column instead of recomputing from 6 correlated subqueries.
			lastUsedAt = now.Add(48 * time.Hour)
		}
		var m models.MediaAttachment
		m = models.MediaAttachment{
			ID: id, WorkspaceID: "ws-1", FilePath: id + ".png", FileHash: "hash-" + id,
			MimeType: "image/png", ProcessingStatus: "ready", Size: 100,
			OriginalFilename: id + ".png", Source: "upload", AssetKind: "library",
			RetentionClass: medialifecycle.RetentionLibrary, CreatedAt: createdAt,
		}
		if id != "free-deleted-design" {
			m.LastUsedAt = lastUsedAt
		}
		_, err := db.NewInsert().Model(&m).Exec(ctx)
		require.NoError(t, err)
	}
	// Another workspace's media should never appear in ws-1 results.
	_, err = db.NewInsert().Model(&models.MediaAttachment{
		ID: "other-ws-media", WorkspaceID: "ws-2", FilePath: "o.png", FileHash: "h-other",
		MimeType: "image/png", ProcessingStatus: "ready", AssetKind: "library",
		RetentionClass: medialifecycle.RetentionLibrary, CreatedAt: now,
	}).Exec(ctx)
	require.NoError(t, err)

	// Wire up all 14 active reference tables plus one deleted design document.
	_, err = db.ExecContext(ctx, `INSERT INTO publications (id, workspace_id, created_by, title, source_text, source_content, status) VALUES ('pub-1', 'ws-1', 'user-1', 'P', 'B', 'B', 'draft')`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `INSERT INTO publication_assets (publication_id, media_id, display_order) VALUES ('pub-1', 'u-pub-asset', 0)`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `INSERT INTO publication_segments (id, publication_id, position, body) VALUES ('pseg-1', 'pub-1', 0, 'B')`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `INSERT INTO publication_segment_media (segment_id, media_id, role, display_order) VALUES ('pseg-1', 'u-pub-seg-media', 'attachment', 0)`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `INSERT INTO renditions (id, publication_id, social_account_id, target_key, platform, profile, status) VALUES ('rend-1', 'pub-1', 'acc-1', 'x:1', 'x', 'short_text', 'draft')`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `INSERT INTO rendition_media (rendition_id, media_id, display_order) VALUES ('rend-1', 'u-rend-media', 0)`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `INSERT INTO rendition_segments (id, rendition_id, publication_segment_id, position, body, status) VALUES ('rseg-1', 'rend-1', 'pseg-1', 0, 'B', 'draft')`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `INSERT INTO rendition_segment_media (rendition_segment_id, media_id, role, display_order) VALUES ('rseg-1', 'u-rend-seg-media', 'attachment', 0)`)
	require.NoError(t, err)

	_, err = db.NewInsert().Model(&[]models.DesignDocument{
		{ID: "doc-live", WorkspaceID: "ws-1", CreatedByID: "user-1", Title: "Live", WidthPX: 100, HeightPX: 100, CoverPreviewMediaID: "u-design-cover"},
		{ID: "doc-del", WorkspaceID: "ws-1", CreatedByID: "user-1", Title: "Del", WidthPX: 100, HeightPX: 100, CoverPreviewMediaID: "free-deleted-design", DeletedAt: now},
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&[]models.DesignPage{
		{ID: "page-live", DesignDocumentID: "doc-live", Name: "P1", DisplayOrder: 0, PreviewMediaID: "u-page-preview", LatestExportMediaID: "u-page-export"},
		{ID: "page-del", DesignDocumentID: "doc-del", Name: "P1", DisplayOrder: 0, PreviewMediaID: "free-deleted-design"},
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&[]models.DesignMediaReference{
		{DesignDocumentID: "doc-live", DesignPageID: "page-live", MediaID: "u-design-ref", Usage: "layer", CreatedAt: now},
		{DesignDocumentID: "doc-del", DesignPageID: "page-del", MediaID: "free-deleted-design", Usage: "layer", CreatedAt: now},
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.DesignRevision{
		ID: "rev-live", DesignDocumentID: "doc-live", Revision: 1, Kind: "checkpoint", Snapshot: []byte{}, CreatedAt: now,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.DesignRevisionMediaReference{
		RevisionID: "rev-live", MediaID: "u-design-rev-ref", Usage: "snapshot", CreatedAt: now,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.DesignTemplate{
		ID: "tmpl-1", WorkspaceID: "ws-1", CreatedByID: "user-1", Name: "T1", PreviewMediaID: "u-tmpl-preview",
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.DesignTemplateMediaReference{
		DesignTemplateID: "tmpl-1", MediaID: "u-design-tmpl-ref", CreatedAt: now,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `
		INSERT INTO screenshot_template_designs (id, workspace_id, template_id, title, document_json, created_at, updated_at)
		VALUES ('ss-1', 'ws-1', 'tweet', 'SS', '{}', now(), now())
	`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `
		INSERT INTO screenshot_template_media_references (design_id, media_id)
		VALUES ('ss-1', 'u-ss-tmpl-ref')
	`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `
		INSERT INTO media_generation_recipes (media_id, workspace_id, kind, renderer_key, template_id, recipe_json, created_at)
		VALUES ('u-pub-asset', 'ws-1', 'screenshot_template', 'browser', 'tweet', '{}', now())
	`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `
		INSERT INTO screenshot_template_recipe_media_references (export_media_id, media_id)
		VALUES ('u-pub-asset', 'u-ss-recipe-ref')
	`)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.BrandKit{
		ID: "bk-1", WorkspaceID: "ws-1", Name: "BK",
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.BrandFont{
		ID: "bf-1", BrandKitID: "bk-1", MediaID: "u-brand-font", Family: "Inter", Weight: 400, Style: "normal",
		LicenseAcknowledgedBy: "user-1", LicenseAcknowledgedAt: now,
	}).Exec(ctx)
	require.NoError(t, err)

	// Tag only free-plain.
	_, err = db.ExecContext(ctx, `INSERT INTO media_tags (id, workspace_id, name, normalized_name, created_at) VALUES ('tag-1', 'ws-1', 'Keep', 'keep', now())`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `INSERT INTO media_tag_assignments (tag_id, media_id, created_at) VALUES ('tag-1', 'free-plain', now())`)
	require.NoError(t, err)

	h := &MediaHandler{db: db, storage: newFakeDirectUploadStorage(), quota: entitlements.NewSelfHostedService(), usage: usage.NewService(db)}

	usedOut, err := h.listMedia(ctx, &ListMediaInput{WorkspaceID: "ws-1", Filter: "used", Limit: 50})
	require.NoError(t, err)
	require.Equal(t, len(usedIDs), usedOut.Body.Total)
	gotUsed := make([]string, len(usedOut.Body.Media))
	for i, item := range usedOut.Body.Media {
		gotUsed[i] = item.ID
	}
	require.ElementsMatch(t, usedIDs, gotUsed)

	unusedOut, err := h.listMedia(ctx, &ListMediaInput{WorkspaceID: "ws-1", Filter: "unused", Limit: 50})
	require.NoError(t, err)
	require.Equal(t, len(unusedIDs), unusedOut.Body.Total)
	gotUnused := make([]string, len(unusedOut.Body.Media))
	for i, item := range unusedOut.Body.Media {
		gotUnused[i] = item.ID
	}
	require.ElementsMatch(t, unusedIDs, gotUnused)

	untaggedOut, err := h.listMedia(ctx, &ListMediaInput{WorkspaceID: "ws-1", Untagged: true, Limit: 50})
	require.NoError(t, err)
	require.Equal(t, len(allIDs)-1, untaggedOut.Body.Total)
	for _, item := range untaggedOut.Body.Media {
		require.NotEqual(t, "free-plain", item.ID)
	}

	taggedOut, err := h.listMedia(ctx, &ListMediaInput{WorkspaceID: "ws-1", TagID: "tag-1", Limit: 50})
	require.NoError(t, err)
	require.Equal(t, 1, taggedOut.Body.Total)
	require.Equal(t, "free-plain", taggedOut.Body.Media[0].ID)

	// sort=recently_used must order by COALESCE(last_used_at, created_at) DESC.
	recentOut, err := h.listMedia(ctx, &ListMediaInput{WorkspaceID: "ws-1", Sort: "recently_used", Limit: 50})
	require.NoError(t, err)
	require.Equal(t, len(allIDs), recentOut.Body.Total)
	require.Equal(t, "free-plain", recentOut.Body.Media[0].ID)
	require.Equal(t, "free-deleted-design", recentOut.Body.Media[1].ID)
}

func TestBatchDeleteMediaRunsInOneTransactionPerWorkspace(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	ctx := context.WithValue(t.Context(), middleware.UserIDKey, "user-1")
	now := time.Now().UTC()

	_, err := db.ExecContext(ctx, `INSERT INTO users (id, email, created_at) VALUES ('user-1', 'u@example.test', now())`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `INSERT INTO workspaces (id, name, created_at) VALUES ('ws-1', 'WS 1', now()), ('ws-2', 'WS 2', now())`)
	require.NoError(t, err)
	// Active admin in ws-1, viewer (cannot edit) in ws-2.
	_, err = db.ExecContext(ctx, `INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at) VALUES ('ws-1', 'user-1', 'admin', 'active', now()), ('ws-2', 'user-1', 'viewer', 'active', now())`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `INSERT INTO social_accounts (id, workspace_id, slug, platform, account_id, access_token_encrypted, created_at) VALUES ('acc-1', 'ws-1', 'acc-1', 'x', 'ext-1', ''::bytea, now())`)
	require.NoError(t, err)

	mediaRows := []models.MediaAttachment{
		{ID: "already-trashed", WorkspaceID: "ws-1", FilePath: "t.png", FileHash: "ht", AssetKind: "library", TrashedAt: now.Add(-time.Hour), PurgeAfter: now.Add(time.Hour), TrashReason: medialifecycle.TrashReasonManual},
		{ID: "blocked-draft", WorkspaceID: "ws-1", FilePath: "d.png", FileHash: "hd", AssetKind: "library"},
		{ID: "blocked-cover", WorkspaceID: "ws-1", FilePath: "c.png", FileHash: "hc", AssetKind: "library"},
		{ID: "blocked-project", WorkspaceID: "ws-1", FilePath: "p.mp4", FileHash: "hp", AssetKind: "library"},
		{ID: "unauthorized-ws2", WorkspaceID: "ws-2", FilePath: "u.png", FileHash: "hu", AssetKind: "library"},
	}
	freeIDs := make([]string, 15)
	for i := range freeIDs {
		id := fmt.Sprintf("free-%02d", i)
		freeIDs[i] = id
		mediaRows = append(mediaRows, models.MediaAttachment{
			ID: id, WorkspaceID: "ws-1", FilePath: id + ".png", FileHash: "h-" + id, AssetKind: "library",
		})
	}
	_, err = db.NewInsert().Model(&mediaRows).Exec(ctx)
	require.NoError(t, err)

	_, err = db.ExecContext(ctx, `INSERT INTO publications (id, workspace_id, created_by, title, source_text, source_content, status) VALUES ('pub-draft', 'ws-1', 'user-1', 'D', 'B', 'B', 'draft')`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `INSERT INTO publication_segments (id, publication_id, position, body) VALUES ('pseg-draft', 'pub-draft', 0, 'B')`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `INSERT INTO publication_segment_media (segment_id, media_id, role, display_order) VALUES ('pseg-draft', 'blocked-draft', 'attachment', 0)`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `INSERT INTO renditions (id, publication_id, social_account_id, target_key, platform, profile, settings_json, status) VALUES ('rend-draft', 'pub-draft', 'acc-1', 'x:1', 'x', 'short_text', '{"cover_media_id":"blocked-cover"}', 'draft')`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `INSERT INTO video_projects (id, workspace_id, name, head_revision, document_json, sync_status, created_by_user_id, updated_by_user_id) VALUES ('vp-1', 'ws-1', 'VP', 1, '{}', 'synced', 'user-1', 'user-1')`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `INSERT INTO project_assets (id, project_id, workspace_id, media_id, stable_media_id, original_filename, mime_type, size, status, uploaded_by_user_id) VALUES ('pa-1', 'vp-1', 'ws-1', 'blocked-project', 'sm-1', 'p.mp4', 'video/mp4', 10, 'ready', 'user-1')`)
	require.NoError(t, err)

	reqIDs := append([]string{}, freeIDs...)
	reqIDs = append(reqIDs,
		"already-trashed",
		"blocked-draft",
		"blocked-cover",
		"blocked-project",
		"unauthorized-ws2",
		"missing-id",
		freeIDs[0], // duplicate replay
	)
	input := &BatchDeleteMediaInput{}
	input.Body.MediaIDs = reqIDs

	hook := &queryCounterHook{}
	db.AddQueryHook(hook)
	h := &MediaHandler{db: db, storage: newFakeDirectUploadStorage(), quota: entitlements.NewSelfHostedService(), usage: usage.NewService(db)}

	out, err := h.batchDeleteMedia(ctx, input)
	require.NoError(t, err)
	// 15 free + 1 already-trashed + 1 duplicate of free-00 = 17 deleted; 5 failed in input order.
	require.Equal(t, 17, out.Body.Deleted)
	require.Equal(t, []string{"blocked-draft", "blocked-cover", "blocked-project", "unauthorized-ws2", "missing-id"}, out.Body.FailedIDs)
	// Batched execution runs O(1) statements per workspace (~12 total), whereas per-item ran >100.
	require.LessOrEqual(t, hook.count.Load(), int64(25), "batchDeleteMedia must not execute per-item queries/transactions")

	var trashedCount int
	require.NoError(t, db.NewRaw(`SELECT COUNT(*) FROM media_attachments WHERE id IN (?) AND trashed_at IS NOT NULL`, bun.List(freeIDs)).Scan(ctx, &trashedCount))
	require.Equal(t, len(freeIDs), trashedCount)

	var stillUntrashed int
	require.NoError(t, db.NewRaw(`SELECT COUNT(*) FROM media_attachments WHERE id IN ('blocked-draft', 'blocked-cover', 'blocked-project', 'unauthorized-ws2') AND trashed_at IS NULL`).Scan(ctx, &stillUntrashed))
	require.Equal(t, 4, stillUntrashed)
}

type countingQuotaService struct {
	entitlements.Service
	checks atomic.Int64
}

func (c *countingQuotaService) Check(ctx context.Context, req entitlements.Request) (entitlements.Decision, error) {
	c.checks.Add(1)
	return c.Service.Check(ctx, req)
}

func TestBoundLegacyUploadBodyAvoidsUnnecessaryQuotaChecks(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	ctx := t.Context()

	_, err := db.ExecContext(ctx, `INSERT INTO users (id, email, created_at) VALUES ('user-1', 'u@example.test', now()), ('viewer-only', 'v@example.test', now())`)
	require.NoError(t, err)
	for i := 1; i <= 10; i++ {
		wsID := fmt.Sprintf("ws-%02d", i)
		_, err = db.ExecContext(ctx, `INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, now())`, wsID, wsID)
		require.NoError(t, err)
		_, err = db.ExecContext(ctx, `INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at) VALUES (?, 'user-1', 'admin', 'active', now())`, wsID)
		require.NoError(t, err)
	}
	_, err = db.ExecContext(ctx, `INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at) VALUES ('ws-01', 'viewer-only', 'viewer', 'active', now())`)
	require.NoError(t, err)

	e := echo.New()

	t.Run("small upload skips quota checks across workspaces", func(t *testing.T) {
		quota := &countingQuotaService{Service: entitlements.NewSelfHostedService()}
		h := &MediaHandler{db: db, storage: newFakeDirectUploadStorage(), quota: quota, usage: usage.NewService(db)}
		var body bytes.Buffer
		w := multipart.NewWriter(&body)
		require.NoError(t, w.WriteField("workspace_id", "ws-01"))
		part, err := w.CreateFormFile("file", "a.png")
		require.NoError(t, err)
		_, err = part.Write([]byte("hello"))
		require.NoError(t, err)
		require.NoError(t, w.Close())

		req := httptest.NewRequestWithContext(ctx, http.MethodPost, "/api/v1/media/upload", bytes.NewReader(body.Bytes()))
		req.Header.Set("Content-Type", w.FormDataContentType())
		ec := e.NewContext(req, httptest.NewRecorder())
		require.NoError(t, h.boundLegacyUploadBody(ec, "user-1", false))
		require.Zero(t, quota.checks.Load(), "uploads within the buffered floor should not check quota on every workspace")
	})

	t.Run("viewer-only user is rejected with 403", func(t *testing.T) {
		quota := &countingQuotaService{Service: entitlements.NewSelfHostedService()}
		h := &MediaHandler{db: db, storage: newFakeDirectUploadStorage(), quota: quota, usage: usage.NewService(db)}
		req := httptest.NewRequestWithContext(ctx, http.MethodPost, "/api/v1/media/upload", bytes.NewReader([]byte("x")))
		ec := e.NewContext(req, httptest.NewRecorder())
		err := h.boundLegacyUploadBody(ec, "viewer-only", false)
		require.Error(t, err)
		require.Equal(t, http.StatusForbidden, err.(interface{ GetStatus() int }).GetStatus())
	})

	t.Run("large upload above quota is rejected with 413 without reading body", func(t *testing.T) {
		limited := entitlements.NewStaticService(entitlements.PlanSnapshot{
			PlanID: "starter",
			Limits: map[entitlements.LimitKey]int64{
				entitlements.LimitMediaBytesStored:          10 * 1024 * 1024,
				entitlements.LimitMediaBytesUploadedMonthly: 10 * 1024 * 1024,
			},
		})
		quota := &countingQuotaService{Service: limited}
		h := &MediaHandler{db: db, storage: newFakeDirectUploadStorage(), quota: quota, usage: usage.NewService(db)}
		req := httptest.NewRequestWithContext(ctx, http.MethodPost, "/api/v1/media/upload", http.NoBody)
		req.ContentLength = MaxBufferedMediaUploadBytes + 10*1024*1024
		ec := e.NewContext(req, httptest.NewRecorder())
		err := h.boundLegacyUploadBody(ec, "user-1", false)
		require.Error(t, err)
		require.Equal(t, http.StatusRequestEntityTooLarge, err.(interface{ GetStatus() int }).GetStatus())
	})

	t.Run("large upload stops as soon as one workspace covers content length", func(t *testing.T) {
		quota := &countingQuotaService{Service: entitlements.NewSelfHostedService()}
		h := &MediaHandler{db: db, storage: newFakeDirectUploadStorage(), quota: quota, usage: usage.NewService(db)}
		req := httptest.NewRequestWithContext(ctx, http.MethodPost, "/api/v1/media/upload", bytes.NewReader([]byte("invalid-mp")))
		req.ContentLength = MaxBufferedMediaUploadBytes + 10*1024*1024
		ec := e.NewContext(req, httptest.NewRecorder())
		// ParseMultipartForm fails on invalid multipart, which proves it passed the quota bound.
		_ = h.boundLegacyUploadBody(ec, "user-1", false)
		require.Equal(t, int64(2), quota.checks.Load(), "should stop after first unlimited workspace (2 metric checks), not all 10 workspaces")
	})
}
