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
	"github.com/openpost/backend/internal/services/aiusage"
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
	payload := map[string]any{"locale": locale}
	if len(postContext) > 0 {
		payload["post_context"] = postContext[0]
	}
	return s.send(ctx, t, mediaID, payload)
}

func (s *mediaCaptionTestServer) send(ctx context.Context, t *testing.T, mediaID string, payload map[string]any) *httptest.ResponseRecorder {
	t.Helper()

	body := bytes.NewBuffer(nil)
	require.NoError(t, json.NewEncoder(body).Encode(payload))
	req := httptest.NewRequestWithContext(ctx, http.MethodPost, "/api/v1/media/"+mediaID+"/alt-text/generate", body)
	req.Header.Set("Authorization", "Bearer web-token")
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	s.echo.ServeHTTP(rec, req)
	return rec
}

func TestGenerateMediaAltTextMapsProviderRateLimitWithoutExposingDetails(t *testing.T) {
	t.Parallel()

	srv := newMediaCaptionTestServer(t, captionerFunc(func(_ context.Context, _ imagecaption.Input) (imagecaption.Result, error) {
		return imagecaption.Result{}, &ai.ProviderError{Provider: "openrouter", StatusCode: http.StatusTooManyRequests}
	}))
	srv.insertMedia(t, models.MediaAttachment{ID: "image-1"})

	response := srv.generate(t.Context(), t, "image-1", "en")
	require.Equal(t, http.StatusTooManyRequests, response.Code, response.Body.String())
	require.Contains(t, response.Body.String(), "limiting requests")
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

type captionWriter struct{ ai.Client }

func (captionWriter) ProviderName() string { return "openrouter" }

func (captionWriter) Generate(context.Context, ai.GenerateRequest) (ai.GenerateResult, error) {
	usd := 0.00012
	return ai.GenerateResult{Text: "A boat in the harbour.", Usage: ai.Usage{CostUSD: &usd}}, nil
}

func TestAutomaticAltTextLeavesTheRestOfTheAllowanceToPeople(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	var captioner imagecaption.Captioner
	srv := newMediaCaptionTestServer(t, captionerFunc(func(ctx context.Context, in imagecaption.Input) (imagecaption.Result, error) {
		return captioner.Caption(ctx, in)
	}))
	_, err := srv.db.NewInsert().Model(&models.Organization{ID: "caption-org", Name: "Studio", CreatedByID: "user-1"}).Exec(ctx)
	require.NoError(t, err)
	_, err = srv.db.ExecContext(ctx, "UPDATE workspaces SET organization_id='caption-org' WHERE id='ws-1'")
	require.NoError(t, err)
	_, err = srv.db.NewInsert().Model(&models.BillingSubscription{OrganizationID: "caption-org", WorkspaceID: "ws-1", Provider: "paddle", ProviderCustomerID: "cus", ProviderSubscriptionID: "sub", PlanID: "founder", Status: "active"}).Exec(ctx)
	require.NoError(t, err)
	meter := aiusage.NewAllowance(srv.db, nil)
	settle, err := meter.Hold(aiusage.WorkflowContext(ctx, "ws-1", "earlier"), 8_000_000)
	require.NoError(t, err)
	settle(8_000_000)
	writer, err := ai.Account{Meter: meter}.Client(captionWriter{}, nil)
	require.NoError(t, err)
	captioner, err = imagecaption.New(aiusage.NewService(srv.db).Track(writer, "alt_text"), "openai/gpt-6-luna")
	require.NoError(t, err)
	srv.insertMedia(t, models.MediaAttachment{ID: "image-1"})

	pasted := srv.send(ctx, t, "image-1", map[string]any{"locale": "en", "automatic": true})
	require.Equal(t, http.StatusPaymentRequired, pasted.Code, pasted.Body.String())
	require.Contains(t, pasted.Body.String(), "reserved for work you start")
	asked := srv.send(ctx, t, "image-1", map[string]any{"locale": "en"})
	require.Equal(t, http.StatusOK, asked.Code, asked.Body.String())
}

var _ mediastore.BlobStorage = (*recordingCaptionStorage)(nil)
