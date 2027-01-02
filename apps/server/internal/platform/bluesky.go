package platform

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math/rand/v2"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/openpost/backend/internal/bounded"
	"github.com/openpost/backend/internal/mediatools"
	"github.com/openpost/backend/internal/netguard"
	"github.com/openpost/backend/internal/posttext"
	"github.com/openpost/backend/internal/providerlimits"
	"github.com/openpost/backend/internal/textutil"
	"github.com/rivo/uniseg"
)

type BlueskyAdapter struct {
	BaseAdapter
	pdsURL    string
	pdsPolicy *netguard.URLPolicy
	pdsClient *http.Client
	// chatHosts caches the resolved PDS adapter per account DID for chat.
	chatHosts sync.Map
}

// BlueskyDefaultPDSURL is the entryway for Bluesky-hosted repositories. Accounts
// on it keep the plain "bluesky" adapter key; any other PDS gets its own.
const BlueskyDefaultPDSURL = "https://bsky.social"

func NewBlueskyAdapter(pdsURL string) *BlueskyAdapter {
	if pdsURL == "" {
		pdsURL = BlueskyDefaultPDSURL
	}
	return &BlueskyAdapter{pdsURL: CanonicalBlueskyPDSURL(pdsURL)}
}

// NewResolvedBlueskyAdapter creates an adapter for a PDS discovered from an
// account's DID document. Every request revalidates and resolves the target
// through netguard so DNS rebinding and redirects cannot receive credentials.
func NewResolvedBlueskyAdapter(pdsURL string) *BlueskyAdapter {
	return guardedBlueskyAdapter(CanonicalBlueskyPDSURL(pdsURL))
}

func guardedBlueskyAdapter(server string) *BlueskyAdapter {
	policy := blueskyPDSPolicy()
	return &BlueskyAdapter{pdsURL: server, pdsPolicy: &policy, pdsClient: blueskyPDSHTTPClient(policy)}
}

// CanonicalBlueskyPDSURL is the one spelling of a personal data server. Every
// server Bluesky runs under bsky.network is reached through the default PDS.
func CanonicalBlueskyPDSURL(raw string) string {
	server := CanonicalServerURL(raw)
	if isBlueskyHostedServer(server) {
		return BlueskyDefaultPDSURL
	}
	return server
}

// isBlueskyHostedServer reports whether a canonical URL is the plain https
// origin of a server Bluesky runs.
func isBlueskyHostedServer(server string) bool {
	host, secure := strings.CutPrefix(server, "https://")
	return secure && !strings.ContainsAny(host, "/?#@:") && (host == "bsky.network" || strings.HasSuffix(host, ".bsky.network"))
}

// doRequest carries the account's credential, so it never follows a redirect.
func (b *BlueskyAdapter) doRequest(ctx context.Context, method, rawURL string, body io.Reader, headers map[string]string) ([]byte, error) {
	if b.pdsPolicy == nil {
		return DoRequestNoRedirect(ctx, method, rawURL, body, headers)
	}
	return blueskyGuardedRequest(ctx, b.pdsClient, *b.pdsPolicy, method, rawURL, body, headers)
}

func (b *BlueskyAdapter) doJSON(ctx context.Context, method, rawURL string, payload any, headers map[string]string) ([]byte, error) {
	body, headers, err := jsonRequestBody(payload, headers)
	if err != nil {
		return nil, err
	}
	return b.doRequest(ctx, method, rawURL, body, headers)
}

func blueskyDoBearerJSON[T any](ctx context.Context, adapter *BlueskyAdapter, method, rawURL, accessToken string, payload any, label string) (*T, error) {
	body, err := adapter.doJSON(ctx, method, rawURL, payload, map[string]string{
		headerAuthorization: bearerPrefix + accessToken,
	})
	return decodeJSONResponse[T](body, err, label)
}

// PDSURL is the personal data server this adapter talks to.
func (b *BlueskyAdapter) PDSURL() string {
	return b.pdsURL
}

func (b *BlueskyAdapter) AuthorizationGrantDescriptor() AuthorizationGrantDescriptor {
	return AuthorizationGrantDescriptor{
		ProjectID:     b.pdsURL,
		ExecutionMode: "app_password",
		Evidence:      map[string]string{"protocol": "atproto", "exchange": "create_session", "pds_url": b.pdsURL},
	}
}

// BlueskyAppSession is a server's own answer to an app password. Its DID is a
// claim until BlueskySignIn checks it against the DID document.
type BlueskyAppSession struct {
	DID    string
	Handle string
	Token  *TokenResult
}

func (b *BlueskyAdapter) CreateSession(ctx context.Context, handle, appPassword string) (*BlueskyAppSession, error) {
	payload := map[string]string{
		"identifier": handle,
		"password":   appPassword,
	}

	respBody, err := b.doJSON(ctx, "POST", b.pdsURL+"/xrpc/com.atproto.server.createSession", payload, nil)
	if err != nil {
		return nil, fmt.Errorf("bluesky create session: %w", err)
	}

	var session struct {
		Did        string `json:"did"`
		Handle     string `json:"handle"`
		AccessJwt  string `json:"accessJwt"`
		RefreshJwt string `json:"refreshJwt"`
	}
	if err := json.Unmarshal(respBody, &session); err != nil {
		return nil, fmt.Errorf("decoding bluesky session: %w", err)
	}

	expiresIn, err := blueskyJWTExpiresIn(session.AccessJwt)
	if err != nil {
		return nil, err
	}

	return &BlueskyAppSession{
		DID: session.Did, Handle: session.Handle,
		Token: &TokenResult{AccessToken: session.AccessJwt, RefreshToken: session.RefreshJwt, ExpiresIn: expiresIn},
	}, nil
}

func (b *BlueskyAdapter) ExchangeCode(_ context.Context, _ string, _ map[string]string) (*TokenResult, error) {
	return nil, fmt.Errorf("bluesky uses app passwords, not OAuth")
}

func (b *BlueskyAdapter) RefreshCapability() RefreshCapability {
	return RefreshCapability{
		Supported:        true,
		CredentialSource: RefreshCredentialRefreshToken,
	}
}

func (b *BlueskyAdapter) RefreshToken(ctx context.Context, input RefreshTokenInput) (*TokenResult, error) {
	if input.RefreshToken == "" {
		return nil, fmt.Errorf("bluesky refresh requires a refresh token")
	}

	respBody, err := b.doRequest(ctx, "POST", b.pdsURL+"/xrpc/com.atproto.server.refreshSession", nil, map[string]string{
		headerAuthorization: bearerPrefix + input.RefreshToken,
	})
	if err != nil {
		return nil, fmt.Errorf("bluesky refresh: %w", err)
	}

	var session struct {
		Did        string `json:"did"`
		AccessJwt  string `json:"accessJwt"`
		RefreshJwt string `json:"refreshJwt"`
	}
	if err := json.Unmarshal(respBody, &session); err != nil {
		return nil, fmt.Errorf("decoding bluesky refresh: %w", err)
	}
	if session.Did == "" || input.Subject != "" && session.Did != input.Subject {
		return nil, fmt.Errorf("bluesky refresh: %w", ErrIdentityMismatch)
	}

	expiresIn, err := blueskyJWTExpiresIn(session.AccessJwt)
	if err != nil {
		return nil, err
	}

	return &TokenResult{
		AccessToken:  session.AccessJwt,
		RefreshToken: session.RefreshJwt,
		ExpiresIn:    expiresIn,
	}, nil
}

func blueskyJWTExpiresIn(token string) (int, error) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return 0, fmt.Errorf("invalid bluesky jwt format")
	}

	payloadBytes, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return 0, fmt.Errorf("decode bluesky jwt payload: %w", err)
	}

	var payload struct {
		Exp int64 `json:"exp"`
	}
	if err := json.Unmarshal(payloadBytes, &payload); err != nil {
		return 0, fmt.Errorf("decode bluesky jwt claims: %w", err)
	}
	if payload.Exp == 0 {
		return 0, fmt.Errorf("bluesky jwt missing exp claim")
	}

	expiresIn := int(time.Until(time.Unix(payload.Exp, 0).UTC()).Seconds())
	if expiresIn <= 0 {
		return 0, fmt.Errorf("bluesky jwt already expired")
	}

	return expiresIn, nil
}

func (b *BlueskyAdapter) GetProfile(ctx context.Context, accessToken string) (*UserProfile, error) {
	session, err := blueskyDoBearerJSON[blueskySession](ctx, b, "GET", b.pdsURL+"/xrpc/com.atproto.server.getSession", accessToken, nil, "bluesky session")
	if err != nil {
		return nil, err
	}
	type blueskyActorProfile struct {
		Did         string `json:"did"`
		Handle      string `json:"handle"`
		DisplayName string `json:"displayName"`
		Avatar      string `json:"avatar"`
	}
	params := url.Values{"actor": []string{session.Did}}
	profile, err := blueskyDoBearerJSON[blueskyActorProfile](
		ctx,
		b,
		"GET",
		b.pdsURL+"/xrpc/app.bsky.actor.getProfile?"+params.Encode(),
		accessToken,
		nil,
		"bluesky profile",
	)
	if err != nil {
		return nil, err
	}
	// The session names the account. A profile may only describe that account.
	if session.Did == "" || profile.Did != session.Did {
		return nil, fmt.Errorf("bluesky profile: %w", ErrIdentityMismatch)
	}

	return &UserProfile{
		ID:              session.Did,
		Username:        textutil.FirstNonEmpty(profile.Handle, session.Handle),
		DisplayName:     profile.DisplayName,
		AvatarURL:       profile.Avatar,
		CapabilityState: blueskyEmailCapabilityState(session.EmailConfirmed),
	}, nil
}

func (b *BlueskyAdapter) UploadMedia(ctx context.Context, accessToken, accountID, mimeType string, reader io.Reader) (string, error) {
	return b.UploadMediaResumable(ctx, accessToken, accountID, UploadMediaRequest{MimeType: mimeType, Reader: reader}, ResumableMediaUploadState{}, func(ResumableMediaUploadState) error { return nil })
}

func (b *BlueskyAdapter) UploadMediaResumable(ctx context.Context, accessToken, accountID string, req UploadMediaRequest, state ResumableMediaUploadState, checkpoint MediaUploadCheckpoint) (string, error) {
	if state.ProviderMediaID != "" {
		// A ready upload stores the blob itself, while processing stores just the job ID.
		if strings.HasPrefix(state.ProviderMediaID, "{") {
			var blob blueskyBlob
			if err := json.Unmarshal([]byte(state.ProviderMediaID), &blob); err != nil || blob.Ref.Link == "" {
				return "", &MediaUploadError{RetryClassification: MediaRetryTerminal, Err: errors.New("invalid saved bluesky media blob")}
			}
			return state.ProviderMediaID, nil
		}
		blob, err := b.resumeVideoJob(ctx, accessToken, state.ProviderMediaID)
		return blob, checkpointMediaPoll(state, checkpoint, err)
	}
	if checkpoint == nil {
		return "", errors.New("bluesky media checkpoint is required")
	}
	if isVideoMime(req.MimeType) {
		return b.uploadVideo(ctx, accessToken, accountID, req, checkpoint)
	}
	reader, err := openMediaSource(req)
	if err != nil {
		return "", err
	}
	defer reader.Close()
	if isGIFMime(req.MimeType) {
		mp4File, err := blueskyGIFToMP4(ctx, reader)
		if err != nil {
			return "", err
		}
		defer func() { _ = mp4File.Close() }()
		req.MimeType = videoTypeMP4
		req.Size = mp4File.Size()
		req.Reader = nil
		req.OpenReaderAt = mp4File.OpenReaderAt
		return b.uploadVideo(ctx, accessToken, accountID, req, checkpoint)
	}
	if err := checkUploadWrite(ctx, req); err != nil {
		return "", err
	}
	return b.uploadBlob(ctx, accessToken, req.MimeType, reader)
}

func (b *BlueskyAdapter) uploadBlob(ctx context.Context, accessToken, mimeType string, reader io.Reader) (string, error) {
	endpoint := b.pdsURL + "/xrpc/com.atproto.repo.uploadBlob"
	headers := map[string]string{headerAuthorization: bearerPrefix + accessToken, headerContentType: mimeType}
	var respBody []byte
	var err error
	if b.pdsPolicy != nil {
		respBody, err = blueskyGuardedRequest(ctx, mediaHTTPClient(b.pdsClient), *b.pdsPolicy, http.MethodPost, endpoint, reader, headers)
	} else {
		respBody, err = requestWithoutRedirect(ctx, mediaHTTPClient(httpClient), http.MethodPost, endpoint, reader, headers)
	}
	if err != nil {
		return "", unacceptedMediaError(fmt.Errorf("bluesky upload blob: %w", err))
	}

	var result struct {
		Blob blueskyBlob `json:"blob"`
	}
	if unmarshalErr := json.Unmarshal(respBody, &result); unmarshalErr != nil {
		return "", fmt.Errorf("decoding bluesky blob: %w", unmarshalErr)
	}

	blobJSON, err := json.Marshal(result.Blob)
	if err != nil {
		return "", fmt.Errorf("encoding bluesky blob: %w", err)
	}

	return string(blobJSON), nil
}

func (b *BlueskyAdapter) uploadVideo(ctx context.Context, accessToken, did string, req UploadMediaRequest, checkpoint MediaUploadCheckpoint) (string, error) {
	if err := b.checkVideoEmail(ctx, accessToken); err != nil {
		return "", &MediaUploadError{RetryClassification: MediaRetrySafeResume, Err: err}
	}
	req, cleanup, err := storedMedia(req)
	if err != nil {
		return "", err
	}
	defer cleanup()

	serviceToken, err := b.videoServiceAuthToken(ctx, accessToken)
	if err != nil {
		return "", &MediaUploadError{RetryClassification: MediaRetrySafeResume, Err: err}
	}

	// Derive filename from MIME type
	filename := "video.mp4"
	switch {
	case strings.Contains(req.MimeType, "quicktime"):
		filename = "video.mov"
	case strings.Contains(req.MimeType, "webm"):
		filename = "video.webm"
	}

	// Upload video to Bluesky video service
	uploadURL := "https://video.bsky.app/xrpc/app.bsky.video.uploadVideo?did=" + url.QueryEscape(did) + "&name=" + url.QueryEscape(filename)
	if err := checkUploadWrite(ctx, req); err != nil {
		return "", err
	}
	body, err := newMediaBody(req)
	if err != nil {
		return "", err
	}
	jobResp, err := requestWithoutRedirect(ctx, mediaHTTPClient(httpClient), "POST", uploadURL, body, map[string]string{
		headerAuthorization: bearerPrefix + serviceToken,
		headerContentType:   req.MimeType,
	})
	if err != nil {
		return "", unacceptedMediaError(fmt.Errorf("bluesky video upload: %w", normalizeBlueskyVideoError(err)))
	}

	jobStatus, err := decodeBlueskyVideoJobStatus(jobResp)
	if err != nil {
		return "", fmt.Errorf("decoding bluesky video job: %w", err)
	}
	if strings.HasPrefix(jobStatus.JobID, "{") {
		return "", &MediaUploadError{RetryClassification: MediaRetryTerminal, Err: errors.New("invalid bluesky job ID")}
	}
	if jobStatus.JobID != "" {
		if err := checkpointProcessingMedia(checkpoint, jobStatus.JobID, req.Size); err != nil {
			return "", fmt.Errorf("checkpointing bluesky video job: %w", err)
		}
	}
	return jobStatus.result()
}

func (b *BlueskyAdapter) videoServiceAuthToken(ctx context.Context, accessToken string) (string, error) {
	audience, err := blueskyServiceAuthAudience(accessToken, b.pdsURL)
	if err != nil {
		return "", err
	}

	params := url.Values{}
	params.Set("aud", audience)
	params.Set("lxm", "com.atproto.repo.uploadBlob")
	params.Set("exp", strconv.FormatInt(time.Now().UTC().Add(30*time.Minute).Unix(), 10))

	authURL := b.pdsURL + "/xrpc/com.atproto.server.getServiceAuth?" + params.Encode()
	authResp, err := b.doRequest(ctx, "GET", authURL, nil, map[string]string{
		headerAuthorization: bearerPrefix + accessToken,
	})
	if err != nil {
		return "", fmt.Errorf("bluesky video service auth: %w", err)
	}

	var authResult struct {
		Token string `json:"token"`
	}
	if err := json.Unmarshal(authResp, &authResult); err != nil {
		return "", fmt.Errorf("decoding bluesky service auth: %w", err)
	}
	if authResult.Token == "" {
		return "", fmt.Errorf("bluesky service auth returned no token")
	}

	return authResult.Token, nil
}

func blueskyServiceAuthAudience(accessToken, pdsURL string) (string, error) {
	parts := strings.Split(accessToken, ".")
	if len(parts) == 3 {
		payloadBytes, err := base64.RawURLEncoding.DecodeString(parts[1])
		if err != nil {
			return "", fmt.Errorf("decode bluesky jwt payload: %w", err)
		}

		var claims struct {
			Aud json.RawMessage `json:"aud"`
		}
		if err := json.Unmarshal(payloadBytes, &claims); err != nil {
			return "", fmt.Errorf("decode bluesky jwt claims: %w", err)
		}

		var audience string
		if err := json.Unmarshal(claims.Aud, &audience); err == nil && audience != "" {
			return audience, nil
		}

		var audiences []string
		if err := json.Unmarshal(claims.Aud, &audiences); err == nil && len(audiences) > 0 && audiences[0] != "" {
			return audiences[0], nil
		}

		return "", fmt.Errorf("bluesky jwt missing aud claim")
	}

	pdsHost, err := serviceAuthPDSHost(pdsURL)
	if err != nil {
		return "", err
	}
	return "did:web:" + pdsHost, nil
}

func serviceAuthPDSHost(pdsURL string) (string, error) {
	parsed, err := url.Parse(pdsURL)
	if err != nil {
		return "", fmt.Errorf("parsing bluesky PDS URL: %w", err)
	}
	if parsed.Host != "" {
		return parsed.Host, nil
	}

	host := strings.TrimPrefix(strings.TrimPrefix(pdsURL, "https://"), "http://")
	host = strings.TrimRight(host, "/")
	if host == "" {
		return "", fmt.Errorf("bluesky PDS URL has no host")
	}
	return host, nil
}

const (
	blueskyResolveTimeout = 5 * time.Second
	// An identity lookup carries no credential, so it may follow a few redirects.
	blueskyLookupMaxRedirects = 5
	blueskyHandleMaxBytes     = 4 << 10
	blueskyDocumentMaxBytes   = 64 << 10
)

// Tests substitute a resolver so URL validation never performs real DNS.
var blueskyPDSDNSResolver netguard.Resolver

func blueskyPDSPolicy() netguard.URLPolicy {
	return netguard.URLPolicy{
		Label:            "bluesky pds",
		AllowedSchemes:   []string{"https"},
		AllowCustomPorts: false,
		Resolver:         blueskyPDSDNSResolver,
	}
}

// Tests substitute the resolver's HTTP client; it is nil in production.
var blueskyPDSClientOverride *http.Client

func blueskyPDSHTTPClient(policy netguard.URLPolicy) *http.Client {
	if blueskyPDSClientOverride != nil {
		return blueskyPDSClientOverride
	}
	return netguard.NewHTTPClient(blueskyResolveTimeout, policy)
}

// fetchBlueskyPDSEndpoint reads the personal data server named by a DID
// document. With a handle, the document must claim that handle too.
func fetchBlueskyPDSEndpoint(ctx context.Context, client *http.Client, policy netguard.URLPolicy, did, handle string) (string, error) {
	documentURL, err := blueskyDIDDocumentURL(did)
	if err != nil {
		return "", err
	}
	document, err := blueskyLookup(ctx, client, policy, documentURL, blueskyDocumentMaxBytes)
	if err != nil {
		return "", fmt.Errorf("fetching bluesky did document: %w", err)
	}
	return blueskyPDSEndpoint(document, did, handle)
}

func blueskyResolveDID(ctx context.Context, client *http.Client, policy netguard.URLPolicy, identifier string) (string, error) {
	if strings.HasPrefix(identifier, "did:") {
		return identifier, nil
	}
	body, err := blueskyLookup(ctx, client, policy,
		"https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle="+url.QueryEscape(identifier), blueskyHandleMaxBytes)
	if err == nil {
		var resolved struct {
			DID string `json:"did"`
		}
		if decodeErr := json.Unmarshal(body, &resolved); decodeErr == nil && strings.HasPrefix(resolved.DID, "did:") {
			return resolved.DID, nil
		}
	}

	body, fallbackErr := blueskyLookup(ctx, client, policy, "https://"+identifier+"/.well-known/atproto-did", blueskyHandleMaxBytes)
	if fallbackErr != nil {
		return "", fmt.Errorf("resolving bluesky handle: %w", fallbackErr)
	}
	did := strings.TrimSpace(string(body))
	if !strings.HasPrefix(did, "did:") {
		return "", fmt.Errorf("bluesky handle did not resolve to a did")
	}
	return did, nil
}

func blueskyDIDDocumentURL(did string) (string, error) {
	switch {
	case strings.HasPrefix(did, "did:plc:"):
		return "https://plc.directory/" + url.PathEscape(did), nil
	case strings.HasPrefix(did, "did:web:"):
		host := strings.ToLower(strings.TrimPrefix(did, "did:web:"))
		if host == "" || strings.ContainsAny(host, `/?#@\%:`) {
			return "", fmt.Errorf("unsupported did:web identifier")
		}
		return "https://" + host + "/.well-known/did.json", nil
	default:
		return "", fmt.Errorf("unsupported did method for bluesky sign-in")
	}
}

// blueskyLookup reads a small public answer. Every address it visits must pass
// the policy, whatever transport the client uses.
func blueskyLookup(ctx context.Context, base *http.Client, policy netguard.URLPolicy, rawURL string, maxBytes int) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, fmt.Errorf("creating bluesky lookup: %w", err)
	}
	if err := netguard.ValidateURL(ctx, req.URL, policy); err != nil {
		return nil, err
	}
	client := *base
	client.CheckRedirect = func(next *http.Request, via []*http.Request) error {
		if len(via) > blueskyLookupMaxRedirects {
			return errors.New("bluesky lookup redirected too often")
		}
		return netguard.ValidateURL(next.Context(), next.URL, policy)
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, sanitizeTransportError(err)
	}
	defer resp.Body.Close()
	body, err := bounded.Prefix(resp.Body, int64(maxBytes)+1)
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, NewHTTPError(resp.StatusCode, resp.Header, body)
	}
	if err != nil {
		return nil, fmt.Errorf("reading bluesky lookup: %w", err)
	}
	if len(body) > maxBytes {
		return nil, &responseTooLargeError{limit: maxBytes}
	}
	return body, nil
}

// blueskyGuardedRequest validates the target before the guarded client dials
// it. It carries a credential, so it never follows a redirect.
func blueskyGuardedRequest(ctx context.Context, client *http.Client, policy netguard.URLPolicy, method, rawURL string, body io.Reader, headers map[string]string) ([]byte, error) {
	parsed, err := url.Parse(rawURL)
	if err != nil {
		return nil, fmt.Errorf("parsing bluesky pds url: %w", netguard.SanitizeError(err))
	}
	if err := netguard.ValidateURL(ctx, parsed, policy); err != nil {
		return nil, err
	}
	return requestWithoutRedirect(ctx, client, method, rawURL, body, headers)
}

func blueskyPDSEndpoint(document []byte, expectedDID, expectedHandle string) (string, error) {
	var parsed struct {
		ID          string   `json:"id"`
		AlsoKnownAs []string `json:"alsoKnownAs"`
		Service     []struct {
			ID              string `json:"id"`
			Type            string `json:"type"`
			ServiceEndpoint string `json:"serviceEndpoint"`
		} `json:"service"`
	}
	if err := json.Unmarshal(document, &parsed); err != nil {
		return "", fmt.Errorf("decoding bluesky did document: %w", err)
	}
	if parsed.ID != expectedDID {
		return "", fmt.Errorf("bluesky did document id does not match resolved did")
	}
	if expectedHandle != "" && !blueskyDIDClaimsHandle(parsed.AlsoKnownAs, expectedHandle) {
		return "", fmt.Errorf("bluesky did document does not claim handle %s", expectedHandle)
	}
	for _, service := range parsed.Service {
		if !strings.HasSuffix(service.ID, "#atproto_pds") || service.Type != "AtprotoPersonalDataServer" {
			continue
		}
		if endpoint := strings.TrimSpace(service.ServiceEndpoint); endpoint != "" {
			return endpoint, nil
		}
	}
	return "", fmt.Errorf("bluesky did document has no personal data server")
}

func blueskyDIDClaimsHandle(aliases []string, expectedHandle string) bool {
	for _, alias := range aliases {
		parsed, err := url.Parse(strings.TrimSpace(alias))
		if err == nil && parsed.Scheme == "at" && parsed.User == nil && parsed.Path == "" && parsed.RawQuery == "" && parsed.Fragment == "" &&
			strings.EqualFold(parsed.Host, expectedHandle) {
			return true
		}
	}
	return false
}

// normalizeBlueskyPDSURL checks an endpoint from a DID document and returns the
// server to talk to.
func normalizeBlueskyPDSURL(ctx context.Context, raw string, policy netguard.URLPolicy) (string, error) {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || parsed.Hostname() == "" {
		return "", fmt.Errorf("bluesky pds endpoint is not a valid url")
	}
	if parsed.User != nil || (parsed.Path != "" && parsed.Path != "/") || parsed.RawQuery != "" || parsed.Fragment != "" {
		return "", fmt.Errorf("bluesky pds endpoint must be an origin url")
	}
	server := CanonicalBlueskyPDSURL(raw)
	if server == BlueskyDefaultPDSURL {
		return server, nil
	}
	if err := netguard.ValidateURL(ctx, parsed, policy); err != nil {
		return "", err
	}
	return server, nil
}

type blueskyBlob struct {
	Type string `json:"$type"`
	Ref  struct {
		Link string `json:"$link"`
	} `json:"ref"`
	MimeType string `json:"mimeType"`
	Size     int    `json:"size"`
}

type blueskyVideoJobStatus struct {
	JobID   string       `json:"jobId"`
	State   string       `json:"state"`
	Blob    *blueskyBlob `json:"blob"`
	Error   string       `json:"error"`
	Message string       `json:"message"`
}

func (s blueskyVideoJobStatus) failureMessage() string {
	if s.Message != "" {
		return s.Message
	}
	if s.Error != "" {
		return s.Error
	}
	return s.State
}

func decodeBlueskyVideoJobStatus(data []byte) (blueskyVideoJobStatus, error) {
	var result struct {
		blueskyVideoJobStatus
		JobStatus blueskyVideoJobStatus `json:"jobStatus"`
	}
	if err := json.Unmarshal(data, &result); err != nil {
		return blueskyVideoJobStatus{}, err
	}

	if result.JobStatus.JobID != "" || result.JobStatus.State != "" || result.JobStatus.Blob != nil {
		return result.JobStatus, nil
	}
	return result.blueskyVideoJobStatus, nil
}

func (b *BlueskyAdapter) resumeVideoJob(ctx context.Context, accessToken, jobID string) (string, error) {
	// Service tokens are short-lived. Only the job ID crosses job executions.
	serviceToken, err := b.videoServiceAuthToken(ctx, accessToken)
	if err != nil {
		return "", &MediaUploadError{RetryClassification: MediaRetryReconcile, Err: err}
	}
	statusURL := "https://video.bsky.app/xrpc/app.bsky.video.getJobStatus?jobId=" + url.QueryEscape(jobID)
	respBody, err := DoRequestNoRedirect(ctx, http.MethodGet, statusURL, nil, map[string]string{headerAuthorization: bearerPrefix + serviceToken})
	if err != nil {
		return "", &MediaUploadError{RetryClassification: MediaRetryReconcile, Err: fmt.Errorf("bluesky video job status: %w", err)}
	}
	status, err := decodeBlueskyVideoJobStatus(respBody)
	if err != nil {
		return "", &MediaUploadError{RetryClassification: MediaRetryReconcile, Err: fmt.Errorf("decoding bluesky video job status: %w", err)}
	}
	if status.JobID != jobID {
		return "", &MediaUploadError{RetryClassification: MediaRetryReconcile, Err: errors.New("bluesky video job ID mismatch")}
	}
	return status.result()
}

func (s blueskyVideoJobStatus) result() (string, error) {
	switch s.State {
	case "JOB_STATE_FAILED":
		if s.Error == "unconfirmed_email" {
			return "", blueskyUnconfirmedEmailError()
		}
		return "", &MediaUploadError{RetryClassification: MediaRetryTerminal, Err: fmt.Errorf("bluesky video processing failed: %s", s.failureMessage())}
	case "JOB_STATE_COMPLETED":
		if s.Blob == nil || s.Blob.Ref.Link == "" || !isVideoMime(s.Blob.MimeType) {
			retry := MediaRetryReconcile
			if s.JobID == "" {
				retry = MediaRetryTerminal
			}
			return "", &MediaUploadError{RetryClassification: retry, Err: errors.New("bluesky completed video job without a valid video blob")}
		}
		blobJSON, err := json.Marshal(s.Blob)
		if err != nil {
			return "", fmt.Errorf("encoding bluesky video blob: %w", err)
		}
		return string(blobJSON), nil
	}
	if s.JobID == "" {
		return "", &MediaUploadError{RetryClassification: MediaRetryTerminal, Err: errors.New("bluesky video upload returned no job ID")}
	}
	// The video service may add intermediate states. Only completion with a blob is ready.
	return "", ErrMediaProcessingPending
}

const blueskyPostCollection = "app.bsky.feed.post"

// Publish chooses the record key before the call. A repository holds one record
// per key, so after a lost answer ResumePublish can look the post up, or create
// it again, without ever making a second one.
func (b *BlueskyAdapter) Publish(ctx context.Context, accessToken, accountID string, req *PublishRequest) (PublishResult, error) {
	gate, err := blueskyThreadGate(req.Settings)
	if err != nil {
		return PublishResult{}, err
	}
	record, err := b.preparePostRecord(ctx, accessToken, accountID, req)
	if err != nil {
		return PublishResult{}, err
	}
	key := newBlueskyRecordKey(time.Now())
	prepared := PublishResult{ProviderState: "create_record", ProviderReference: key, RetrySafety: PublishRetryReconcileOnly}
	if err := req.BeginWrite(prepared); err != nil {
		return PublishResult{}, err
	}
	result, err := b.createPostRecord(ctx, accessToken, accountID, req, key, record, gate)
	if ErrorProvesRefusal(err) {
		return RefusedResult(prepared), err
	}
	return result, err
}

// ResumePublish settles a post whose answer was lost.
func (b *BlueskyAdapter) ResumePublish(ctx context.Context, accessToken, accountID string, req *PublishRequest, key string) (PublishResult, error) {
	if !blueskyRecordKeyPattern.MatchString(key) {
		return UnreadableCheckpointResult(errors.New("invalid bluesky record key"))
	}
	gate, err := blueskyThreadGate(req.Settings)
	if err != nil {
		return pendingBlueskyPost(key), err
	}
	query := url.Values{"repo": {accountID}, "collection": {blueskyPostCollection}, "rkey": {key}}
	found, err := blueskyDoBearerJSON[blueskyRecordRef](ctx, b, http.MethodGet, b.pdsURL+"/xrpc/com.atproto.repo.getRecord?"+query.Encode(), accessToken, nil, "bluesky post lookup")
	if err == nil {
		return b.acceptPostRecord(ctx, accessToken, accountID, req, key, *found, gate)
	}
	var answer *HTTPError
	if !errors.As(err, &answer) || answer.Code != "RecordNotFound" {
		return pendingBlueskyPost(key), NotAboutWrite(fmt.Errorf("looking up bluesky post: %w", err))
	}
	record, err := b.preparePostRecord(ctx, accessToken, accountID, req)
	if err != nil {
		return pendingBlueskyPost(key), NotAboutWrite(err)
	}
	if pending, err := req.MaySend(pendingBlueskyPost(key)); err != nil {
		return pending, err
	}
	return b.createPostRecord(ctx, accessToken, accountID, req, key, record, gate)
}

func (b *BlueskyAdapter) preparePostRecord(ctx context.Context, accessToken, accountID string, req *PublishRequest) (map[string]interface{}, error) {
	prepared := *req
	prepared.Settings = copyPlatformSettings(req.Settings)
	if err := b.resolveBlueskyComposerReferences(ctx, accessToken, &prepared); err != nil {
		return nil, err
	}
	record, err := b.buildPostRecord(accountID, &prepared, time.Now().UTC())
	if err != nil {
		return nil, err
	}
	b.completeBlueskyLinkCard(ctx, accessToken, req.WorkspaceID, record)
	return record, nil
}

type blueskyRecordRef struct {
	URI string `json:"uri"`
	CID string `json:"cid"`
}

func (b *BlueskyAdapter) createPostRecord(ctx context.Context, accessToken, accountID string, req *PublishRequest, key string, record map[string]interface{}, gate *blueskyGate) (PublishResult, error) {
	payload := map[string]interface{}{
		"repo":       accountID,
		"collection": blueskyPostCollection,
		"rkey":       key,
		"record":     record,
	}
	created, err := blueskyDoBearerJSON[blueskyRecordRef](ctx, b, http.MethodPost, b.pdsURL+"/xrpc/com.atproto.repo.createRecord", accessToken, payload, "bluesky post")
	if err != nil {
		return pendingBlueskyPost(key), fmt.Errorf("posting to bluesky: %w", err)
	}
	return b.acceptPostRecord(ctx, accessToken, accountID, req, key, *created, gate)
}

// acceptPostRecord saves the live post before anything else can fail. The
// thread gate is a separate record, so its failure never concerns the post. The
// write stays pending until the gate has its answer, so a worker that stops in
// between sets it on resume instead of leaving replies open unnoticed.
func (b *BlueskyAdapter) acceptPostRecord(ctx context.Context, accessToken, accountID string, req *PublishRequest, key string, post blueskyRecordRef, gate *blueskyGate) (PublishResult, error) {
	if post.URI == "" || post.CID == "" {
		return pendingBlueskyPost(key), errors.New("bluesky did not identify the post")
	}
	externalID, err := json.Marshal(map[string]interface{}{
		"uri":   post.URI,
		"cid":   post.CID,
		"_root": getParentRoot(req.ReplyToID),
	})
	if err != nil {
		return pendingBlueskyPost(key), fmt.Errorf("encoding bluesky post id: %w", err)
	}
	result := AcceptedPublishResult(string(externalID))
	result.ProviderState = "create_record"
	result.ProviderReference = key
	if gate == nil {
		return result, req.Checkpoint(result)
	}
	live := pendingBlueskyPost(key)
	live.ExternalID = result.ExternalID
	if err := req.Checkpoint(live); err != nil {
		return result, err
	}
	if err := b.putThreadGate(ctx, accessToken, accountID, post.URI, gate); err != nil {
		slog.WarnContext(ctx, "Bluesky post is live without its reply limit", "error", err)
		result.RefusedParts = []PostPart{PartReplyLimit}
	}
	return result, nil
}

func pendingBlueskyPost(key string) PublishResult {
	return PublishResult{
		SubmissionState: PublishSubmissionPending, ProviderState: "create_record",
		ProviderReference: key, RetrySafety: PublishRetryReconcileOnly,
	}
}

const blueskyKeyAlphabet = "234567abcdefghijklmnopqrstuvwxyz"

var blueskyRecordKeyPattern = regexp.MustCompile(`^[234567a-j][2-7a-z]{12}$`)

// newBlueskyRecordKey returns an AT Protocol TID, the key format post records
// require: 53 bits of microseconds and 10 random bits in sortable base32.
func newBlueskyRecordKey(now time.Time) string {
	return blueskyRecordKey(now, rand.IntN(1<<10)) //nolint:gosec // A record key is public.
}

func blueskyRecordKey(at time.Time, clock int) string {
	value := uint64(max(at.UnixMicro(), 0))<<10 | uint64(clock)
	key := make([]byte, 13)
	for i := len(key) - 1; i >= 0; i-- {
		key[i] = blueskyKeyAlphabet[value&31]
		value >>= 5
	}
	return string(key)
}

// blueskyRecordTime is when a client made a record key, or zero.
func blueskyRecordTime(key string) time.Time {
	if !blueskyRecordKeyPattern.MatchString(key) {
		return time.Time{}
	}
	var value uint64
	for i := range len(key) {
		value = value<<5 | uint64(strings.IndexByte(blueskyKeyAlphabet, key[i]))
	}
	return time.UnixMicro(int64(value >> 10)).UTC()
}

func (b *BlueskyAdapter) Repost(ctx context.Context, accessToken, targetAccountID string, req RepostRequest) (RepostResult, error) {
	var source struct {
		URI string `json:"uri"`
		CID string `json:"cid"`
	}
	if err := json.Unmarshal([]byte(req.ExternalID), &source); err != nil || source.URI == "" || source.CID == "" {
		return RepostResult{}, fmt.Errorf("bluesky repost requires the source uri and cid")
	}
	payload := map[string]interface{}{
		"repo":       targetAccountID,
		"collection": "app.bsky.feed.repost",
		"record": map[string]interface{}{
			bskyRecordTypeField: "app.bsky.feed.repost",
			"subject": map[string]string{
				"uri": source.URI,
				"cid": source.CID,
			},
			"createdAt": time.Now().UTC().Format(time.RFC3339Nano),
		},
	}
	respBody, err := b.doJSON(ctx, http.MethodPost, b.pdsURL+"/xrpc/com.atproto.repo.createRecord", payload, map[string]string{
		headerAuthorization: bearerPrefix + accessToken,
	})
	if err != nil {
		return RepostResult{}, fmt.Errorf("reposting on bluesky: %w", err)
	}
	var result struct {
		URI string `json:"uri"`
		CID string `json:"cid"`
	}
	if err := json.Unmarshal(respBody, &result); err != nil {
		return RepostResult{}, fmt.Errorf("decoding bluesky repost: %w", err)
	}
	externalID, _ := json.Marshal(map[string]string{"uri": result.URI, "cid": result.CID})
	return RepostResult{ExternalID: string(externalID), ExternalURL: req.ExternalURL}, nil
}

func (b *BlueskyAdapter) Unrepost(ctx context.Context, accessToken, targetAccountID string, req UnrepostRequest) error {
	rkey := extractBlueskyRecordKey(req.RepostExternalID)
	if strings.TrimSpace(targetAccountID) == "" || rkey == "" {
		return fmt.Errorf("bluesky unrepost requires a target account and repost id")
	}
	_, err := b.doJSON(ctx, http.MethodPost, b.pdsURL+"/xrpc/com.atproto.repo.deleteRecord", map[string]any{
		"repo": targetAccountID, "collection": "app.bsky.feed.repost", "rkey": rkey,
	}, map[string]string{headerAuthorization: bearerPrefix + accessToken})
	if err == nil {
		return nil
	}
	var httpErr *HTTPError
	if errors.As(err, &httpErr) && httpErr.Code == "RecordNotFound" {
		return nil
	}
	return fmt.Errorf("unreposting on bluesky: %w", err)
}

func extractBlueskyRecordKey(externalID string) string {
	trimmed := strings.TrimSpace(externalID)
	if trimmed == "" {
		return ""
	}
	var record struct {
		URI string `json:"uri"`
	}
	if json.Unmarshal([]byte(trimmed), &record) == nil && record.URI != "" {
		trimmed = record.URI
	}
	parts := strings.Split(strings.TrimRight(trimmed, "/"), "/")
	return parts[len(parts)-1]
}

func (b *BlueskyAdapter) buildPostRecord(_ string, req *PublishRequest, createdAt time.Time) (map[string]interface{}, error) {
	if err := validateBlueskyText(req.Content); err != nil {
		return nil, err
	}
	record := map[string]interface{}{
		bskyRecordTypeField: "app.bsky.feed.post",
		jsonFieldText:       req.Content,
		"createdAt":         createdAt.UTC().Format(time.RFC3339Nano),
	}

	if facets := buildBlueskyFacets(req.Content, req.Settings); len(facets) > 0 {
		record["facets"] = facets
	}
	if labels := buildBlueskySelfLabels(req.Settings); len(labels) > 0 {
		record["labels"] = map[string]interface{}{
			bskyRecordTypeField: "com.atproto.label.defs#selfLabels",
			"values":            labels,
		}
	}
	if languages := separatedSettingValues(req.Settings, "languages"); len(languages) > 0 {
		record["langs"] = languages
	}
	if err := b.attachMediaToRecord(record, req); err != nil {
		return nil, err
	}
	if err := attachBlueskySettingsEmbed(record, req.Settings); err != nil {
		return nil, err
	}

	attachReplyToRecord(record, req.ReplyToID)
	return record, nil
}

func (b *BlueskyAdapter) resolveBlueskyComposerReferences(ctx context.Context, accessToken string, req *PublishRequest) error {
	if quoteURL := settingString(req.Settings, "quote_url"); quoteURL != "" {
		uri, cid, err := b.resolveBlueskyPostURL(ctx, accessToken, quoteURL)
		if err != nil {
			return err
		}
		req.Settings["quote_uri"] = uri
		req.Settings["quote_cid"] = cid
	}
	projection, err := posttext.ReadProjection(req.Content, "bluesky", "", req.Settings)
	if err != nil {
		return err
	}
	mentions := map[string]string{}
	for _, match := range blueskyMentionPattern.FindAllStringIndex(req.Content, -1) {
		if !posttext.LegacyMentionAllowed(projection, match[0], match[1]) {
			continue
		}
		handle := strings.ToLower(strings.TrimPrefix(strings.TrimSpace(req.Content[match[0]:match[1]]), "@"))
		if handle == "" {
			continue
		}
		if _, exists := mentions[handle]; exists {
			continue
		}
		did, err := b.resolveBlueskyHandle(ctx, accessToken, handle)
		if err != nil {
			return err
		}
		mentions[handle] = did
	}
	if len(mentions) > 0 {
		encoded, _ := json.Marshal(mentions)
		req.Settings["mention_dids"] = string(encoded)
	}
	return nil
}

func (b *BlueskyAdapter) resolveBlueskyPostURL(ctx context.Context, accessToken, raw string) (string, string, error) {
	parsed, err := url.Parse(raw)
	if err != nil || strings.ToLower(parsed.Hostname()) != "bsky.app" {
		return "", "", fmt.Errorf("bluesky quote_url must be a bsky.app post URL")
	}
	parts := strings.Split(strings.Trim(parsed.Path, "/"), "/")
	if len(parts) != 4 || parts[0] != "profile" || parts[2] != "post" {
		return "", "", fmt.Errorf("bluesky quote_url must be a bsky.app post URL")
	}
	did := parts[1]
	if !strings.HasPrefix(did, "did:") {
		did, err = b.resolveBlueskyHandle(ctx, accessToken, did)
		if err != nil {
			return "", "", err
		}
	}
	uri := "at://" + did + "/app.bsky.feed.post/" + parts[3]
	endpoint := b.pdsURL + "/xrpc/app.bsky.feed.getPosts?uris=" + url.QueryEscape(uri)
	response, err := b.doRequest(ctx, "GET", endpoint, nil, map[string]string{
		headerAuthorization: bearerPrefix + accessToken,
	})
	if err != nil {
		return "", "", fmt.Errorf("resolving bluesky quote post: %w", err)
	}
	var result struct {
		Posts []struct {
			URI string `json:"uri"`
			CID string `json:"cid"`
		} `json:"posts"`
	}
	if err := json.Unmarshal(response, &result); err != nil {
		return "", "", fmt.Errorf("decoding bluesky quote post: %w", err)
	}
	if len(result.Posts) == 0 || result.Posts[0].CID == "" {
		return "", "", fmt.Errorf("bluesky quote post was not found")
	}
	return result.Posts[0].URI, result.Posts[0].CID, nil
}

func (b *BlueskyAdapter) resolveBlueskyHandle(ctx context.Context, accessToken, handle string) (string, error) {
	endpoint := b.pdsURL + "/xrpc/com.atproto.identity.resolveHandle?handle=" + url.QueryEscape(handle)
	response, err := b.doRequest(ctx, "GET", endpoint, nil, map[string]string{
		headerAuthorization: bearerPrefix + accessToken,
	})
	if err != nil {
		return "", fmt.Errorf("resolving bluesky handle %s: %w", handle, err)
	}
	var result struct {
		DID string `json:"did"`
	}
	if err := json.Unmarshal(response, &result); err != nil {
		return "", fmt.Errorf("decoding bluesky handle %s: %w", handle, err)
	}
	if result.DID == "" {
		return "", fmt.Errorf("bluesky handle %s could not be resolved", handle)
	}
	return result.DID, nil
}

type blueskyGate struct {
	allow []map[string]string
}

// blueskyThreadGate reads who may reply. It returns nil when everyone may.
func blueskyThreadGate(settings map[string]interface{}) (*blueskyGate, error) {
	allow := func(rule string) *blueskyGate {
		return &blueskyGate{allow: []map[string]string{{bskyRecordTypeField: "app.bsky.feed.threadgate#" + rule}}}
	}
	switch gate := textutil.FirstNonEmpty(settingString(settings, "thread_gate"), settingString(settings, "reply_gate")); gate {
	case "", "everyone", "inherit":
		return nil, nil
	case "mentioned":
		return allow("mentionRule"), nil
	case "following":
		return allow("followingRule"), nil
	case "followers":
		return allow("followerRule"), nil
	case "nobody":
		return &blueskyGate{allow: []map[string]string{}}, nil
	default:
		return nil, fmt.Errorf("bluesky reply gate %q is not supported", gate)
	}
}

func (b *BlueskyAdapter) putThreadGate(ctx context.Context, accessToken, accountID, postURI string, gate *blueskyGate) error {
	if gate == nil {
		return nil
	}
	parts := strings.Split(postURI, "/")
	rkey := parts[len(parts)-1]
	payload := map[string]interface{}{
		"repo":       accountID,
		"collection": "app.bsky.feed.threadgate",
		"rkey":       rkey,
		"record": map[string]interface{}{
			bskyRecordTypeField: "app.bsky.feed.threadgate",
			"post":              postURI,
			"allow":             gate.allow,
			"createdAt":         time.Now().UTC().Format(time.RFC3339Nano),
		},
	}
	if _, err := b.doJSON(ctx, "POST", b.pdsURL+"/xrpc/com.atproto.repo.putRecord", payload, map[string]string{
		headerAuthorization: bearerPrefix + accessToken,
	}); err != nil {
		return fmt.Errorf("setting bluesky thread gate: %w", err)
	}
	return nil
}

func copyPlatformSettings(source map[string]interface{}) map[string]interface{} {
	copy := make(map[string]interface{}, len(source))
	for key, value := range source {
		copy[key] = value
	}
	return copy
}

var (
	// blueskyURLPattern runs a link to the first character a URL cannot hold
	// unencoded: RFC 3986's unreserved, reserved and "%" characters, less "*"
	// so Markdown-style emphasis around a link stays outside it.
	blueskyURLPattern     = regexp.MustCompile(`https?://[-A-Za-z0-9._~!$&'()+,;=:/?#\[\]@%]+`)
	blueskyMentionPattern = regexp.MustCompile(`@([A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?`)
	blueskyHandlePattern  = regexp.MustCompile(`(?i)^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$`)
	blueskyDIDPattern     = regexp.MustCompile(`^did:[a-z0-9]+:[A-Za-z0-9._:%-]+$`)
	// blueskyTagPattern follows TAG_REGEX in @atproto/api's rich-text
	// detection: a hashtag starts the text or follows whitespace, runs to the
	// next space or zero-width character, and holds at least one character
	// that is neither a digit nor punctuation. Group 1 is the hash sign and
	// group 2 the tag.
	blueskyTagPattern          = regexp.MustCompile(`(?:^|[\s\v\p{Z}\x{FEFF}])([#＃])([^` + blueskyTagBreaks + `]*[^\d\p{P}` + blueskyTagBreaks + `]+[^` + blueskyTagBreaks + `]*)`)
	blueskyTrailingPunctuation = regexp.MustCompile(`\p{P}+$`)
)

const (
	// blueskyTagBreaks ends a hashtag: JavaScript's \s plus the zero-width
	// characters @atproto/api excludes.
	blueskyTagBreaks = `\s\v\p{Z}\x{FEFF}\x{00AD}\x{2060}\x{200B}\x{200C}\x{200D}\x{20E2}`
	// blueskyMaxTagGraphemes and blueskyMaxTagBytes are the
	// app.bsky.richtext.facet#tag limits.
	blueskyMaxTagGraphemes = 64
	blueskyMaxTagBytes     = 640
)

const (
	blueskyPostGraphemeLimit = providerlimits.BlueskyPostMaxGraphemes
	blueskyPostByteLimit     = providerlimits.BlueskyPostMaxBytes
)

// validateBlueskyText enforces the post length the relay enforces: 300
// graphemes and 3000 UTF-8 bytes. Grapheme counting delegates to the shared
// server counter so delivery-side validation cannot drift from
// capability validation. The byte ceiling stays here as the explicit provider
// limit. It fails before any record is built so oversized text never reaches
// the PDS.
func validateBlueskyText(text string) error {
	if len(text) > blueskyPostByteLimit {
		return fmt.Errorf("bluesky post text exceeds %d bytes", blueskyPostByteLimit)
	}
	if graphemes := providerlimits.TextLength(providerBluesky, text); graphemes > blueskyPostGraphemeLimit {
		return fmt.Errorf("bluesky post text exceeds %d characters", blueskyPostGraphemeLimit)
	}
	return nil
}

type blueskyFacetCandidate struct {
	start int
	end   int
	facet map[string]interface{}
}

func buildBlueskyFacets(text string, settings map[string]interface{}) []map[string]interface{} {
	candidates := []blueskyFacetCandidate{}
	projection, err := posttext.ReadProjection(text, "bluesky", "", settings)
	if err != nil {
		return nil
	}
	if projection != nil {
		for _, span := range projection.Spans {
			candidates = append(candidates, blueskyFacetCandidate{start: span.Start, end: span.End, facet: blueskyFacet(span.Start, span.End, map[string]string{bskyRecordTypeField: "app.bsky.richtext.facet#mention", "did": span.Target.ID})})
		}
	}
	for _, match := range blueskyURLPattern.FindAllStringIndex(text, -1) {
		start, end := match[0], match[1]
		uri := strings.TrimRight(text[start:end], ".,;:!?\")']}")
		// A link needs a host: "https:///path" or a bare "https://" is not a
		// URI the post record accepts.
		if _, rest, _ := strings.Cut(uri, "://"); rest == "" || strings.IndexAny(rest, "/?#") == 0 {
			continue
		}
		end = start + len(uri)
		candidates = append(candidates, blueskyFacetCandidate{
			start: start,
			end:   end,
			facet: blueskyFacet(start, end, map[string]string{
				bskyRecordTypeField: "app.bsky.richtext.facet#link",
				"uri":               uri,
			}),
		})
	}

	for _, match := range blueskyTagPattern.FindAllStringSubmatchIndex(text, -1) {
		start := match[2]
		tag := blueskyTrailingPunctuation.ReplaceAllString(text[match[4]:match[5]], "")
		// "#" followed by U+FE0F is the keycap emoji, not a hashtag.
		if strings.HasPrefix(tag, "\uFE0F") || len(tag) > blueskyMaxTagBytes || uniseg.GraphemeClusterCount(tag) > blueskyMaxTagGraphemes {
			continue
		}
		end := match[4] + len(tag)
		candidates = append(candidates, blueskyFacetCandidate{
			start: start,
			end:   end,
			facet: blueskyFacet(start, end, map[string]string{
				bskyRecordTypeField: "app.bsky.richtext.facet#tag",
				"tag":               tag,
			}),
		})
	}

	mentionDIDs := blueskyMentionDIDs(settings)
	for _, match := range blueskyMentionPattern.FindAllStringIndex(text, -1) {
		start, end := match[0], match[1]
		if !posttext.LegacyMentionAllowed(projection, start, end) {
			continue
		}
		handle := strings.ToLower(strings.TrimPrefix(text[start:end], "@"))
		did := mentionDIDs[handle]
		if did == "" || !blueskyDIDPattern.MatchString(did) {
			continue
		}
		candidates = append(candidates, blueskyFacetCandidate{
			start: start,
			end:   end,
			facet: blueskyFacet(start, end, map[string]string{
				bskyRecordTypeField: "app.bsky.richtext.facet#mention",
				"did":               did,
			}),
		})
	}

	return nonOverlappingBlueskyFacets(candidates)
}

func nonOverlappingBlueskyFacets(candidates []blueskyFacetCandidate) []map[string]interface{} {
	// The relay rejects overlapping facets. Candidates arrive ordered by
	// kind (links, then tags, then mentions), so keep the first span that
	// claims a byte range and drop later overlaps.
	facets := []map[string]interface{}{}
	for _, candidate := range candidates {
		overlaps := false
		for _, kept := range facets {
			index := kept["index"].(map[string]int)
			if candidate.start < index["byteEnd"] && index["byteStart"] < candidate.end {
				overlaps = true
				break
			}
		}
		if !overlaps {
			facets = append(facets, candidate.facet)
		}
	}
	return facets
}

func blueskyFacet(byteStart, byteEnd int, feature map[string]string) map[string]interface{} {
	return map[string]interface{}{
		"index": map[string]int{
			"byteStart": byteStart,
			"byteEnd":   byteEnd,
		},
		"features": []map[string]string{feature},
	}
}

func blueskyMentionDIDs(settings map[string]interface{}) map[string]string {
	raw := settingString(settings, "mention_dids")
	if raw == "" {
		return nil
	}
	out := map[string]string{}
	var parsed map[string]string
	if err := json.Unmarshal([]byte(raw), &parsed); err == nil {
		for handle, did := range parsed {
			out[strings.ToLower(strings.TrimPrefix(strings.TrimSpace(handle), "@"))] = strings.TrimSpace(did)
		}
		return out
	}
	for _, line := range strings.FieldsFunc(raw, func(r rune) bool { return r == ',' || r == '\n' }) {
		parts := strings.SplitN(line, "=", 2)
		if len(parts) != 2 {
			continue
		}
		handle := strings.ToLower(strings.TrimPrefix(strings.TrimSpace(parts[0]), "@"))
		did := strings.TrimSpace(parts[1])
		if handle != "" && did != "" {
			out[handle] = did
		}
	}
	return out
}

func buildBlueskySelfLabels(settings map[string]interface{}) []map[string]string {
	raw := settingString(settings, "self_labels")
	if raw == "" {
		return nil
	}
	allowed := map[string]bool{
		"!no-unauthenticated": true,
		"porn":                true,
		"sexual":              true,
		"nudity":              true,
		"graphic-media":       true,
		"bot":                 true,
	}
	labels := []map[string]string{}
	for _, label := range strings.FieldsFunc(raw, func(r rune) bool { return r == ',' || r == '\n' }) {
		label = strings.ToLower(strings.TrimSpace(label))
		if allowed[label] {
			labels = append(labels, map[string]string{"val": label})
		}
	}
	return labels
}

func attachBlueskySettingsEmbed(record map[string]interface{}, settings map[string]interface{}) error {
	externalURL := textutil.FirstNonEmpty(settingString(settings, "link_url"), settingString(settings, "url"))
	quoteURI := settingString(settings, "quote_uri")
	quoteCID := settingString(settings, "quote_cid")
	if externalURL != "" && quoteURI != "" {
		return fmt.Errorf("bluesky posts cannot combine an external link card with a quote post")
	}

	mediaEmbed, hasMedia := record["embed"].(map[string]interface{})
	if externalURL != "" {
		if hasMedia {
			return fmt.Errorf("bluesky external link cards cannot be combined with media")
		}
		record["embed"] = map[string]interface{}{
			bskyRecordTypeField: "app.bsky.embed.external",
			"external": map[string]interface{}{
				"uri":         externalURL,
				"title":       settingString(settings, "link_title"),
				"description": settingString(settings, "link_description"),
			},
		}
		return nil
	}
	if quoteURI == "" && quoteCID == "" {
		return nil
	}
	if quoteURI == "" || quoteCID == "" {
		return fmt.Errorf("bluesky quote posts require both quote_uri and quote_cid")
	}
	recordEmbed := map[string]interface{}{
		bskyRecordTypeField: "app.bsky.embed.record",
		"record": map[string]interface{}{
			"uri": quoteURI,
			"cid": quoteCID,
		},
	}
	if hasMedia {
		record["embed"] = map[string]interface{}{
			bskyRecordTypeField: "app.bsky.embed.recordWithMedia",
			"record":            recordEmbed,
			"media":             mediaEmbed,
		}
		return nil
	}
	record["embed"] = recordEmbed
	return nil
}

type convertedMediaFile interface {
	Size() int64
	OpenReaderAt(offset int64) (io.ReadCloser, error)
	Close() error
}

const (
	blueskyGIFMaxDimension = 1280
	// Matches Bluesky's video duration limit in providerlimits.BlueskyVideoMaxDurationSeconds (10 minutes).
	blueskyGIFMaxDuration = providerlimits.BlueskyVideoMaxDurationSeconds * time.Second
	// Caps decoded GIF frame count during staging (e.g., 60s at 50 fps or 2 minutes
	// at 25 fps) so multi-thousand-frame GIFs are refused up front instead of
	// exhausting the 90-second transcode budget.
	blueskyGIFMaxFrames = 3000
	blueskyGIFTimeout   = 90 * time.Second
)

var blueskyGIFToMP4 = convertGIFToMP4

func isGIFMime(mimeType string) bool {
	return strings.EqualFold(strings.TrimSpace(mimeType), "image/gif")
}

// convertGIFToMP4 transcodes an animated GIF into a bounded silent
// H.264/yuv420p MP4 stored in a temporary file for streaming upload to
// Bluesky's video service, which renders animated GIFs via
// app.bsky.embed.video with presentation="gif" (app.bsky.embed.images flattens
// GIFs into a static frame).
func convertGIFToMP4(ctx context.Context, reader io.Reader) (convertedMediaFile, error) {
	const maxBytes = providerlimits.BlueskyVideoMaxBytes
	out, err := mediatools.TranscodeGIFToMP4(ctx, mediatools.GIFTranscodeRequest{
		Input:         reader,
		MaxInputBytes: maxBytes,
		MaxWidth:      blueskyGIFMaxDimension,
		MaxHeight:     blueskyGIFMaxDimension,
		MaxFrames:     blueskyGIFMaxFrames,
		MaxDuration:   blueskyGIFMaxDuration,
		Limits: mediatools.Limits{
			MaxPixels:      mediatools.DefaultGIFMaxPixels,
			MaxOutputBytes: maxBytes,
			Timeout:        blueskyGIFTimeout,
		},
	})
	if err != nil {
		return nil, formatBlueskyGIFError(err, maxBytes)
	}
	return out, nil
}

func formatBlueskyGIFError(err error, maxBytes int64) error {
	switch {
	case errors.Is(err, mediatools.ErrInputTooLarge):
		return fmt.Errorf("bluesky gif exceeds maximum size of %d bytes", maxBytes)
	case errors.Is(err, mediatools.ErrPixelsExceeded):
		return errors.New("bluesky gif dimensions exceed the 16-megapixel limit")
	case errors.Is(err, mediatools.ErrGIFTooManyFrames):
		return fmt.Errorf("bluesky gif exceeds the %d-frame limit", blueskyGIFMaxFrames)
	case errors.Is(err, mediatools.ErrGIFTooLong):
		return fmt.Errorf("bluesky gif exceeds the %d-minute maximum duration", providerlimits.BlueskyVideoMaxDurationSeconds/60)
	case errors.Is(err, mediatools.ErrOutputTooLarge):
		return fmt.Errorf("converted bluesky gif exceeds maximum video size of %d bytes", maxBytes)
	case errors.Is(err, context.DeadlineExceeded):
		return errors.New("converting gif for bluesky timed out; try a shorter or smaller gif")
	default:
		return fmt.Errorf("converting gif for bluesky: %w", err)
	}
}

func (b *BlueskyAdapter) attachMediaToRecord(record map[string]interface{}, req *PublishRequest) error {
	if len(req.PlatformMediaIDs) == 0 {
		return nil
	}
	if err := validateBlueskyRecordMedia(req); err != nil {
		return err
	}

	if len(req.Media) > 0 && isGIFMime(req.Media[0].MimeType) {
		if len(req.PlatformMediaIDs) > 1 || len(req.Media) > 1 {
			return fmt.Errorf("bluesky supports only one gif per post")
		}
		return b.attachVideoToRecord(record, req, "gif")
	}

	isVideo := len(req.Media) > 0 && isVideoMime(req.Media[0].MimeType)
	if isVideo {
		return b.attachVideoToRecord(record, req, "")
	}
	return b.attachImagesToRecord(record, req)
}

// validateBlueskyRecordMedia is a provider-adapter invariant, not a
// resurrection of the removed global media-validator registration system.
// Publisher preflight enforces these rules earlier, before any blob upload.
func validateBlueskyRecordMedia(req *PublishRequest) error {
	count := len(req.PlatformMediaIDs)
	if count > providerlimits.BlueskyImageMaxCount {
		return fmt.Errorf("bluesky supports up to %d images per post", providerlimits.BlueskyImageMaxCount)
	}
	if len(req.Media) == 0 {
		// Existing legacy call sites may construct an images record without
		// attaching dimensions; gallery records still require aspect ratios.
		return nil
	}
	if len(req.Media) != count {
		return fmt.Errorf("bluesky media metadata count does not match uploaded blobs")
	}
	for i, item := range req.Media {
		mimeType := strings.ToLower(strings.TrimSpace(strings.SplitN(item.MimeType, ";", 2)[0]))
		switch mimeType {
		case "video/mp4", "image/gif":
			if err := validateBlueskyExclusiveMedia(mimeType, item.Size, count); err != nil {
				return err
			}
		case "image/jpeg", "image/png", "image/webp":
			if count > providerlimits.BlueskyLegacyImageMaxCount && item.Size > providerlimits.BlueskyImageMaxBytes {
				return fmt.Errorf("bluesky gallery image %d exceeds the supported size limit", i+1)
			}
		default:
			return fmt.Errorf("bluesky attachment %d must be JPEG, PNG, WebP, a single GIF, or a single MP4 video", i+1)
		}
	}
	return nil
}

// validateBlueskyExclusiveMedia checks a video or GIF, which Bluesky publishes
// as one app.bsky.embed.video and never mixes with other attachments.
func validateBlueskyExclusiveMedia(mimeType string, size int64, count int) error {
	kind := "video"
	if mimeType == "image/gif" {
		kind = "gif"
		if count != 1 {
			return fmt.Errorf("bluesky supports only one gif per post and cannot mix it with other attachments")
		}
	}
	if count != 1 {
		return fmt.Errorf("bluesky does not support mixing video with other attachments")
	}
	if size > providerlimits.BlueskyVideoMaxBytes {
		return fmt.Errorf("bluesky %s exceeds the supported size limit", kind)
	}
	return nil
}

func (b *BlueskyAdapter) attachVideoToRecord(record map[string]interface{}, req *PublishRequest, presentation string) error {
	var blob map[string]interface{}
	if err := json.Unmarshal([]byte(req.PlatformMediaIDs[0]), &blob); err != nil {
		return fmt.Errorf("decoding bluesky video blob: %w", err)
	}
	altText := ""
	if len(req.MediaAltTexts) > 0 {
		altText = req.MediaAltTexts[0]
	}
	embed := map[string]interface{}{
		bskyRecordTypeField: "app.bsky.embed.video",
		jsonFieldVideo:      blob,
		"alt":               altText,
	}
	if presentation != "" {
		embed["presentation"] = presentation
	}
	if ratio := blueskyMediaAspectRatio(req.Media, 0); ratio != nil {
		embed["aspectRatio"] = ratio
	}
	record["embed"] = embed
	return nil
}

func (b *BlueskyAdapter) attachImagesToRecord(record map[string]interface{}, req *PublishRequest) error {
	if len(req.PlatformMediaIDs) > providerlimits.BlueskyImageMaxCount {
		return fmt.Errorf("bluesky supports up to %d images per post", providerlimits.BlueskyImageMaxCount)
	}

	gallery := len(req.PlatformMediaIDs) > providerlimits.BlueskyLegacyImageMaxCount
	images := make([]map[string]interface{}, 0, len(req.PlatformMediaIDs))
	for i, blobJSON := range req.PlatformMediaIDs {
		var blob map[string]interface{}
		if err := json.Unmarshal([]byte(blobJSON), &blob); err != nil {
			return fmt.Errorf("decoding bluesky blob: %w", err)
		}
		altText := ""
		if i < len(req.MediaAltTexts) {
			altText = req.MediaAltTexts[i]
		}
		image := map[string]interface{}{
			"alt":   altText,
			"image": blob,
		}
		ratio := blueskyMediaAspectRatio(req.Media, i)
		if gallery {
			// The gallery image Lexicon requires an aspect ratio for every item.
			if ratio == nil {
				return fmt.Errorf("bluesky gallery image %d requires dimensions", i+1)
			}
			image[bskyRecordTypeField] = "app.bsky.embed.gallery#image"
			image["aspectRatio"] = ratio
		} else if ratio != nil {
			image["aspectRatio"] = ratio
		}
		images = append(images, image)
	}

	if len(images) == 0 {
		return nil
	}
	if gallery {
		record["embed"] = map[string]interface{}{
			bskyRecordTypeField: "app.bsky.embed.gallery",
			"items":             images,
		}
	} else {
		record["embed"] = map[string]interface{}{
			bskyRecordTypeField: "app.bsky.embed.images",
			"images":            images,
		}
	}
	return nil
}

func blueskyMediaAspectRatio(media []MediaItem, index int) map[string]int {
	if index >= len(media) || media[index].Width <= 0 || media[index].Height <= 0 {
		return nil
	}
	return map[string]int{"width": media[index].Width, "height": media[index].Height}
}

func attachReplyToRecord(record map[string]interface{}, replyToID string) {
	if replyToID == "" {
		return
	}

	var parentRef map[string]interface{}
	if err := json.Unmarshal([]byte(replyToID), &parentRef); err != nil {
		return
	}

	rootRef := parentRef
	if rootRef["_root"] != nil {
		if rootMap, ok := rootRef["_root"].(map[string]interface{}); ok {
			rootRef = rootMap
		}
	}

	delete(parentRef, "_root")

	record["reply"] = map[string]interface{}{
		"root":   rootRef,
		"parent": parentRef,
	}
}

func getParentRoot(replyToID string) interface{} {
	if replyToID == "" {
		return nil
	}
	var parent map[string]interface{}
	if err := json.Unmarshal([]byte(replyToID), &parent); err != nil {
		return nil
	}
	if parent["_root"] != nil {
		return parent["_root"]
	}
	return parent
}

type blueskySession struct {
	Did            string `json:"did"`
	Handle         string `json:"handle"`
	EmailConfirmed *bool  `json:"emailConfirmed"`
}

func blueskyEmailCapabilityState(confirmed *bool) map[string]string {
	if confirmed == nil {
		return map[string]string{"bluesky_email_confirmation": "unknown"}
	}
	state := "unconfirmed"
	if *confirmed {
		state = "confirmed"
	}
	return map[string]string{"bluesky_email_confirmation": state}
}
func blueskyUnconfirmedEmailError() error {
	return &HTTPError{StatusCode: http.StatusForbidden, Code: "bluesky:unconfirmed_email"}
}
func normalizeBlueskyVideoError(err error) error {
	var providerErr *HTTPError
	if errors.As(err, &providerErr) && providerErr.Code == "unconfirmed_email" {
		return blueskyUnconfirmedEmailError()
	}
	return err
}
func (b *BlueskyAdapter) AccountCapabilityKeyInput(input AccountCapabilityInput) string {
	return strings.Join([]string{input.OutputProfile, input.Intent, input.MediaShape}, "\x1f")
}

func (b *BlueskyAdapter) ResolveAccountPublishingCapabilities(ctx context.Context, token string, input AccountCapabilityInput) (AccountCapabilityResult, error) {
	result := AccountCapabilityResult{Revision: "bluesky-video-email-v1"}
	if !strings.Contains(input.MediaShape, "video") && input.Intent != "short_video" && input.OutputProfile != "bluesky.video" {
		return result, nil
	}
	session, err := blueskyDoBearerJSON[blueskySession](ctx, b, http.MethodGet, b.pdsURL+"/xrpc/com.atproto.server.getSession", token, nil, "bluesky session")
	if err != nil {
		return result, err
	}
	result.State = blueskyEmailCapabilityState(session.EmailConfirmed)
	if session.EmailConfirmed != nil && !*session.EmailConfirmed {
		result.UnavailableReason = "Verify your email in Bluesky before publishing videos. Text and image posts remain available."
	}
	return result, nil
}

func (b *BlueskyAdapter) checkVideoEmail(ctx context.Context, accessToken string) error {
	session, err := blueskyDoBearerJSON[blueskySession](ctx, b, http.MethodGet, b.pdsURL+"/xrpc/com.atproto.server.getSession", accessToken, nil, "bluesky session")
	if err != nil {
		return err
	}
	if session.EmailConfirmed != nil && !*session.EmailConfirmed {
		return blueskyUnconfirmedEmailError()
	}
	return nil
}
