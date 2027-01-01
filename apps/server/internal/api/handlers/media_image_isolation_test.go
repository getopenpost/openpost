package handlers

import (
	"bytes"
	"compress/zlib"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"hash/crc32"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"

	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/imageprepare"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/screenshottemplates"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

// makeCompressibleRGBAPNG builds a valid opaque RGBA PNG of width x height
// without allocating the decoded width*height*4 raster in the test process.
func makeCompressibleRGBAPNG(t *testing.T, width, height int) []byte {
	t.Helper()
	return makeSeededRGBAPNG(t, width, height, 40)
}

func makeSeededRGBAPNG(t *testing.T, width, height int, seed byte) []byte {
	t.Helper()
	var idat bytes.Buffer
	zw, err := zlib.NewWriterLevel(&idat, zlib.BestSpeed)
	require.NoError(t, err)
	row := make([]byte, 1+width*4)
	for x := range width {
		off := 1 + x*4
		row[off+0] = seed
		row[off+1] = 120
		row[off+2] = 200
		row[off+3] = 255
	}
	for range height {
		_, err := zw.Write(row)
		require.NoError(t, err)
	}
	require.NoError(t, zw.Close())

	var out bytes.Buffer
	out.WriteString("\x89PNG\r\n\x1a\n")
	writeChunk := func(kind string, payload []byte) {
		var length [4]byte
		binary.BigEndian.PutUint32(length[:], uint32(len(payload)))
		out.Write(length[:])
		out.WriteString(kind)
		out.Write(payload)
		crc := crc32.NewIEEE()
		_, _ = crc.Write([]byte(kind))
		_, _ = crc.Write(payload)
		var sum [4]byte
		binary.BigEndian.PutUint32(sum[:], crc.Sum32())
		out.Write(sum[:])
	}
	var ihdr [13]byte
	binary.BigEndian.PutUint32(ihdr[0:4], uint32(width))
	binary.BigEndian.PutUint32(ihdr[4:8], uint32(height))
	ihdr[8] = 8
	ihdr[9] = 6
	writeChunk("IHDR", ihdr[:])
	writeChunk("IDAT", idat.Bytes())
	writeChunk("IEND", nil)
	return out.Bytes()
}

func makeMultipartImageRequestWithToken(t *testing.T, token, filename, mimeType string, content []byte) *http.Request {
	t.Helper()
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	require.NoError(t, writer.WriteField("workspace_id", "ws-1"))
	part, err := writer.CreatePart(textproto.MIMEHeader{
		"Content-Disposition": {`form-data; name="file"; filename="` + filename + `"`},
		"Content-Type":        {mimeType},
	})
	require.NoError(t, err)
	_, err = part.Write(content)
	require.NoError(t, err)
	require.NoError(t, writer.Close())
	req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/v1/media/upload", &body)
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", writer.FormDataContentType())
	return req
}

func clearMediaFixture(t *testing.T, srv *mediaDirectUploadTestServer) {
	t.Helper()
	_, err := srv.db.NewDelete().Model((*models.MediaAttachment)(nil)).Where("workspace_id = ?", "ws-1").Exec(context.Background())
	require.NoError(t, err)
	clear(srv.storage.objects)
}

func TestMediaUploadDoesNotDecodeLargeImageInWebProcess(t *testing.T) {
	// Not parallel: reads process-wide runtime.MemStats and imageprepare.Stats.
	const (
		width  = 6000
		height = 6000
	)
	decodedRasterBytes := uint64(width * height * 4) // 144,000,000 bytes (~137 MiB)
	content := makeCompressibleRGBAPNG(t, width, height)
	require.Less(t, len(content), 1<<20, "test fixture should compress under 1 MiB")

	storage := newFakeDirectUploadStorage()
	srv := newMediaDirectUploadTestServer(t, storage, entitlements.NewSelfHostedService())

	// Warm up DB/HTTP path with a tiny upload so one-time allocations do not skew MemStats.
	var tiny bytes.Buffer
	require.NoError(t, png.Encode(&tiny, image.NewRGBA(image.Rect(0, 0, 4, 4))))
	warm := httptest.NewRecorder()
	srv.echo.ServeHTTP(warm, makeMultipartImageRequestWithToken(t, "web-token", "warm.png", "image/png", tiny.Bytes()))
	require.Equal(t, http.StatusOK, warm.Code, warm.Body.String())

	for _, transport := range []string{"multipart", "session"} {
		t.Run(transport, func(t *testing.T) {
			clearMediaFixture(t, srv)
			var req *http.Request
			var sessionID string
			if transport == "multipart" {
				req = makeMultipartImageRequestWithToken(t, "web-token", "large.png", "image/png", content)
			} else {
				sessionID = srv.createUploadSession(t, "large.png", "image/png", int64(len(content)))
				storage.objects[sessionID+".png"] = content
			}

			runtime.GC()
			var before, after runtime.MemStats
			beforeStats := imageprepare.Stats()
			runtime.ReadMemStats(&before)

			var response *httptest.ResponseRecorder
			if transport == "multipart" {
				response = httptest.NewRecorder()
				srv.echo.ServeHTTP(response, req)
			} else {
				response = srv.postJSON(t, "/api/v1/media/upload-session/"+sessionID+"/complete", map[string]any{"workspace_id": "ws-1"})
			}

			runtime.ReadMemStats(&after)
			afterStats := imageprepare.Stats()
			require.Equal(t, http.StatusOK, response.Code, response.Body.String())

			var media models.MediaAttachment
			require.NoError(t, srv.db.NewSelect().Model(&media).Where("workspace_id = ? AND processing_status = ?", "ws-1", "ready").Scan(t.Context()))
			require.Equal(t, width, media.Width)
			require.Equal(t, height, media.Height)
			var thumbs Thumbnails
			require.NoError(t, json.Unmarshal([]byte(media.ThumbnailsJSON), &thumbs))
			require.NotEmpty(t, thumbs.SM)
			require.NotEmpty(t, thumbs.MD)

			require.EqualValues(t, 1, afterStats.Requests-beforeStats.Requests,
				"upload must decode the picture exactly once in the worker")
			require.Zero(t, afterStats.ActiveChildren, "one-shot worker must exit immediately")
			allocated := after.TotalAlloc - before.TotalAlloc
			require.Less(t, allocated, decodedRasterBytes/4,
				"web process allocated %d bytes while uploading a %dx%d image (one decoded raster is %d bytes)",
				allocated, width, height, decodedRasterBytes)
		})
	}
}

func TestMediaUploadAcceptsAVIFWithWrongDeclaredMIME(t *testing.T) {
	avifData, err := os.ReadFile(filepath.Join("..", "..", "services", "themes", "testdata", "valid-rotated.avif"))
	require.NoError(t, err)
	storage := newFakeDirectUploadStorage()
	srv := newMediaDirectUploadTestServer(t, storage, entitlements.NewSelfHostedService())
	rec := httptest.NewRecorder()
	srv.echo.ServeHTTP(rec, makeMultipartImageRequestWithToken(t, "web-token", "photo.jpg", "image/jpeg", avifData))
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
}

type multiUserAuthenticator struct {
	principals map[string]*middleware.Principal
}

func (a multiUserAuthenticator) AuthenticateBearer(_ context.Context, token string) (*middleware.Principal, error) {
	if p, ok := a.principals[token]; ok {
		return p, nil
	}
	return nil, fmt.Errorf("unknown token")
}

func TestMediaUploadParallelUploadsBoundWorkersAcrossCallers(t *testing.T) {
	storage := mediastore.NewLocalStorage(t.TempDir(), "/media")
	srv := newMediaDirectUploadTestServer(t, storage, entitlements.NewSelfHostedService())
	for _, userID := range []string{"user-alice", "user-bob"} {
		_, err := srv.db.NewInsert().Model(&models.User{ID: userID, Email: userID + "@example.test"}).Exec(t.Context())
		require.NoError(t, err)
		_, err = srv.db.NewInsert().Model(&models.WorkspaceMember{
			WorkspaceID: "ws-1",
			UserID:      userID,
			Role:        models.WorkspaceRoleEditor,
			Status:      models.WorkspaceMemberStatusActive,
		}).Exec(t.Context())
		require.NoError(t, err)
	}
	// Alice has two distinct API tokens (tok-a1, tok-a2) that must share one
	// per-user caller quota; Bob must remain isolated from Alice's flood.
	srv.handler.authn = multiUserAuthenticator{principals: map[string]*middleware.Principal{
		"alice-token-1": {UserID: "user-alice", TokenID: "tok-a1", Email: "user-alice@example.test"},
		"alice-token-2": {UserID: "user-alice", TokenID: "tok-a2", Email: "user-alice@example.test"},
		"bob-token":     {UserID: "user-bob", TokenID: "tok-b1", Email: "user-bob@example.test"},
	}}
	srv.handler.RegisterLegacyRoutes(srv.echo)

	// Verify two tokens of the same user produce identical Caller identity.
	ctxA1 := context.WithValue(context.WithValue(t.Context(), middleware.UserIDKey, "user-alice"), middleware.TokenIDKey, "tok-a1")
	ctxA2 := context.WithValue(context.WithValue(t.Context(), middleware.UserIDKey, "user-alice"), middleware.TokenIDKey, "tok-a2")
	ctxBob := context.WithValue(context.WithValue(t.Context(), middleware.UserIDKey, "user-bob"), middleware.TokenIDKey, "tok-b1")
	require.Equal(t, imageCaller(ctxA1, "ws-1"), imageCaller(ctxA2, "ws-1"))
	require.NotEqual(t, imageCaller(ctxA1, "ws-1"), imageCaller(ctxBob, "ws-1"))

	// Flood 26 concurrent 600x600 uploads split across Alice's two tokens (13 each).
	// If each token got its own 18-slot budget (2 running + 16 waiting), none would
	// hit 429. Sharing one user quota (18 total) guarantees Alice sees 429, while
	// Bob's 4 concurrent uploads must all succeed 200 OK (which fails if Bob shared
	// Alice's caller identity).
	const aliceCount = 26
	const bobCount = 4
	aliceData := make([][]byte, aliceCount)
	for i := range aliceCount {
		aliceData[i] = makeSeededRGBAPNG(t, 600, 600, byte(i+1))
	}
	bobData := make([][]byte, bobCount)
	for i := range bobCount {
		bobData[i] = makeSeededRGBAPNG(t, 600, 600, byte(100+i))
	}

	aliceCodes := make([]int, aliceCount)
	bobCodes := make([]int, bobCount)
	bobBodies := make([]string, bobCount)
	var wg sync.WaitGroup
	for i := range aliceCount {
		token := "alice-token-1"
		if i%2 == 1 {
			token = "alice-token-2"
		}
		wg.Go(func() {
			rec := httptest.NewRecorder()
			srv.echo.ServeHTTP(rec, makeMultipartImageRequestWithToken(t, token, fmt.Sprintf("a-%d.png", i), "image/png", aliceData[i]))
			aliceCodes[i] = rec.Code
		})
	}
	for i := range bobCount {
		wg.Go(func() {
			rec := httptest.NewRecorder()
			srv.echo.ServeHTTP(rec, makeMultipartImageRequestWithToken(t, "bob-token", fmt.Sprintf("b-%d.png", i), "image/png", bobData[i]))
			bobCodes[i] = rec.Code
			bobBodies[i] = rec.Body.String()
		})
	}
	wg.Wait()

	aliceBusy := 0
	for i, code := range aliceCodes {
		require.True(t, code == http.StatusOK || code == http.StatusTooManyRequests, "alice upload %d got unexpected status %d", i, code)
		if code == http.StatusTooManyRequests {
			aliceBusy++
		}
	}
	require.Positive(t, aliceBusy, "two tokens of one user must share one per-caller quota and trigger 429 on a 26-upload burst")

	for i, code := range bobCodes {
		require.Equal(t, http.StatusOK, code, "caller Bob must not be blocked by Alice's burst (upload %d): %s", i, bobBodies[i])
	}

	stats := imageprepare.Stats()
	require.LessOrEqual(t, stats.PeakChildren, imageprepare.PoolTotalUnits, "concurrent image worker children must stay within the pool limit")
	require.Zero(t, stats.ActiveChildren)
}

type cancelAfterQueryHook struct {
	fragment string
	cancel   context.CancelFunc
	once     sync.Once
}

func (*cancelAfterQueryHook) BeforeQuery(ctx context.Context, _ *bun.QueryEvent) context.Context {
	return ctx
}

func (h *cancelAfterQueryHook) AfterQuery(_ context.Context, event *bun.QueryEvent) {
	if strings.Contains(event.Query, h.fragment) {
		h.once.Do(h.cancel)
	}
}

func TestDirectUploadTemporaryFailureKeepsSessionRetryable(t *testing.T) {
	t.Run("burst-busy-stays-retryable", func(t *testing.T) {
		storage := newFakeDirectUploadStorage()
		srv := newMediaDirectUploadTestServer(t, storage, entitlements.NewSelfHostedService())
		const count = 30
		sessions := make([]string, count)
		for i := range count {
			data := makeSeededRGBAPNG(t, 600, 600, byte(i+1))
			id := srv.createUploadSession(t, fmt.Sprintf("burst-%d.png", i), "image/png", int64(len(data)))
			storage.objects[id+".png"] = data
			sessions[i] = id
		}

		codes := make([]int, count)
		bodies := make([]string, count)
		var wg sync.WaitGroup
		for i := range count {
			wg.Go(func() {
				rec := srv.postJSON(t, "/api/v1/media/upload-session/"+sessions[i]+"/complete", map[string]any{"workspace_id": "ws-1"})
				codes[i] = rec.Code
				bodies[i] = rec.Body.String()
			})
		}
		wg.Wait()

		retried := 0
		for i, code := range codes {
			if code == http.StatusOK {
				continue
			}
			retried++
			require.True(t, code == http.StatusTooManyRequests || code == http.StatusServiceUnavailable,
				"session %d got status %d instead of 429/503: %s", i, code, bodies[i])
			require.Contains(t, storage.objects, sessions[i]+".png", "temporary failure must not delete uploaded object")
			retry := srv.postJSON(t, "/api/v1/media/upload-session/"+sessions[i]+"/complete", map[string]any{"workspace_id": "ws-1"})
			require.Equal(t, http.StatusOK, retry.Code, "retry of session %d failed: %s", i, retry.Body.String())
		}
		require.Positive(t, retried, "expected burst of 30 completions by one user to hit temporary busy rejections")
	})

	t.Run("canceled-during-inspect-keeps-session-retryable", func(t *testing.T) {
		storage := newFakeDirectUploadStorage()
		srv := newMediaDirectUploadTestServer(t, storage, entitlements.NewSelfHostedService())
		data := makeSeededRGBAPNG(t, 600, 600, 99)
		sessionID := srv.createUploadSession(t, "cancel.png", "image/png", int64(len(data)))
		storage.objects[sessionID+".png"] = data

		// Cancel deterministically right after the quota query completes and
		// immediately before inspectMediaImage runs.
		reqCtx, cancel := context.WithCancel(t.Context())
		defer cancel()
		//nolint:staticcheck // Test hook fires synchronously right before inspectMediaImage.
		srv.db.AddQueryHook(&cancelAfterQueryHook{fragment: "COALESCE(SUM(size), 0)", cancel: cancel})

		payload, err := json.Marshal(map[string]any{"workspace_id": "ws-1"})
		require.NoError(t, err)
		req := httptest.NewRequestWithContext(reqCtx, http.MethodPost, "/api/v1/media/upload-session/"+sessionID+"/complete", bytes.NewReader(payload))
		req.Header.Set("Authorization", "Bearer web-token")
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		srv.echo.ServeHTTP(rec, req)
		require.Equal(t, http.StatusServiceUnavailable, rec.Code, "canceled inspection must return 503, not 400: %s", rec.Body.String())

		// Stored object and uploading session must still be retryable.
		require.Contains(t, storage.objects, sessionID+".png")
		retry := srv.postJSON(t, "/api/v1/media/upload-session/"+sessionID+"/complete", map[string]any{"workspace_id": "ws-1"})
		require.Equal(t, http.StatusOK, retry.Code, retry.Body.String())
	})
}

func TestScreenshotTemplatePixelParity(t *testing.T) {
	db := newMediaTestDB(t, "workspace-1", models.WorkspaceRoleEditor)
	storage := &mediaMemoryStorage{objects: make(map[string][]byte)}
	renderer := NewScreenshotTemplateRenderer(db, storage, nil)

	// Create both a transparent PNG avatar and a JPEG message attachment.
	avatarSrc := image.NewNRGBA(image.Rect(0, 0, 128, 128))
	for y := range 128 {
		for x := range 128 {
			avatarSrc.SetNRGBA(x, y, color.NRGBA{R: uint8(x * 2), G: uint8(y * 2), B: 110, A: 210})
		}
	}
	var avatarPNG bytes.Buffer
	require.NoError(t, png.Encode(&avatarPNG, avatarSrc))

	photoSrc := image.NewRGBA(image.Rect(0, 0, 640, 400))
	for y := range 400 {
		for x := range 640 {
			photoSrc.SetRGBA(x, y, color.RGBA{R: uint8(x), G: uint8(y), B: 180, A: 255})
		}
	}
	var photoJPEG bytes.Buffer
	require.NoError(t, jpeg.Encode(&photoJPEG, photoSrc, &jpeg.Options{Quality: 90}))

	seedMedia := func(id, filename, mime string, data []byte, w, h int) {
		saved, err := mediastore.SaveWithContentType(t.Context(), storage, filename, bytes.NewReader(data), mime)
		require.NoError(t, err)
		_, err = db.NewInsert().Model(&models.MediaAttachment{
			ID:               id,
			WorkspaceID:      "workspace-1",
			FilePath:         saved,
			FileHash:         id,
			MimeType:         mime,
			Size:             int64(len(data)),
			Width:            w,
			Height:           h,
			ProcessingStatus: mediaReadyStatus,
		}).Exec(t.Context())
		require.NoError(t, err)
	}
	seedMedia("tpl-avatar", "tpl-avatar.png", "image/png", avatarPNG.Bytes(), 128, 128)
	seedMedia("tpl-photo", "tpl-photo.jpg", "image/jpeg", photoJPEG.Bytes(), 640, 400)

	doc := screenshotDocumentFixture()
	doc.Conversation.People[1].AvatarMediaID = "tpl-avatar"
	doc.Conversation.Messages[0].ImageMediaID = "tpl-photo"

	got, err := renderer.Render(t.Context(), "workspace-1", doc, 1)
	require.NoError(t, err)

	directAvatar, _, err := image.Decode(bytes.NewReader(avatarPNG.Bytes()))
	require.NoError(t, err)
	directPhoto, _, err := image.Decode(bytes.NewReader(photoJPEG.Bytes()))
	require.NoError(t, err)
	want, err := screenshottemplates.Render(t.Context(), doc, func(_ context.Context, id string) (image.Image, error) {
		if id == "tpl-avatar" {
			return directAvatar, nil
		}
		return directPhoto, nil
	}, 1)
	require.NoError(t, err)

	require.Equal(t, want.Image.Bounds(), got.Image.Bounds())
	require.Equal(t, want.Image.Pix, got.Image.Pix, "screenshot template rendered via DecodeBounded must match direct decoding pixel-for-pixel")
}
