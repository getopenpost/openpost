package handlers

import (
	"bytes"
	"encoding/json"
	"image"
	"image/png"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/inflight"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/stretchr/testify/require"
)

func uploadSmallFile(t *testing.T, srv *mediaDirectUploadTestServer, name, kind string, data []byte) *httptest.ResponseRecorder {
	t.Helper()
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	require.NoError(t, writer.WriteField("workspace_id", "ws-1"))
	require.NoError(t, writer.WriteField("asset_kind", kind))
	part, err := writer.CreateFormFile("file", name)
	require.NoError(t, err)
	_, err = part.Write(data)
	require.NoError(t, err)
	require.NoError(t, writer.Close())
	req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/v1/media/upload", &body)
	req.Header.Set("Authorization", "Bearer web-token")
	req.Header.Set("Content-Type", writer.FormDataContentType())
	response := httptest.NewRecorder()
	srv.echo.ServeHTTP(response, req)
	return response
}

func TestSmallMultipartUploadAtQuota(t *testing.T) {
	var pngData bytes.Buffer
	require.NoError(t, png.Encode(&pngData, image.NewNRGBA(image.Rect(0, 0, 13, 7))))
	for _, test := range []struct {
		name string
		data []byte
	}{{"photo.png", pngData.Bytes()}, {"clip.mp4", deferredTestVideo(2048)}} {
		t.Run(test.name, func(t *testing.T) {
			srv := newMediaDirectUploadTestServer(t, newFakeDirectUploadStorage(), entitlements.NewStaticService(entitlements.PlanSnapshot{Limits: map[entitlements.LimitKey]int64{entitlements.LimitMediaBytesStored: int64(len(test.data))}}))
			upload := func() MediaUploadResult {
				response := uploadSmallFile(t, srv, test.name, "library", test.data)
				require.Equal(t, http.StatusOK, response.Code, response.Body.String())
				var out MediaUploadResult
				require.NoError(t, json.Unmarshal(response.Body.Bytes(), &out))
				return out
			}
			first := upload()
			require.NotEmpty(t, first.ID)
			var original models.MediaAttachment
			require.NoError(t, srv.db.NewSelect().Model(&original).Where("id = ?", first.ID).Scan(t.Context()))
			require.Equal(t, test.data, srv.storage.objects[filepath.Base(original.FilePath)])
			if test.name == "photo.png" {
				require.Equal(t, 13, original.Width)
				require.Equal(t, 7, original.Height)
				var thumbs Thumbnails
				require.NoError(t, json.Unmarshal([]byte(original.ThumbnailsJSON), &thumbs))
				for _, key := range []string{thumbs.SM, thumbs.MD} {
					_, _, err := image.DecodeConfig(bytes.NewReader(srv.storage.objects[key]))
					require.NoError(t, err)
				}
			}
			count := len(srv.storage.objects)
			duplicate := upload()
			require.Equal(t, first.ID, duplicate.ID)
			require.True(t, duplicate.Deduped)
			require.Len(t, srv.storage.objects, count)
			response := uploadSmallFile(t, srv, "other.png", "library", importPNG(t))
			require.Equal(t, http.StatusBadRequest, response.Code)
			require.Contains(t, response.Body.String(), "limit exceeded")
			require.Len(t, srv.storage.objects, count)
		})
	}
}

func TestSmallMultipartUploadRejectsEmptyFont(t *testing.T) {
	srv := newMediaDirectUploadTestServer(t, newFakeDirectUploadStorage(), entitlements.NewSelfHostedService())
	response := uploadSmallFile(t, srv, "brand.woff2", "brand_font", nil)
	require.Equal(t, http.StatusBadRequest, response.Code)
	require.Contains(t, response.Body.String(), "empty")
	require.NotContains(t, response.Body.String(), "inflight")
	require.Empty(t, srv.storage.objects)
}

func TestBrandingBusyIsRetryable(t *testing.T) {
	var status huma.StatusError
	require.ErrorAs(t, brandingError(inflight.ErrBusy), &status)
	require.Equal(t, http.StatusTooManyRequests, status.GetStatus())
}

func TestImagePreparationSharesCallerBudget(t *testing.T) {
	srv := newMediaDirectUploadTestServer(t, mediastore.NewLocalStorage(t.TempDir(), "/media"), entitlements.NewSelfHostedService())
	srv.handler.SetCapabilityResolver(NewCapabilityResolverHandler(srv.db, nil, platform.NewRegistry(map[string]platform.Adapter{"bluesky": xCapabilityResolverAdapter{result: platform.AccountCapabilityResult{Constraints: map[string]any{"allowed_mimes": []string{"image/jpeg"}}}}}, nil), capabilityResolverTokenSource{}))
	_, err := srv.db.NewInsert().Model(&models.SocialAccount{ID: "destination", WorkspaceID: "ws-1", Platform: "bluesky", AccountID: "remote", Slug: "destination", AccessTokenEnc: []byte("test"), IsActive: true}).Exec(t.Context())
	require.NoError(t, err)
	var data bytes.Buffer
	require.NoError(t, (&png.Encoder{CompressionLevel: png.NoCompression}).Encode(&data, image.NewNRGBA(image.Rect(0, 0, 128, 64))))
	response := uploadSmallFile(t, srv, "source.png", "library", data.Bytes())
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	var media MediaUploadResult
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &media))
	ctx := middleware.WithPrincipal(t.Context(), &middleware.Principal{UserID: "user-1"})
	mcp := &MCPHandler{db: srv.db, mediaHandler: srv.handler}
	fit := func() *mcpError {
		_, rpcErr := mcp.callMCPOperation(ctx, "user-1", mcpToolPrepareImage, map[string]any{"media_id": media.ID, "account_id": "destination", "output_profile": "bluesky.post"})
		return rpcErr
	}
	for _, tc := range []struct {
		name     string
		occupied int64
	}{{"optimize", 99 << 20}, {"fit", 90 << 20}, {"busy", 100 << 20}} {
		t.Run(tc.name, func(t *testing.T) {
			_, release, err := inflight.WithUploadBuffer(t.Context(), "user-1", tc.occupied)
			require.NoError(t, err)
			defer release()
			switch tc.name {
			case "optimize":
				r := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/v1/media/"+media.ID+"/optimize-image", nil)
				r.Header.Set("Authorization", "Bearer web-token")
				rec := httptest.NewRecorder()
				srv.echo.ServeHTTP(rec, r)
				require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			case "fit":
				require.Nil(t, fit())
			case "busy":
				rpcErr := fit()
				require.NotNil(t, rpcErr)
				require.Equal(t, -32000, rpcErr.Code)
				release()
				require.Nil(t, fit())
			}
		})
	}
}

func TestLocalUploadIgnoresExpiredRemoteReservation(t *testing.T) {
	data := importPNG(t)
	size := int64(len(data))
	srv := newMediaDirectUploadTestServer(t, newFakeDirectUploadStorage(), entitlements.NewStaticService(entitlements.PlanSnapshot{Limits: map[entitlements.LimitKey]int64{entitlements.LimitMediaBytesStored: size, entitlements.LimitMediaBytesUploadedMonthly: size}}))
	pending, err := srv.handler.reserveRemote(t.Context(), "ws-1", size)
	require.NoError(t, err)
	require.Equal(t, http.StatusBadRequest, uploadSmallFile(t, srv, "new.png", "library", data).Code)
	_, err = srv.db.NewUpdate().Model(&pending).Set("created_at = ?", time.Now().Add(-31*time.Minute)).WherePK().Exec(t.Context())
	require.NoError(t, err)
	response := uploadSmallFile(t, srv, "new.png", "library", data)
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
}
