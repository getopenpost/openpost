package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/diagnostics"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/imagecaption"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

type captionerFunc func(context.Context, imagecaption.Input) (imagecaption.Result, error)

func (f captionerFunc) Caption(ctx context.Context, input imagecaption.Input) (imagecaption.Result, error) {
	return f(ctx, input)
}

type recordingCaptionStorage struct {
	mediaMemoryStorage
	opens []string
}

func (s *recordingCaptionStorage) Driver() string          { return "test" }
func (s *recordingCaptionStorage) GetURL(id string) string { return "/media/" + id }

func (s *recordingCaptionStorage) Open(ctx context.Context, id string) (io.ReadCloser, error) {
	s.mu.Lock()
	s.opens = append(s.opens, id)
	s.mu.Unlock()
	return s.mediaMemoryStorage.Open(ctx, id)
}

func (s *recordingCaptionStorage) openedKeys() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.opens...)
}

type mediaCaptionTestServer struct {
	echo    *echo.Echo
	db      *bun.DB
	storage *recordingCaptionStorage
}

func newMediaCaptionTestServer(t *testing.T, captioner imagecaption.Captioner) *mediaCaptionTestServer {
	t.Helper()

	db := newMediaTestDB(t, "ws-1", models.WorkspaceRoleAdmin)
	storage := &recordingCaptionStorage{}
	storage.objects = map[string][]byte{
		"md-image-1.jpg": []byte("bounded-medium-thumbnail"),
		"image-1.png":    []byte("original-image-must-not-be-opened"),
	}
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	handler := NewMediaHandler(db, storage, nil, testAuthenticator{}, nil)
	handler.RegisterImageCaptionRoutes(api, captioner)

	return &mediaCaptionTestServer{echo: e, db: db, storage: storage}
}

func (s *mediaCaptionTestServer) insertMedia(t *testing.T, media models.MediaAttachment) {
	t.Helper()
	if media.WorkspaceID == "" {
		media.WorkspaceID = "ws-1"
	}
	if media.FilePath == "" {
		media.FilePath = "image-1.png"
	}
	if media.MimeType == "" {
		media.MimeType = "image/png"
	}
	if media.ProcessingStatus == "" {
		media.ProcessingStatus = mediaReadyStatus
	}
	if media.ThumbnailsJSON == "" {
		media.ThumbnailsJSON = `{"md":"md-image-1.jpg"}`
	}
	_, err := s.db.NewInsert().Model(&media).Exec(t.Context())
	require.NoError(t, err)
}

func (s *mediaCaptionTestServer) generate(ctx context.Context, t *testing.T, mediaID, locale string, postContext ...string) *httptest.ResponseRecorder {
	t.Helper()

	body := bytes.NewBuffer(nil)
	payload := map[string]string{"locale": locale}
	if len(postContext) > 0 {
		payload["post_context"] = postContext[0]
	}
	require.NoError(t, json.NewEncoder(body).Encode(payload))
	req := httptest.NewRequestWithContext(ctx, http.MethodPost, "/api/v1/media/"+mediaID+"/alt-text/generate", body)
	req.Header.Set("Authorization", "Bearer web-token")
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	s.echo.ServeHTTP(rec, req)
	return rec
}

func TestGenerateMediaAltTextDisabledIsAnExpectedProbe(t *testing.T) {
	t.Parallel()
	srv := newMediaCaptionTestServer(t, nil)
	srv.insertMedia(t, models.MediaAttachment{ID: "image-1"})
	observed := diagnostics.WithResponseTracking(t.Context())
	response := srv.generate(observed, t, "image-1", "en")
	require.Equal(t, http.StatusServiceUnavailable, response.Code, response.Body.String())
	require.Contains(t, response.Body.String(), "automatic image captioning is not configured")
	require.True(t, diagnostics.IsExpectedStatus(observed, response.Code))
	require.Empty(t, srv.storage.openedKeys())
}

func TestGenerateMediaAltTextMapsProviderRateLimitWithoutExposingDetails(t *testing.T) {
	t.Parallel()

	srv := newMediaCaptionTestServer(t, captionerFunc(func(_ context.Context, _ imagecaption.Input) (imagecaption.Result, error) {
		return imagecaption.Result{}, &ai.ProviderError{Provider: "openrouter", StatusCode: http.StatusTooManyRequests}
	}))
	srv.insertMedia(t, models.MediaAttachment{ID: "image-1"})

	response := srv.generate(t.Context(), t, "image-1", "en")
	require.Equal(t, http.StatusTooManyRequests, response.Code, response.Body.String())
	require.Contains(t, response.Body.String(), "rate limited")
	require.NotContains(t, response.Body.String(), "openrouter")
}

func TestGenerateMediaAltTextFailsClosedWhenMediumThumbnailIsMissing(t *testing.T) {
	t.Parallel()

	providerCalls := 0
	srv := newMediaCaptionTestServer(t, captionerFunc(func(_ context.Context, _ imagecaption.Input) (imagecaption.Result, error) {
		providerCalls++
		return imagecaption.Result{AltText: "Generated"}, nil
	}))
	srv.insertMedia(t, models.MediaAttachment{ID: "image-1", ThumbnailsJSON: `{}`})

	observed := diagnostics.WithResponseTracking(t.Context())
	response := srv.generate(observed, t, "image-1", "en")
	require.False(t, diagnostics.IsExpectedStatus(observed, response.Code))
	require.Equal(t, http.StatusServiceUnavailable, response.Code, response.Body.String())
	require.Contains(t, response.Body.String(), "preview is unavailable")
	require.Zero(t, providerCalls)
	require.Empty(t, srv.storage.openedKeys())
}

var _ mediastore.BlobStorage = (*recordingCaptionStorage)(nil)
