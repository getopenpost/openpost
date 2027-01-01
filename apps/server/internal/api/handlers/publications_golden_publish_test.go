package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image/jpeg"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/platformtest"
	"github.com/openpost/backend/internal/queue"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/services/publisher"
	"github.com/openpost/backend/internal/services/tokenmanager"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

// This fixture owns the provider boundary. HTTP protocol behavior is covered
// by platform tests; this suite exercises API, durable worker and stored media.
type goldenWorkerProvider struct {
	platform.Adapter
	network string
	calls   atomic.Int32
	uploads atomic.Int32
}

func (p *goldenWorkerProvider) UploadMediaWithMetadata(_ context.Context, token, accountID string, req platform.UploadMediaRequest) (string, error) {
	if token != "provider-token" || accountID != "founder" || req.MimeType != "image/jpeg" {
		return "", fmt.Errorf("incorrect media upload credentials or MIME")
	}
	photo, err := jpeg.Decode(req.Reader)
	if err != nil {
		return "", err
	}
	if photo.Bounds().Dx() != 1080 || photo.Bounds().Dy() != 1350 {
		return "", fmt.Errorf("missing text card JPEG")
	}
	p.uploads.Add(1)
	return "card-upload", nil
}
func (p *goldenWorkerProvider) Publish(_ context.Context, token, accountID string, req *platform.PublishRequest) (platform.PublishResult, error) {
	if token != "provider-token" || accountID != "founder" || req.Content != "Shipping from the API" || req.IdempotencyKey == "" || req.OperationID == "" {
		return platform.PublishResult{}, fmt.Errorf("incorrect publishing content, credential or fence identity")
	}
	if p.network == "pixelfed" && (len(req.PlatformMediaIDs) != 1 || req.PlatformMediaIDs[0] != "card-upload" || len(req.MediaAltTexts) != 1 || req.MediaAltTexts[0] != "Shipping from the API") {
		return platform.PublishResult{}, fmt.Errorf("missing generated card or authored alt text")
	}
	if err := req.BeginWrite(platform.PublishResult{RetrySafety: platform.PublishRetryIdempotent}); err != nil {
		return platform.PublishResult{}, err
	}
	p.calls.Add(1)
	result := platform.AcceptedPublishResult("remote-42")
	result.ExternalURL = "https://social.example/@founder/remote-42"
	return result, req.Checkpoint(result)
}

func TestTextCardAPIThroughWorkerUploadsGeneratedImage(t *testing.T) {
	t.Parallel()
	testPublicationAPIThroughWorker(t, "pixelfed")
}

// goldenServer is the API, the durable queue and the publishing worker over one
// database. Only the network behind the accounts is a test double.
type goldenServer struct {
	db      *bun.DB
	network string
	account models.SocialAccount
	service *publisher.Service
	tokens  *tokenmanager.TokenManager
	request func(method, path, body string) *httptest.ResponseRecorder
}

func newGoldenServer(t *testing.T, network string, accountIDs ...string) goldenServer {
	t.Helper()
	db := testdb.New(t)
	db.SetMaxOpenConns(1)
	_, err := db.ExecContext(t.Context(), "CREATE UNIQUE INDEX provider_deliveries_target ON provider_deliveries (rendition_id, target_key)")
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, db.Close()) })
	const providerURL = "https://social.example"

	encryptor := crypto.NewTokenEncryptor("golden-test-key")
	token, err := encryptor.Encrypt("provider-token")
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Organization{ID: "organization-1", Name: "Golden"}).Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Workspace{ID: "workspace-1", OrganizationID: "organization-1", Name: "Golden"}).Exec(t.Context())
	require.NoError(t, err)
	seedHandlerUsers(t, db, "user-1")
	_, err = db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "workspace-1", UserID: "user-1", Role: models.WorkspaceRoleAdmin}).Exec(t.Context())
	require.NoError(t, err)
	var account models.SocialAccount
	for _, id := range accountIDs {
		account = models.SocialAccount{ID: "account-" + id, WorkspaceID: "workspace-1", Platform: network, Slug: id, AccountID: id, InstanceURL: providerURL, AccessTokenEnc: token, IsActive: true}
		_, err = db.NewInsert().Model(&account).Exec(t.Context())
		require.NoError(t, err)
	}
	handler := newReadyPublicationHandler(t, db, testAuthenticator{})
	storage := mediastore.NewLocalStorage(t.TempDir(), "https://media.example")
	handler.SetTextCardStorage(storage)
	readiness := oauthConnectionReadiness(t, &oauthReadinessLedger{control: providerreadiness.RuntimeControlStateEnabled}, platform.AppConfig{Provider: network, ClientID: "client", InstanceURL: providerURL})
	handler.SetProviderReadiness(readiness)
	// The readiness fixture establishes scopes; the worker needs actual ciphertext.
	_, err = db.NewUpdate().Model((*models.OAuthGrant)(nil)).Set("access_token_encrypted = ?", token).Where("provider = ?", network).Exec(t.Context())
	require.NoError(t, err)
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Golden", "1.0.0"))
	handler.RegisterRoutes(api)
	tokens := tokenmanager.NewTokenManager(db, encryptor)
	service := publisher.NewService(db, tokens)
	service.SetStorage(storage)
	service.SetMediaStateEncryptor(encryptor)
	service.SetProviderReadiness(readiness)
	return goldenServer{db: db, network: network, account: account, service: service, tokens: tokens, request: func(method, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequestWithContext(t.Context(), method, path, bytes.NewBufferString(body))
		req.Header.Set("Authorization", "Bearer web-token")
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		e.ServeHTTP(rec, req)
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		return rec
	}}
}

// networkAdapter is the real adapter a test double leans on for everything it
// does not replace.
func (s goldenServer) networkAdapter() platform.Adapter {
	if s.network == "pixelfed" {
		return platform.NewPixelfedAdapter("client", "secret", "https://app.example/callback", s.account.InstanceURL)
	}
	return platform.NewMastodonAdapter("client", "secret", "https://app.example/callback", s.account.InstanceURL)
}

// startWorker runs the publishing lane against the given network until the test ends.
func (s goldenServer) startWorker(t *testing.T, adapter platform.Adapter) {
	t.Helper()
	key := platform.AccountProviderKey(s.account.Platform, s.account.InstanceURL, s.account.CapabilityState)
	platformtest.Add(&s.tokens.Adapters, key, adapter)
	platformtest.Add(&s.service.Adapters, key, adapter)
	worker := queue.NewWorker(s.db, "golden-publish", 10*time.Millisecond, queue.Services{Publisher: s.service, Tokens: s.tokens})
	worker.SetLane(jobregistry.LanePublish)
	go worker.Start(t.Context())
	t.Cleanup(func() {
		worker.Quiesce()
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		require.NoError(t, worker.Wait(ctx))
	})
}

func (s goldenServer) post(t *testing.T, id string) PublicationResponse {
	t.Helper()
	var post PublicationResponse
	require.NoError(t, json.Unmarshal(s.request(http.MethodGet, "/api/v1/publications/"+id, "").Body.Bytes(), &post))
	return post
}

func testPublicationAPIThroughWorker(t *testing.T, network string) {
	server := newGoldenServer(t, network, "founder")
	db, request := server.db, server.request
	created := request(http.MethodPost, "/api/v1/publications", `{"workspace_id":"workspace-1","title":"Launch","source_text":"Shipping from the API","content_profile":"short_text","renditions":[{"social_account_id":"account-founder","profile":"short_text","body":"Shipping from the API"}]}`)
	var publication PublicationResponse
	require.NoError(t, json.Unmarshal(created.Body.Bytes(), &publication))
	request(http.MethodPost, "/api/v1/publications/"+publication.ID+"/publish-now", fmt.Sprintf(`{"expected_revision":%d}`, publication.Revision))
	adapter := &goldenWorkerProvider{Adapter: server.networkAdapter(), network: network}
	server.startWorker(t, adapter)
	require.Eventually(t, func() bool {
		var job models.Job
		err := db.NewSelect().Model(&job).Where("type = ?", "publish_publication").Where("payload::text LIKE ?", "%"+publication.ID+"%").Scan(t.Context())
		return err == nil && job.Status == "completed"
	}, 5*time.Second, 10*time.Millisecond)
	finished := request(http.MethodGet, "/api/v1/publications/"+publication.ID, "")
	var result PublicationResponse
	require.NoError(t, json.Unmarshal(finished.Body.Bytes(), &result))
	require.Equal(t, models.PublicationStatusPublished, result.Status, finished.Body.String())
	require.Len(t, result.Renditions, 1)
	require.Equal(t, models.RenditionStatusPublished, result.Renditions[0].Status)
	require.Equal(t, "remote-42", result.Renditions[0].ExternalID)
	require.EqualValues(t, "https://social.example/@founder/remote-42", result.Renditions[0].ExternalURL)
	require.Equal(t, int32(1), adapter.calls.Load())
	if network == "pixelfed" {
		require.Equal(t, int32(1), adapter.uploads.Load())
		require.Empty(t, result.Media)
		require.Empty(t, result.Renditions[0].Segments[0].Media)
		require.Equal(t, "text_card", result.Renditions[0].Segments[0].OutputMedia[0].Role)
	}

	// Analytics may later discover that the remote post is unavailable.
	// Keep the receipt and the published outcome, but suppress every open link.
	require.NotNil(t, result.Renditions[0].Delivery)
	require.NotEmpty(t, result.Renditions[0].Delivery.ExternalURL)
	_, err := db.NewUpdate().Model((*models.Rendition)(nil)).
		Set("remote_unavailable_at = CURRENT_TIMESTAMP").Where("id = ?", result.Renditions[0].ID).Exec(t.Context())
	require.NoError(t, err)
	var unavailable PublicationResponse
	response := request(http.MethodGet, "/api/v1/publications/"+publication.ID, "")
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &unavailable))
	require.Equal(t, result.Status, unavailable.Status)
	require.Equal(t, result.Revision, unavailable.Revision)
	require.Len(t, unavailable.Renditions, 1)
	output := unavailable.Renditions[0]
	require.Equal(t, models.RenditionStatusPublished, output.Status)
	require.Equal(t, "remote-42", output.ExternalID)
	require.Empty(t, output.ExternalURL)
	require.NotNil(t, output.Delivery)
	require.Equal(t, result.Renditions[0].Delivery.State, output.Delivery.State)
	require.Empty(t, output.Delivery.ExternalURL)
	require.Len(t, output.Segments, 1)
	require.Empty(t, output.Segments[0].ExternalURL)
	require.False(t, output.RemoteUnavailableAt.IsZero())
}
