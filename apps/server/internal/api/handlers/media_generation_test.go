package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/jpeg"
	"image/png"
	"io"
	"net/http"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/apitokens"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/imagegeneration"
	"github.com/openpost/backend/internal/services/mediageneration"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/stretchr/testify/require"
)

const generationKey = "generation-secret-for-redaction"

// generationProvider answers like the API, with made-up models and prices.
type generationProvider struct {
	job   ai.MediaJob
	files map[string][]byte
	sent  ai.MediaRequest
}

func (p *generationProvider) MediaModels(context.Context) ([]ai.GenerationModel, error) {
	return []ai.GenerationModel{
		{ID: "sample-video", Name: "Sample Video", Type: "video", Modes: []ai.GenerationMode{{ID: "write", Label: "From text", Options: []ai.GenerationOption{{Name: "length", Type: "integer"}}}}},
		{ID: "sample-image", Name: "Sample Image", Type: "image", Modes: []ai.GenerationMode{{ID: "draw", Label: "From text"}}},
	}, nil
}
func (p *generationProvider) CheckMediaKey(_ context.Context, key string) error {
	if key != generationKey {
		return ai.ErrMediaKey
	}
	return nil
}
func (p *generationProvider) EstimateMedia(_ context.Context, _ string, request ai.MediaRequest) (int64, error) {
	if request.Prompt == "" {
		return 0, &ai.MediaRefused{Message: "Write a prompt."}
	}
	return 250000, nil
}
func (p *generationProvider) UploadMedia(context.Context, string, string, int64, io.Reader) (string, error) {
	return "https://files.test/input", nil
}
func (p *generationProvider) SubmitMedia(_ context.Context, _, _ string, request ai.MediaRequest) (ai.MediaJob, error) {
	p.sent = request
	return p.job, nil
}
func (p *generationProvider) MediaJob(context.Context, string, string) (ai.MediaJob, error) {
	return p.job, nil
}
func (p *generationProvider) DownloadMedia(_ context.Context, output ai.MediaOutput, _ int64) (io.ReadCloser, error) {
	return io.NopCloser(bytes.NewReader(p.files[output.URL])), nil
}

type generationAuthenticator struct{}

func (generationAuthenticator) AuthenticateBearer(_ context.Context, token string) (*middleware.Principal, error) {
	if token != "web-token" {
		return nil, apitokens.ErrInvalidToken
	}
	return &middleware.Principal{UserID: "user-1", Email: "agent@example.com", SessionID: "session-1"}, nil
}

func newGenerationTestServer(t *testing.T) (*mcpTestServer, *generationProvider, *mediageneration.Service) {
	t.Helper()
	srv := newMCPTestServer(t)
	provider := &generationProvider{files: map[string][]byte{}}
	service := mediageneration.New(srv.db, []mediageneration.Provider{{MediaProvider: provider, ID: "sample", Name: "Sample", KeysURL: "https://sample.test/keys"}}, crypto.NewTokenEncryptor("test-encryption-key-of-32-bytes!!"), srv.handler.mediaStorage, srv.handler.mediaHandler)
	srv.handler.SetMediaGeneration(service)
	api := humaecho.NewV4WithGroup(srv.echo, srv.echo.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	NewMediaGenerationHandler(service, generationAuthenticator{}).RegisterRoutes(api)
	return srv, provider, service
}

func generationPayload(id string) string {
	encoded, _ := json.Marshal(map[string]string{"run_id": id})
	return string(encoded)
}

func TestMediaGenerationKeyNeverComesBack(t *testing.T) {
	t.Parallel()
	srv, _, _ := newGenerationTestServer(t)
	call := func(method, path string, body any) (int, string) {
		response := publicationApplicationRequest(t.Context(), t, srv.echo, method, "/api/v1/media-generation"+path, body)
		require.NotContains(t, response.Body.String(), generationKey)
		return response.Code, response.Body.String()
	}
	code, body := call(http.MethodGet, "/connection?workspace_id=ws-1", nil)
	require.Equal(t, http.StatusOK, code, body)
	require.Contains(t, body, `"configured":false`)
	code, body = call(http.MethodPost, "/estimate", map[string]any{"workspace_id": "ws-1", "model": "sample-video", "mode": "write", "prompt": "Rain"})
	require.Equal(t, http.StatusConflict, code)
	require.Contains(t, body, "workspace settings")

	code, body = call(http.MethodPut, "/connection", map[string]any{"workspace_id": "ws-1", "api_key": "wrong"})
	require.Equal(t, http.StatusConflict, code, body)
	code, _ = call(http.MethodPut, "/connection", map[string]any{"workspace_id": "ws-1", "api_key": []string{generationKey}})
	require.Equal(t, http.StatusUnprocessableEntity, code)
	code, _ = call(http.MethodPut, "/connection", map[string]any{"workspace_id": "ws-2", "api_key": generationKey})
	require.Equal(t, http.StatusForbidden, code, "an editor cannot set the key")
	code, body = call(http.MethodPut, "/connection", map[string]any{"workspace_id": "ws-1", "api_key": generationKey})
	require.Equal(t, http.StatusNoContent, code, body)
	code, body = call(http.MethodGet, "/connection?workspace_id=ws-1", nil)
	require.Equal(t, http.StatusOK, code)
	require.Contains(t, body, `"configured":true`)

	code, body = call(http.MethodPost, "/estimate", map[string]any{"workspace_id": "ws-1", "model": "sample-video", "mode": "write", "prompt": "Rain"})
	require.Equal(t, http.StatusOK, code, body)
	require.Contains(t, body, `"cost_microusd":250000`)
	code, body = call(http.MethodPost, "/estimate", map[string]any{"workspace_id": "ws-1", "model": "sample-video", "mode": "write"})
	require.Equal(t, http.StatusUnprocessableEntity, code)
	require.Contains(t, body, "Write a prompt.", "the provider's own words reach the person")

	code, _ = call(http.MethodDelete, "/connection?workspace_id=ws-1", nil)
	require.Equal(t, http.StatusNoContent, code)
}

func TestGeneratedFilesLandInMediaOnce(t *testing.T) {
	t.Parallel()
	srv, provider, service := newGenerationTestServer(t)
	actor := workspaceaccess.ActorFacts{UserID: "user-1", SessionID: "session-1"}
	require.NoError(t, service.Connect(t.Context(), actor, "ws-1", "", generationKey))
	var picture bytes.Buffer
	require.NoError(t, png.Encode(&picture, image.NewNRGBA(image.Rect(0, 0, 40, 20))))
	video := append([]byte("\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom"), bytes.Repeat([]byte{1}, 2048)...)
	provider.files = map[string][]byte{"video": video, "picture": picture.Bytes()}
	provider.job = ai.MediaJob{ID: "job-1", State: ai.MediaJobSucceeded, Outputs: []ai.MediaOutput{{URL: "video", ContentType: "video/mp4"}, {URL: "picture", ContentType: "image/png"}}}
	run, err := service.Create(t.Context(), actor, "submission-1", mediageneration.MediaGenerationRequest{WorkspaceID: "ws-1", Model: "sample-video", Mode: "write", Prompt: "Rain on a window"})
	require.NoError(t, err)
	require.NoError(t, service.HandleJob(t.Context(), generationPayload(run.ID)))
	run, err = service.Get(t.Context(), actor, run.ID)
	require.NoError(t, err)
	require.Equal(t, mediageneration.StateCompleted, run.State, run.ErrorMessage)
	require.Len(t, run.ResultMediaIDs, 2)

	var media []models.MediaAttachment
	require.NoError(t, srv.db.NewSelect().Model(&media).Where("source = ?", generatedMediaSource).Order("mime_type").Scan(t.Context()))
	require.Len(t, media, 2)
	require.Equal(t, "Rain on a window 2.png", media[0].OriginalFilename)
	require.Equal(t, 40, media[0].Width)
	require.Equal(t, "video/mp4", media[1].MimeType)
	require.EqualValues(t, len(video), media[1].Size)
	stored, err := srv.handler.mediaStorage.Open(t.Context(), media[1].ID+".mp4")
	require.NoError(t, err)
	defer stored.Close()
	content, err := io.ReadAll(stored)
	require.NoError(t, err)
	require.Equal(t, video, content)

	// A worker that stopped before storing the end imports the same files again.
	unopened := func(context.Context) (io.ReadCloser, int64, error) { return nil, 0, io.ErrUnexpectedEOF }
	again, err := srv.handler.mediaHandler.ImportGeneratedMedia(t.Context(), mediageneration.MediaImport{WorkspaceID: "ws-1", UserID: "user-1", RunID: run.ID, Position: 0, ContentType: "video/mp4", Filename: "x.mp4", Open: unopened, Recipe: "{}"})
	require.NoError(t, err)
	require.Equal(t, run.ResultMediaIDs[0], again)
	recipes, err := srv.db.NewSelect().Model((*models.MediaGenerationRecipe)(nil)).Where("kind = 'ai_media'").Count(t.Context())
	require.NoError(t, err)
	require.EqualValues(t, 2, recipes)
}

func TestGeneratedImagesKeepTheirFormat(t *testing.T) {
	t.Parallel()
	srv, _, _ := newGenerationTestServer(t)
	var photo bytes.Buffer
	require.NoError(t, jpeg.Encode(&photo, image.NewNRGBA(image.Rect(0, 0, 40, 30)), nil))
	media, err := srv.handler.mediaHandler.ImportGeneratedImage(t.Context(), imagegeneration.MediaImport{WorkspaceID: "ws-1", RunID: "photo", Content: photo.Bytes(), Recipe: "{}"})
	require.NoError(t, err)
	require.Equal(t, "image/jpeg", media.MimeType)
	require.Equal(t, "ai-image-photo.jpg", media.OriginalFilename)
}

func TestMCPGeneratesMedia(t *testing.T) {
	t.Parallel()
	srv, provider, service := newGenerationTestServer(t)
	call := func(name string, args map[string]any) (map[string]any, bool) {
		response := srv.request(t, "web-token", map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": map[string]any{"name": name, "arguments": args}})
		require.Equal(t, http.StatusOK, response.Code, response.Body.String())
		var body struct {
			Result struct {
				Content           []mcpContent   `json:"content"`
				StructuredContent map[string]any `json:"structuredContent"`
				IsError           bool           `json:"isError"`
			} `json:"result"`
			Error any `json:"error"`
		}
		require.NoError(t, json.Unmarshal(response.Body.Bytes(), &body))
		require.Nil(t, body.Error, response.Body.String())
		if body.Result.IsError {
			return map[string]any{"message": body.Result.Content[0].Text}, false
		}
		return body.Result.StructuredContent, true
	}
	failed, ok := call(mcpToolGenerationModels, map[string]any{"workspace_id": "ws-1"})
	require.False(t, ok)
	require.Contains(t, failed["message"], "workspace settings")
	require.NoError(t, service.Connect(t.Context(), workspaceaccess.ActorFacts{UserID: "user-1", SessionID: "session-1"}, "ws-1", "", generationKey))

	list, ok := call(mcpToolGenerationModels, map[string]any{"workspace_id": "ws-1"})
	require.True(t, ok)
	require.Len(t, list["models"], 2)
	require.NotContains(t, list["models"].([]any)[0].(map[string]any)["modes"].([]any)[0], "options", "the short list stays short")
	detail, ok := call(mcpToolGenerationModels, map[string]any{"workspace_id": "ws-1", "model": "sample-video"})
	require.True(t, ok)
	require.Contains(t, detail["models"].([]any)[0].(map[string]any)["modes"].([]any)[0], "options")
	_, ok = call(mcpToolGenerationModels, map[string]any{"workspace_id": "ws-1", "model": "gone"})
	require.False(t, ok)

	request := map[string]any{"workspace_id": "ws-1", "model": "sample-video", "mode": "write", "prompt": "Rain", "options": map[string]any{"length": 5}}
	price, ok := call(mcpToolGenerationEstimate, request)
	require.True(t, ok)
	require.InDelta(t, 0.25, price["cost_usd"], 0.0001)

	request["idempotency_key"] = "a"
	provider.job = ai.MediaJob{ID: "job-1", State: ai.MediaJobRunning}
	started, ok := call(mcpToolGenerationStart, request)
	require.True(t, ok)
	replayed, ok := call(mcpToolGenerationStart, request)
	require.True(t, ok)
	id := started["generation"].(map[string]any)["id"].(string)
	require.Equal(t, id, replayed["generation"].(map[string]any)["id"])
	require.Error(t, service.HandleJob(t.Context(), generationPayload(id)))
	require.Equal(t, map[string]any{"length": 5.0}, provider.sent.Options)

	status, ok := call(mcpToolGenerationStatus, map[string]any{"workspace_id": "ws-1", "generation_id": id})
	require.True(t, ok)
	require.Equal(t, "generating", status["generation"].(map[string]any)["state"])
	_, ok = call(mcpToolGenerationStatus, map[string]any{"workspace_id": "ws-2", "generation_id": id})
	require.False(t, ok)
}
