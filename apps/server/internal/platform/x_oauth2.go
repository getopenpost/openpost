package platform

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"strings"
)

// X OAuth 2.0 support. OAuth 1.0a cannot be enabled on X apps created on or
// after December 1, 2026 and retires for existing apps on January 31, 2027.
// When an OAuth 2.0 client is configured, new connections use Authorization
// Code with PKCE and existing OAuth 1.0a grants are exchanged for OAuth 2.0
// tokens on their next use, without user consent.
//
// Stored X credentials keep their adapter-specific encoding: OAuth 1.0a grants
// are "token|secret" (token type "OAuth1"), OAuth 2.0 grants are the plain
// access token (token type "bearer"). X OAuth 2.0 tokens are base64 text and
// never contain "|", so the encoding alone selects the request signer.

const (
	xDefaultOAuth2APIBaseURL   = "https://api.x.com"
	xDefaultOAuth2AuthorizeURL = "https://x.com/i/oauth2/authorize"
	// XOAuth2Scopes covers profile reads, posting, reposts, media upload,
	// liking comments and refresh tokens. Repost and unrepost need only
	// tweet.write.
	XOAuth2Scopes    = "tweet.read tweet.write users.read media.write like.write offline.access"
	XOAuth2TokenType = "bearer"
	XOAuth1TokenType = "OAuth1"

	xOAuth1TokenExchangeGrant = "urn:ietf:params:oauth:grant-type:token-exchange"
	xOAuth1SubjectTokenType   = "urn:x:params:oauth:token-type:oauth1_token"
)

// ErrXReconnectRequired reports that X rejected the grant (invalid_grant) and
// the account must be connected again.
var ErrXReconnectRequired = errors.New("x authorization must be reconnected")

// SetOAuth2Client enables OAuth 2.0 for new X connections, refresh, and the
// OAuth 1.0a to OAuth 2.0 token exchange. It is configured at startup.
func (x *XAdapter) SetOAuth2Client(clientID, clientSecret string) {
	x.oauth2ClientID = strings.TrimSpace(clientID)
	x.oauth2ClientSecret = strings.TrimSpace(clientSecret)
}

// OAuth2Enabled reports whether an X OAuth 2.0 client is configured.
func (x *XAdapter) OAuth2Enabled() bool { return x.oauth2ClientID != "" }

// NewXOAuth2CodeVerifier returns a random PKCE code verifier.
func NewXOAuth2CodeVerifier() (string, error) {
	var raw [32]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(raw[:]), nil
}

// OAuth2AuthorizationURL builds the PKCE (S256) authorization URL. The caller
// persists the verifier, bound to state, until the callback.
func (x *XAdapter) OAuth2AuthorizationURL(state, codeVerifier string) string {
	digest := sha256.Sum256([]byte(codeVerifier))
	query := url.Values{
		"response_type":         {"code"},
		"client_id":             {x.oauth2ClientID},
		"redirect_uri":          {x.redirectURI},
		"scope":                 {XOAuth2Scopes},
		"state":                 {state},
		"code_challenge":        {base64.RawURLEncoding.EncodeToString(digest[:])},
		"code_challenge_method": {"S256"},
	}
	authorizeURL := x.oauth2AuthorizeURL
	if authorizeURL == "" {
		authorizeURL = xDefaultOAuth2AuthorizeURL
	}
	return authorizeURL + "?" + query.Encode()
}

func (x *XAdapter) exchangeOAuth2Code(ctx context.Context, code, codeVerifier string) (*TokenResult, error) {
	if !x.OAuth2Enabled() {
		return nil, fmt.Errorf("x oauth2 client is not configured")
	}
	if strings.TrimSpace(code) == "" || strings.TrimSpace(codeVerifier) == "" {
		return nil, fmt.Errorf("missing code or code verifier for X token exchange")
	}
	return x.oauth2TokenRequest(ctx, url.Values{
		"grant_type":    {"authorization_code"},
		"code":          {code},
		"redirect_uri":  {x.redirectURI},
		"code_verifier": {codeVerifier},
	})
}

func (x *XAdapter) RefreshCapability() RefreshCapability {
	if !x.OAuth2Enabled() {
		return x.BaseAdapter.RefreshCapability()
	}
	return RefreshCapability{Supported: true, CredentialSource: RefreshCredentialRefreshToken}
}

// RefreshToken rotates an OAuth 2.0 grant. X refresh tokens are single use;
// the token manager serializes refreshes per grant and persists the new one.
func (x *XAdapter) RefreshToken(ctx context.Context, input RefreshTokenInput) (*TokenResult, error) {
	if !x.OAuth2Enabled() {
		return nil, fmt.Errorf("x oauth1 tokens do not support refresh")
	}
	if strings.TrimSpace(input.RefreshToken) == "" {
		return nil, fmt.Errorf("x refresh requires an OAuth 2.0 refresh token")
	}
	return x.oauth2TokenRequest(ctx, url.Values{
		"grant_type":    {"refresh_token"},
		"refresh_token": {input.RefreshToken},
	})
}

// NeedsCredentialUpgrade reports whether a stored OAuth 1.0a credential should
// be exchanged for OAuth 2.0 tokens.
func (x *XAdapter) NeedsCredentialUpgrade(accessToken string) bool {
	return x.OAuth2Enabled() && !isXBearerToken(accessToken)
}

// UpgradeCredential exchanges an OAuth 1.0a access token for OAuth 2.0 tokens
// of the same X app. It needs no user consent. ErrXReconnectRequired means the
// account must reconnect; 429 and 5xx responses are transient HTTPErrors.
func (x *XAdapter) UpgradeCredential(ctx context.Context, accessToken string) (*TokenResult, error) {
	if !x.OAuth2Enabled() {
		return nil, fmt.Errorf("x oauth2 client is not configured")
	}
	token, secret, err := splitXCombinedToken(accessToken)
	if err != nil {
		return nil, err
	}
	return x.oauth2TokenRequest(ctx, url.Values{
		"grant_type":         {xOAuth1TokenExchangeGrant},
		"subject_token":      {token},
		"subject_token_type": {xOAuth1SubjectTokenType},
		"oauth_token_secret": {secret},
		"scope":              {XOAuth2Scopes},
	})
}

// RevokeAuthorization revokes OAuth 2.0 tokens on disconnect, best effort.
// OAuth 1.0a credentials have no revoke endpoint here and are left alone.
func (x *XAdapter) RevokeAuthorization(ctx context.Context, accessToken string) error {
	if !x.OAuth2Enabled() || !isXBearerToken(accessToken) || strings.TrimSpace(accessToken) == "" {
		return nil
	}
	form := url.Values{"token": {accessToken}, "token_type_hint": {"access_token"}}
	if _, err := x.oauth2ClientRequest(ctx, "/2/oauth2/revoke", form); err != nil {
		log.Printf("[X OAuth] token revoke failed: %v", err)
	}
	return nil
}

func (x *XAdapter) oauth2TokenRequest(ctx context.Context, form url.Values) (*TokenResult, error) {
	body, err := x.oauth2ClientRequest(ctx, "/2/oauth2/token", form)
	if err != nil {
		var httpErr *HTTPError
		if errors.As(err, &httpErr) && httpErr.Code == "invalid_grant" {
			return nil, fmt.Errorf("%w: %w", ErrXReconnectRequired, err)
		}
		return nil, fmt.Errorf("x oauth2 token request: %w", err)
	}
	var token struct {
		AccessToken  string `json:"access_token"`
		RefreshToken string `json:"refresh_token"`
		ExpiresIn    int    `json:"expires_in"`
		Scope        string `json:"scope"`
	}
	if err := json.Unmarshal(body, &token); err != nil {
		return nil, fmt.Errorf("decoding X oauth2 token response: %w", err)
	}
	if token.AccessToken == "" {
		return nil, fmt.Errorf("x oauth2 token response did not include an access token")
	}
	if !isXBearerToken(token.AccessToken) {
		return nil, fmt.Errorf("x oauth2 access token has an unexpected format")
	}
	return &TokenResult{
		AccessToken:  token.AccessToken,
		RefreshToken: token.RefreshToken,
		ExpiresIn:    token.ExpiresIn,
		TokenType:    XOAuth2TokenType,
		Extra:        map[string]string{"scope": token.Scope},
	}, nil
}

// oauth2ClientRequest authenticates confidential clients with HTTP Basic and
// sends client_id in the body for public clients.
func (x *XAdapter) oauth2ClientRequest(ctx context.Context, path string, form url.Values) ([]byte, error) {
	headers := map[string]string{headerContentType: contentTypeForm}
	if x.oauth2ClientSecret != "" {
		credentials := x.oauth2ClientID + ":" + x.oauth2ClientSecret
		headers[headerAuthorization] = "Basic " + base64.StdEncoding.EncodeToString([]byte(credentials))
	} else {
		form.Set("client_id", x.oauth2ClientID)
	}
	return x.doHTTPRequest(ctx, http.MethodPost, x.oauth2URL(path), strings.NewReader(form.Encode()), headers, nil)
}

func (x *XAdapter) oauth2URL(path string) string {
	baseURL := strings.TrimRight(strings.TrimSpace(x.oauth2APIBaseURL), "/")
	if baseURL == "" {
		baseURL = xDefaultOAuth2APIBaseURL
	}
	return baseURL + "/" + strings.TrimLeft(path, "/")
}

// isXBearerToken reports whether a stored X credential is an OAuth 2.0 access
// token rather than the "token|secret" OAuth 1.0a encoding.
func isXBearerToken(token string) bool {
	return token != "" && !strings.Contains(token, "|")
}

func (x *XAdapter) doBearerRequest(ctx context.Context, accessToken, method, requestURL string, body io.Reader, headers map[string]string, observe func(int, http.Header) error) ([]byte, error) {
	merged := make(map[string]string, len(headers)+1)
	for key, value := range headers {
		merged[key] = value
	}
	merged[headerAuthorization] = "Bearer " + accessToken
	return x.doHTTPRequest(ctx, method, requestURL, body, merged, observe)
}

func (x *XAdapter) doHTTPRequest(ctx context.Context, method, requestURL string, body io.Reader, headers map[string]string, observe func(int, http.Header) error) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, method, requestURL, body)
	if err != nil {
		return nil, fmt.Errorf("creating request: %w", err)
	}
	if media, ok := body.(*mediaBody); ok {
		req.ContentLength, req.GetBody = media.size, media.reopen
	}
	for key, value := range headers {
		req.Header.Set(key, value)
	}
	base := x.httpClient
	if base == nil {
		base = httpClient
	}
	if strings.HasPrefix(req.Header.Get(headerContentType), "multipart/") {
		base = mediaHTTPClient(base)
	}
	client := *base
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("request failed: %w", sanitizeTransportError(err))
	}
	defer resp.Body.Close()
	if observe != nil {
		if err := observe(resp.StatusCode, resp.Header); err != nil {
			return nil, err
		}
	}
	return x.readResponse(resp)
}

func (x *XAdapter) readResponse(resp *http.Response) ([]byte, error) {
	// X API responses are small JSON payloads. Bound the read with the
	// shared 16 MB cap.
	respBody, err := readProviderBody(resp)
	if err != nil {
		if isResponseTooLarge(err) {
			return nil, err
		}
		return nil, fmt.Errorf("reading response: %w", err)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		providerErr := NewHTTPError(resp.StatusCode, resp.Header, respBody)
		if resp.StatusCode == http.StatusPaymentRequired {
			var typed *HTTPError
			if errors.As(providerErr, &typed) {
				typed.Code = "x:credits_depleted"
			}
			if x.creditUsed != nil {
				x.creditUsed()
			}
		}
		return nil, providerErr
	}
	return respBody, nil
}
