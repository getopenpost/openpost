package platform

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
)

type xRecordedRequest struct {
	Method        string
	Path          string
	Query         url.Values
	Authorization string
	ContentType   string
	Form          url.Values
	Body          string
}

type xTestServer struct {
	mu       sync.Mutex
	requests []xRecordedRequest
	respond  func(r xRecordedRequest) (int, string)
	server   *httptest.Server
}

func newXTestServer(t *testing.T, respond func(r xRecordedRequest) (int, string)) *xTestServer {
	t.Helper()
	s := &xTestServer{respond: respond}
	s.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		recorded := xRecordedRequest{
			Method: r.Method, Path: r.URL.Path, Query: r.URL.Query(),
			Authorization: r.Header.Get("Authorization"), ContentType: r.Header.Get("Content-Type"),
		}
		if strings.HasPrefix(recorded.ContentType, "multipart/") {
			if err := r.ParseMultipartForm(32 << 20); err != nil {
				t.Errorf("parse multipart: %v", err)
			}
			recorded.Form = url.Values(r.MultipartForm.Value)
			if files := r.MultipartForm.File["media"]; len(files) == 1 {
				file, _ := files[0].Open()
				data, _ := io.ReadAll(file)
				recorded.Body = string(data)
			}
		} else {
			data, _ := io.ReadAll(r.Body)
			recorded.Body = string(data)
			if strings.HasPrefix(recorded.ContentType, contentTypeForm) {
				recorded.Form, _ = url.ParseQuery(recorded.Body)
			}
		}
		s.mu.Lock()
		s.requests = append(s.requests, recorded)
		s.mu.Unlock()
		status, body := s.respond(recorded)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(s.server.Close)
	return s
}

func (s *xTestServer) recorded() []xRecordedRequest {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]xRecordedRequest(nil), s.requests...)
}

func newTestXAdapter(t *testing.T, server *xTestServer, oauth2 bool) *XAdapter {
	t.Helper()
	adapter := NewXAdapter("consumer-key", "consumer-secret", "https://openpost.example/api/v1/accounts/x/callback")
	t.Cleanup(func() { close(adapter.cleanupDone) })
	adapter.apiBaseURL = server.server.URL
	adapter.uploadBaseURL = server.server.URL
	adapter.oauth2APIBaseURL = server.server.URL
	adapter.httpClient = server.server.Client()
	if oauth2 {
		adapter.SetOAuth2Client("oauth2-client", "oauth2-secret")
	}
	return adapter
}

func expectBasicAuth(t *testing.T, header string) {
	t.Helper()
	want := "Basic " + base64.StdEncoding.EncodeToString([]byte("oauth2-client:oauth2-secret"))
	if header != want {
		t.Fatalf("token endpoint Authorization = %q, want HTTP Basic with the OAuth2 client", header)
	}
}

const xTokenResponse = `{"token_type":"bearer","access_token":"x2-new-access","refresh_token":"x2-new-refresh","expires_in":7200,"scope":"tweet.read tweet.write users.read media.write like.write offline.access"}`

func TestXOAuth2AuthorizationURLUsesPKCES256(t *testing.T) {
	adapter := NewXAdapter("consumer-key", "consumer-secret", "https://openpost.example/api/v1/accounts/x/callback")
	defer close(adapter.cleanupDone)
	adapter.SetOAuth2Client("oauth2-client", "oauth2-secret")

	verifier, err := NewXOAuth2CodeVerifier()
	if err != nil || len(verifier) < 43 {
		t.Fatalf("verifier %q, err %v", verifier, err)
	}
	parsed, err := url.Parse(adapter.OAuth2AuthorizationURL("state-1", verifier))
	if err != nil {
		t.Fatal(err)
	}
	if parsed.Scheme+"://"+parsed.Host+parsed.Path != "https://x.com/i/oauth2/authorize" {
		t.Fatalf("authorize endpoint = %s", parsed.String())
	}
	digest := sha256.Sum256([]byte(verifier))
	want := map[string]string{
		"response_type":         "code",
		"client_id":             "oauth2-client",
		"redirect_uri":          "https://openpost.example/api/v1/accounts/x/callback",
		"scope":                 "tweet.read tweet.write users.read media.write like.write offline.access",
		"state":                 "state-1",
		"code_challenge":        base64.RawURLEncoding.EncodeToString(digest[:]),
		"code_challenge_method": "S256",
	}
	for key, value := range want {
		if got := parsed.Query().Get(key); got != value {
			t.Fatalf("%s = %q, want %q", key, got, value)
		}
	}
}

func TestXOAuth2CodeExchangeUsesBasicAuthAndVerifier(t *testing.T) {
	server := newXTestServer(t, func(xRecordedRequest) (int, string) { return http.StatusOK, xTokenResponse })
	adapter := newTestXAdapter(t, server, true)

	token, err := adapter.ExchangeCode(t.Context(), "auth-code", map[string]string{"code_verifier": "verifier-1"})
	if err != nil {
		t.Fatalf("exchange: %v", err)
	}
	requests := server.recorded()
	if len(requests) != 1 || requests[0].Method != http.MethodPost || requests[0].Path != "/2/oauth2/token" {
		t.Fatalf("unexpected requests: %#v", requests)
	}
	expectBasicAuth(t, requests[0].Authorization)
	form := requests[0].Form
	if form.Get("grant_type") != "authorization_code" || form.Get("code") != "auth-code" ||
		form.Get("code_verifier") != "verifier-1" || form.Get("redirect_uri") != "https://openpost.example/api/v1/accounts/x/callback" {
		t.Fatalf("unexpected token form: %v", form)
	}
	if form.Has("client_id") {
		t.Fatalf("confidential client must not send client_id in the body: %v", form)
	}
	if token.AccessToken != "x2-new-access" || token.RefreshToken != "x2-new-refresh" || token.ExpiresIn != 7200 || token.TokenType != "bearer" {
		t.Fatalf("unexpected token: %#v", token)
	}
	if token.Extra["scope"] != XOAuth2Scopes {
		t.Fatalf("scope = %q", token.Extra["scope"])
	}
}

func TestXOAuth2RefreshRotatesRefreshToken(t *testing.T) {
	server := newXTestServer(t, func(xRecordedRequest) (int, string) { return http.StatusOK, xTokenResponse })
	adapter := newTestXAdapter(t, server, true)
	if capability := adapter.RefreshCapability(); !capability.Supported || capability.CredentialSource != RefreshCredentialRefreshToken {
		t.Fatalf("unexpected refresh capability: %#v", capability)
	}

	token, err := adapter.RefreshToken(t.Context(), RefreshTokenInput{RefreshToken: "x2-old-refresh"})
	if err != nil {
		t.Fatalf("refresh: %v", err)
	}
	request := server.recorded()[0]
	expectBasicAuth(t, request.Authorization)
	if request.Form.Get("grant_type") != "refresh_token" || request.Form.Get("refresh_token") != "x2-old-refresh" {
		t.Fatalf("unexpected refresh form: %v", request.Form)
	}
	if token.RefreshToken != "x2-new-refresh" {
		t.Fatalf("refresh token was not rotated: %#v", token)
	}
}

func TestXOAuth1ToOAuth2TokenExchange(t *testing.T) {
	t.Run("success", func(t *testing.T) {
		server := newXTestServer(t, func(xRecordedRequest) (int, string) { return http.StatusOK, xTokenResponse })
		adapter := newTestXAdapter(t, server, true)
		if !adapter.NeedsCredentialUpgrade("oauth1-token|oauth1-secret") || adapter.NeedsCredentialUpgrade("x2-new-access") {
			t.Fatal("only OAuth1 credentials need an upgrade")
		}
		token, err := adapter.UpgradeCredential(t.Context(), "oauth1-token|oauth1-secret")
		if err != nil {
			t.Fatalf("upgrade: %v", err)
		}
		request := server.recorded()[0]
		if request.Path != "/2/oauth2/token" {
			t.Fatalf("path = %s", request.Path)
		}
		expectBasicAuth(t, request.Authorization)
		want := map[string]string{
			"grant_type":         "urn:ietf:params:oauth:grant-type:token-exchange",
			"subject_token":      "oauth1-token",
			"subject_token_type": "urn:x:params:oauth:token-type:oauth1_token",
			"oauth_token_secret": "oauth1-secret",
		}
		for key, value := range want {
			if got := request.Form.Get(key); got != value {
				t.Fatalf("%s = %q, want %q", key, got, value)
			}
		}
		if token.TokenType != "bearer" || token.RefreshToken == "" || token.ExpiresIn != 7200 {
			t.Fatalf("unexpected token: %#v", token)
		}
	})
	t.Run("invalid_grant requires reconnect", func(t *testing.T) {
		server := newXTestServer(t, func(xRecordedRequest) (int, string) {
			return http.StatusBadRequest, `{"error":"invalid_grant","error_description":"Value passed for the token was invalid."}`
		})
		adapter := newTestXAdapter(t, server, true)
		_, err := adapter.UpgradeCredential(t.Context(), "oauth1-token|oauth1-secret")
		if !errors.Is(err, ErrXReconnectRequired) {
			t.Fatalf("expected reconnect error, got %v", err)
		}
	})
	t.Run("rate limit is transient", func(t *testing.T) {
		server := newXTestServer(t, func(xRecordedRequest) (int, string) {
			return http.StatusTooManyRequests, `{"title":"Too Many Requests"}`
		})
		adapter := newTestXAdapter(t, server, true)
		_, err := adapter.UpgradeCredential(t.Context(), "oauth1-token|oauth1-secret")
		var httpErr *HTTPError
		if errors.Is(err, ErrXReconnectRequired) || !errors.As(err, &httpErr) || httpErr.StatusCode != http.StatusTooManyRequests {
			t.Fatalf("expected a transient 429, got %v", err)
		}
	})
}

func TestXPublishWithBearerTokenUsesV2MediaMetadata(t *testing.T) {
	server := newXTestServer(t, func(r xRecordedRequest) (int, string) {
		if r.Path == "/2/tweets" {
			return http.StatusCreated, `{"data":{"id":"1900","text":"Hello"}}`
		}
		return http.StatusOK, `{"data":{"id":"77"}}`
	})
	adapter := newTestXAdapter(t, server, true)

	result, err := adapter.Publish(t.Context(), "x2-new-access", "account-1", &PublishRequest{
		Content: "Hello", PlatformMediaIDs: []string{"77"}, MediaAltTexts: []string{"A cat"},
	})
	if err != nil {
		t.Fatalf("publish: %v", err)
	}
	if result.ExternalID != "1900" {
		t.Fatalf("external id = %q", result.ExternalID)
	}
	requests := server.recorded()
	if len(requests) != 2 || requests[0].Path != "/2/media/metadata" || requests[1].Path != "/2/tweets" {
		t.Fatalf("unexpected requests: %#v", requests)
	}
	for _, request := range requests {
		if request.Authorization != "Bearer x2-new-access" {
			t.Fatalf("%s Authorization = %q", request.Path, request.Authorization)
		}
	}
	var metadata map[string]any
	if err := json.Unmarshal([]byte(requests[0].Body), &metadata); err != nil {
		t.Fatal(err)
	}
	altText, _ := metadata["metadata"].(map[string]any)["alt_text"].(map[string]any)
	if metadata["id"] != "77" || altText["text"] != "A cat" {
		t.Fatalf("unexpected metadata body: %s", requests[0].Body)
	}
}

func TestXBearerSimpleMediaUploadUsesV2(t *testing.T) {
	server := newXTestServer(t, func(xRecordedRequest) (int, string) {
		return http.StatusOK, `{"data":{"id":"555","media_key":"3_555","expires_after_secs":86400}}`
	})
	adapter := newTestXAdapter(t, server, true)

	mediaID, err := adapter.UploadMedia(t.Context(), "x2-new-access", "account-1", "image/png", strings.NewReader("png-bytes"))
	if err != nil {
		t.Fatalf("upload: %v", err)
	}
	request := server.recorded()[0]
	if mediaID != "555" || request.Path != "/2/media/upload" || request.Authorization != "Bearer x2-new-access" {
		t.Fatalf("media id %q, request %#v", mediaID, request)
	}
	if request.Form.Get("media_category") != "tweet_image" || request.Body != "png-bytes" {
		t.Fatalf("unexpected multipart body: %#v", request)
	}
}

func TestXBearerChunkedMediaUploadUsesV2AndCheckpoints(t *testing.T) {
	statusPolls := 0
	server := newXTestServer(t, func(r xRecordedRequest) (int, string) {
		switch {
		case r.Path == "/2/media/upload/initialize":
			return http.StatusOK, `{"data":{"id":"900","expires_after_secs":86400}}`
		case r.Path == "/2/media/upload/900/append":
			return http.StatusNoContent, ``
		case r.Path == "/2/media/upload/900/finalize":
			return http.StatusOK, `{"data":{"id":"900","processing_info":{"state":"pending","check_after_secs":0}}}`
		case r.Path == "/2/media/upload" && r.Method == http.MethodGet:
			statusPolls++
			return http.StatusOK, `{"data":{"id":"900","processing_info":{"state":"succeeded"}}}`
		}
		t.Errorf("unexpected request %s %s", r.Method, r.Path)
		return http.StatusNotFound, `{}`
	})
	adapter := newTestXAdapter(t, server, true)

	payload := strings.Repeat("v", xMediaUploadChunkSize+10)
	var checkpoints []ResumableMediaUploadState
	mediaID, err := adapter.UploadMediaResumable(t.Context(), "x2-new-access", "account-1", UploadMediaRequest{
		MimeType: "video/mp4", Size: int64(len(payload)), Reader: strings.NewReader(payload),
	}, ResumableMediaUploadState{}, func(state ResumableMediaUploadState) error {
		checkpoints = append(checkpoints, state)
		return nil
	})
	if err != nil {
		t.Fatalf("upload: %v", err)
	}
	if mediaID != "900" || statusPolls != 1 {
		t.Fatalf("media id %q, status polls %d", mediaID, statusPolls)
	}
	requests := server.recorded()
	var initBody map[string]any
	if err := json.Unmarshal([]byte(requests[0].Body), &initBody); err != nil {
		t.Fatal(err)
	}
	if initBody["media_type"] != "video/mp4" || initBody["media_category"] != "tweet_video" || initBody["total_bytes"] != float64(len(payload)) {
		t.Fatalf("unexpected initialize body: %s", requests[0].Body)
	}
	appends := 0
	for _, request := range requests {
		if request.Authorization != "Bearer x2-new-access" {
			t.Fatalf("%s Authorization = %q", request.Path, request.Authorization)
		}
		if strings.HasSuffix(request.Path, "/append") {
			if request.Form.Get("segment_index") != []string{"0", "1"}[appends] || request.Form.Has("command") {
				t.Fatalf("unexpected append form: %v", request.Form)
			}
			appends++
		}
	}
	if appends != 2 {
		t.Fatalf("appends = %d", appends)
	}
	if status := requests[len(requests)-1]; status.Query.Get("command") != "STATUS" || status.Query.Get("media_id") != "900" {
		t.Fatalf("unexpected status query: %v", status.Query)
	}
	last := checkpoints[len(checkpoints)-1]
	if last.ProviderMediaID != "900" || last.OpaqueState != "processing" || last.UploadedBytes != int64(len(payload)) {
		t.Fatalf("unexpected final checkpoint: %#v", last)
	}
}

func TestXWithoutOAuth2ClientKeepsOAuth1(t *testing.T) {
	server := newXTestServer(t, func(r xRecordedRequest) (int, string) {
		if r.Path == "/2/tweets" {
			return http.StatusCreated, `{"data":{"id":"1"}}`
		}
		return http.StatusOK, `{"media_id_string":"42"}`
	})
	adapter := newTestXAdapter(t, server, false)

	if adapter.OAuth2Enabled() || adapter.NeedsCredentialUpgrade("token|secret") || adapter.RefreshCapability().Supported {
		t.Fatal("OAuth1-only adapter must not refresh or upgrade")
	}
	if descriptor := adapter.AuthorizationGrantDescriptor(); descriptor.ExecutionMode != "oauth1" || descriptor.ProjectID != "consumer-key" {
		t.Fatalf("unexpected descriptor: %#v", descriptor)
	}
	if _, err := adapter.RefreshToken(t.Context(), RefreshTokenInput{RefreshToken: "x"}); err == nil {
		t.Fatal("OAuth1-only adapter must not refresh")
	}
	if err := adapter.RevokeAuthorization(t.Context(), "token|secret"); err != nil {
		t.Fatalf("revoke: %v", err)
	}
	mediaID, err := adapter.UploadMedia(t.Context(), "token|secret", "account-1", "image/png", strings.NewReader("png"))
	if err != nil || mediaID != "42" {
		t.Fatalf("upload: %q %v", mediaID, err)
	}
	if _, err := adapter.Publish(t.Context(), "token|secret", "account-1", &PublishRequest{Content: "Hi"}); err != nil {
		t.Fatalf("publish: %v", err)
	}
	requests := server.recorded()
	if len(requests) != 2 || requests[0].Path != "/1.1/media/upload.json" || requests[1].Path != "/2/tweets" {
		t.Fatalf("unexpected requests: %#v", requests)
	}
	for _, request := range requests {
		if !strings.HasPrefix(request.Authorization, "OAuth ") || !strings.Contains(request.Authorization, `oauth_token="token"`) {
			t.Fatalf("%s must be OAuth1 signed, got %q", request.Path, request.Authorization)
		}
	}
}
