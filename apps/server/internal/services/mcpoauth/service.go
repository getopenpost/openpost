package mcpoauth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/netguard"
	"github.com/openpost/backend/internal/services/apitokens"
	"github.com/openpost/backend/internal/services/credentialguard"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/weblink"
	"github.com/uptrace/bun"
)

const (
	AuthorizationCodeLifetime = 10 * time.Minute
	CodeChallengeMethodS256   = "S256"
	MaxClientMetadataBytes    = 128 * 1024
)

var (
	ErrInvalidRequest      = errors.New("invalid oauth request")
	ErrInvalidClient       = errors.New("invalid oauth client")
	ErrInvalidGrant        = errors.New("invalid oauth grant")
	ErrUnsupportedGrant    = errors.New("unsupported oauth grant")
	ErrUnsupportedPKCE     = errors.New("unsupported pkce method")
	ErrUnsupportedScope    = errors.New("unsupported oauth scope")
	ErrUnsupportedResource = errors.New("unsupported oauth resource")
	ErrWorkspaceNotAllowed = errors.New("workspace not accessible")
)

var clientMetadataURLPolicy = netguard.URLPolicy{
	Label:            "oauth client metadata URL",
	AllowedSchemes:   []string{"https"},
	AllowCustomPorts: true,
}

type Service struct {
	db         *bun.DB
	tokens     *apitokens.Service
	httpClient *http.Client
	now        func() time.Time
}

type AuthorizationRequest struct {
	Actor               workspaceaccess.ActorFacts
	UserID              string
	WorkspaceID         string
	ResponseType        string
	ClientID            string
	RedirectURI         string
	Scope               string
	State               string
	CodeChallenge       string
	CodeChallengeMethod string
	Resource            string
	ExpectedResource    string
	OrganizationID      string
	IdentityProviderID  string
	AssuredAt           time.Time
	TokenExpiresAt      time.Time
}

type AuthorizationResult struct {
	RedirectURL weblink.Target
	Code        string
}

type TokenRequest struct {
	GrantType        string
	Code             string
	RedirectURI      string
	ClientID         string
	CodeVerifier     string
	Resource         string
	ExpectedResource string
}

type TokenResult struct {
	AccessToken string
	TokenPrefix string
	Scope       string
	ExpiresIn   int
	Resource    string
}

type clientMetadata struct {
	ClientName              string   `json:"client_name"`
	RedirectURIs            []string `json:"redirect_uris"`
	TokenEndpointAuthMethod string   `json:"token_endpoint_auth_method"`
	GrantTypes              []string `json:"grant_types"`
	ResponseTypes           []string `json:"response_types"`
	Scope                   string   `json:"scope"`
}

func NewService(db *bun.DB, tokens *apitokens.Service) *Service {
	return &Service{
		db:         db,
		tokens:     tokens,
		httpClient: netguard.NewHTTPClient(5*time.Second, clientMetadataURLPolicy),
		now: func() time.Time {
			return time.Now().UTC()
		},
	}
}

func (s *Service) SetHTTPClient(client *http.Client) {
	if client != nil {
		s.httpClient = client
	}
}

func (s *Service) CreateAuthorizationCode(ctx context.Context, input AuthorizationRequest) (*AuthorizationResult, error) {
	if strings.TrimSpace(input.ResponseType) != "code" {
		return nil, ErrInvalidRequest
	}
	if strings.TrimSpace(input.UserID) == "" {
		return nil, ErrInvalidRequest
	}
	workspaceID, err := s.normalizeWorkspaceScope(ctx, input.Actor, input.UserID, input.WorkspaceID)
	if err != nil {
		return nil, err
	}
	scope, err := normalizeScope(input.Scope)
	if err != nil {
		return nil, err
	}
	responseScope, err := normalizeResponseScope(input.Scope)
	if err != nil {
		return nil, err
	}
	resource, err := normalizeResource(input.Resource, input.ExpectedResource)
	if err != nil {
		return nil, err
	}
	if err := validatePKCE(input.CodeChallenge, input.CodeChallengeMethod); err != nil {
		return nil, err
	}
	redirectURI, err := validateRedirectURI(input.RedirectURI)
	if err != nil {
		return nil, err
	}
	clientName, err := s.resolveClient(ctx, input.ClientID, redirectURI.String(), scope)
	if err != nil {
		return nil, err
	}

	code, codeHash, err := generateSecretHash()
	if err != nil {
		return nil, err
	}
	model := &models.MCPOAuthCode{
		ID:          uuid.NewString(),
		CodeHash:    codeHash,
		UserID:      strings.TrimSpace(input.UserID),
		ClientID:    strings.TrimSpace(input.ClientID),
		ClientName:  clientName,
		RedirectURI: redirectURI.String(),
		// Preserve the requested supported scope set for the OAuth response.
		// The exchange normalizes it back to one server-side token scope.
		Scope:               responseScope,
		WorkspaceID:         workspaceID,
		OrganizationID:      strings.TrimSpace(input.OrganizationID),
		IdentityProviderID:  strings.TrimSpace(input.IdentityProviderID),
		AssuredAt:           input.AssuredAt,
		TokenExpiresAt:      input.TokenExpiresAt,
		Resource:            resource,
		CodeChallenge:       strings.TrimSpace(input.CodeChallenge),
		CodeChallengeMethod: CodeChallengeMethodS256,
		ExpiresAt:           s.now().Add(AuthorizationCodeLifetime),
		CreatedAt:           s.now(),
	}
	err = s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if err := credentialguard.HoldLogin(ctx, tx, model.UserID, input.Actor.SessionID); err != nil {
			return err
		}
		_, err := tx.NewInsert().Model(model).Exec(ctx)
		return err
	})
	if err != nil {
		return nil, err
	}

	target, err := buildRedirect(redirectURI, map[string]string{
		"code":  code,
		"state": input.State,
		"iss":   issuerFromResource(resource),
	})
	if err != nil {
		return nil, err
	}
	return &AuthorizationResult{RedirectURL: target, Code: code}, nil
}

func (s *Service) DenyRedirect(ctx context.Context, input AuthorizationRequest) (*AuthorizationResult, error) {
	redirectURI, err := validateRedirectURI(input.RedirectURI)
	if err != nil {
		return nil, err
	}
	scope, err := normalizeScope(input.Scope)
	if err != nil {
		return nil, err
	}
	if _, err := normalizeResource(input.Resource, input.ExpectedResource); err != nil {
		return nil, err
	}
	if _, err := s.resolveClient(ctx, input.ClientID, redirectURI.String(), scope); err != nil {
		return nil, err
	}
	target, err := buildRedirect(redirectURI, map[string]string{
		"error":             "access_denied",
		"error_description": "The user denied the OpenPost MCP connection.",
		"state":             input.State,
	})
	if err != nil {
		return nil, err
	}
	return &AuthorizationResult{RedirectURL: target}, nil
}

func (s *Service) ExchangeCode(ctx context.Context, input TokenRequest) (*TokenResult, error) {
	if strings.TrimSpace(input.GrantType) != "authorization_code" {
		return nil, ErrUnsupportedGrant
	}
	if strings.TrimSpace(input.CodeVerifier) == "" {
		return nil, ErrInvalidRequest
	}
	redirectURI, err := validateRedirectURI(input.RedirectURI)
	if err != nil {
		return nil, ErrInvalidGrant
	}

	var result *TokenResult
	err = s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		code, err := s.lockExchangeCode(ctx, tx, input, redirectURI.String())
		if err != nil {
			return err
		}
		now := s.now()
		if _, err := tx.NewUpdate().Model(code).Set("consumed_at = ?", now).WherePK().Exec(ctx); err != nil {
			return err
		}
		result, err = s.issueApprovedToken(ctx, tx, code, now)
		// A refused approval is spent. A storage error rolls back both writes.
		if errors.Is(err, ErrInvalidGrant) || errors.Is(err, apitokens.ErrInvalidExpiry) {
			return nil
		}
		return err
	})
	if err != nil {
		return nil, err
	}
	if result == nil {
		return nil, ErrInvalidGrant
	}
	return result, nil
}

func (s *Service) issueApprovedToken(ctx context.Context, tx bun.Tx, code *models.MCPOAuthCode, now time.Time) (*TokenResult, error) {
	expiresAt := code.TokenExpiresAt
	if expiresAt.IsZero() {
		expiresAt = now.Add(apitokens.DefaultExpiration)
	}
	grantedScope, err := normalizeScope(code.Scope)
	if err != nil {
		return nil, ErrInvalidGrant
	}
	approval := workspaceaccess.TokenApproval(code.UserID, code.WorkspaceID, code.OrganizationID, code.IdentityProviderID, code.AssuredAt)
	allowed, err := workspaceaccess.NewAuthorizer(tx).AuthorizeTokenGrant(ctx, approval, now, expiresAt)
	if err != nil {
		return nil, err
	}
	if !allowed {
		return nil, ErrInvalidGrant
	}
	generated, err := s.tokens.GenerateTokenWithOptionsInTx(ctx, tx, code.UserID, tokenName(*code), grantedScope, apitokens.GenerateOptions{
		ExpiresAt:          &expiresAt,
		WorkspaceID:        code.WorkspaceID,
		OrganizationID:     code.OrganizationID,
		IdentityProviderID: code.IdentityProviderID,
		AssuredAt:          code.AssuredAt,
		Audience:           code.Resource,
		ClientID:           code.ClientID,
	})
	if err != nil {
		return nil, err
	}
	return &TokenResult{
		AccessToken: generated.Token,
		TokenPrefix: generated.Model.TokenPrefix,
		Scope:       code.Scope,
		ExpiresIn:   int(expiresAt.Sub(now).Seconds()),
		Resource:    code.Resource,
	}, nil
}

func (s *Service) lockExchangeCode(ctx context.Context, tx bun.Tx, input TokenRequest, redirectURI string) (*models.MCPOAuthCode, error) {
	// Hold the person first, as ending their access does, then read the code.
	codeHash := hashSecret(strings.TrimSpace(input.Code))
	var userID string
	err := tx.NewSelect().Model((*models.MCPOAuthCode)(nil)).Column("user_id").Where("code_hash = ?", codeHash).Scan(ctx, &userID)
	if err == nil {
		_, err = credentialguard.HoldUser(ctx, tx, userID)
	}
	var code models.MCPOAuthCode
	if err == nil {
		err = tx.NewSelect().Model(&code).Where("code_hash = ? AND consumed_at IS NULL", codeHash).For("UPDATE").Scan(ctx)
	}
	if errors.Is(err, sql.ErrNoRows) || errors.Is(err, credentialguard.ErrAccessEnded) {
		return nil, ErrInvalidGrant
	}
	if err != nil {
		return nil, err
	}
	if !code.ExpiresAt.After(s.now()) {
		return nil, ErrInvalidGrant
	}
	if code.ClientID != strings.TrimSpace(input.ClientID) || code.RedirectURI != redirectURI {
		return nil, ErrInvalidGrant
	}
	if err := validateExchangeResource(input, code.Resource); err != nil {
		return nil, err
	}
	if err := validateCodeVerifier(code.CodeChallenge, input.CodeVerifier); err != nil {
		return nil, err
	}
	return &code, nil
}

func (s *Service) normalizeWorkspaceScope(ctx context.Context, actor workspaceaccess.ActorFacts, userID, workspaceID string) (string, error) {
	workspaceID = strings.TrimSpace(workspaceID)
	if workspaceID == "" {
		return "", nil
	}
	if actor.UserID == "" || strings.TrimSpace(actor.UserID) != strings.TrimSpace(userID) {
		return "", ErrWorkspaceNotAllowed
	}
	decision, err := workspaceaccess.NewAuthorizer(s.db).Authorize(ctx, workspaceID, actor, workspaceaccess.LevelRead)
	if err != nil {
		return "", err
	}
	if !decision.Allowed {
		return "", ErrWorkspaceNotAllowed
	}
	return workspaceID, nil
}

func (s *Service) resolveClient(ctx context.Context, clientID, redirectURI, scope string) (string, error) {
	clientID = strings.TrimSpace(clientID)
	if clientID == "" {
		return "", ErrInvalidClient
	}
	clientURL, err := validateClientMetadataURL(clientID)
	if err != nil {
		return resolveFallbackClient(clientID, redirectURI)
	}

	metadata, err := s.fetchClientMetadata(ctx, clientURL.String())
	if err != nil {
		return "", err
	}
	if err := validateClientMetadata(metadata, redirectURI, scope); err != nil {
		return "", err
	}
	if strings.TrimSpace(metadata.ClientName) != "" {
		return strings.TrimSpace(metadata.ClientName), nil
	}
	return fallbackClientName(clientID), nil
}

func resolveFallbackClient(clientID, redirectURI string) (string, error) {
	if fallbackRedirectAllowed(redirectURI) {
		return fallbackClientName(clientID), nil
	}
	return "", ErrInvalidClient
}

func (s *Service) fetchClientMetadata(ctx context.Context, clientURL string) (clientMetadata, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, clientURL, nil)
	if err != nil {
		return clientMetadata{}, ErrInvalidClient
	}
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return clientMetadata{}, ErrInvalidClient
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return clientMetadata{}, ErrInvalidClient
	}
	var metadata clientMetadata
	decoder := json.NewDecoder(io.LimitReader(resp.Body, MaxClientMetadataBytes))
	if err := decoder.Decode(&metadata); err != nil {
		return clientMetadata{}, ErrInvalidClient
	}
	return metadata, nil
}

// RFC 8252 §7.3 lets native apps choose a loopback port at runtime.
// Only remove a port from the requested authority. Preserve the registered
// host, path and query byte for byte, including any percent escapes.
func matchesClientRedirect(registered []string, requested string) bool {
	if slices.Contains(registered, requested) {
		return true
	}

	u, err := validateRedirectURI(requested)
	if err != nil || u.Scheme != "http" || !net.ParseIP(u.Hostname()).IsLoopback() {
		return false
	}
	port, err := strconv.ParseUint(u.Port(), 10, 16)
	if err != nil || port == 0 {
		return false
	}
	suffix, ok := strings.CutPrefix(requested, "http://"+u.Host)
	if !ok {
		return false
	}
	host := strings.TrimSuffix(u.Host, ":"+u.Port())
	return slices.Contains(registered, "http://"+host+suffix)
}

func validateClientMetadata(metadata clientMetadata, redirectURI, scope string) error {
	if !matchesClientRedirect(metadata.RedirectURIs, redirectURI) {
		return ErrInvalidClient
	}
	if metadata.TokenEndpointAuthMethod != "" && metadata.TokenEndpointAuthMethod != "none" {
		return ErrInvalidClient
	}
	if len(metadata.GrantTypes) > 0 && !slices.Contains(metadata.GrantTypes, "authorization_code") {
		return ErrInvalidClient
	}
	if len(metadata.ResponseTypes) > 0 && !slices.Contains(metadata.ResponseTypes, "code") {
		return ErrInvalidClient
	}
	if metadata.Scope != "" && !clientMetadataAllowsScope(metadata.Scope, scope) {
		return ErrUnsupportedScope
	}
	return nil
}

func clientMetadataAllowsScope(rawScopes, requestedScope string) bool {
	requestedScope = strings.TrimSpace(requestedScope)
	found := false
	for _, scope := range strings.Fields(rawScopes) {
		switch scope {
		case apitokens.ScopeMCPRead, apitokens.ScopeMCP:
		default:
			return false
		}
		if scope == requestedScope {
			found = true
		}
	}
	return found
}

func validateExchangeResource(input TokenRequest, codeResource string) error {
	if input.Resource != "" {
		if _, err := NormalizeMCPResource(input.Resource, codeResource); err != nil {
			return ErrUnsupportedResource
		}
	}
	if input.ExpectedResource != "" && strings.TrimRight(strings.TrimSpace(input.ExpectedResource), "/") != codeResource {
		return ErrUnsupportedResource
	}
	return nil
}

func normalizeScope(scope string) (string, error) {
	parts := strings.Fields(scope)
	if len(parts) == 0 {
		return apitokens.ScopeMCP, nil
	}
	granted := apitokens.ScopeMCPRead
	for _, part := range parts {
		switch part {
		case apitokens.ScopeMCPRead:
		case apitokens.ScopeMCP:
			granted = apitokens.ScopeMCP
		default:
			return "", ErrUnsupportedScope
		}
	}
	return granted, nil
}

func normalizeResponseScope(scope string) (string, error) {
	parts := strings.Fields(scope)
	if len(parts) == 0 {
		return apitokens.ScopeMCP, nil
	}
	hasRead, hasFull := false, false
	for _, part := range parts {
		switch part {
		case apitokens.ScopeMCPRead:
			hasRead = true
		case apitokens.ScopeMCP:
			hasFull = true
		default:
			return "", ErrUnsupportedScope
		}
	}
	switch {
	case hasRead && hasFull:
		return apitokens.ScopeMCPRead + " " + apitokens.ScopeMCP, nil
	case hasFull:
		return apitokens.ScopeMCP, nil
	default:
		return apitokens.ScopeMCPRead, nil
	}
}

func normalizeResource(resource, expected string) (string, error) {
	return NormalizeMCPResource(resource, expected)
}

func validateMCPResourceQuery(rawQuery, candidatePath, expectedPath string) error {
	if rawQuery == "" {
		return nil
	}
	if candidatePath != expectedPath {
		return ErrUnsupportedResource
	}
	values, err := url.ParseQuery(rawQuery)
	if err != nil {
		return ErrUnsupportedResource
	}
	for key := range values {
		if key != "tools" {
			return ErrUnsupportedResource
		}
	}
	return nil
}

func validMCPResourceCandidate(parsed, expected *url.URL) bool {
	if parsed.User != nil || parsed.Fragment != "" {
		return false
	}
	if !strings.EqualFold(parsed.Scheme, expected.Scheme) || !strings.EqualFold(parsed.Host, expected.Host) {
		return false
	}
	return !strings.Contains(parsed.Path, "..") && !strings.Contains(parsed.RawPath, "..")
}

// NormalizeMCPResource normalizes an MCP endpoint URL (including a trailing
// slash, /mcp/code, or a ?tools=... query on /mcp) to the canonical protected
// resource URL. It never widens access to another scheme, host, port, path,
// fragment, or arbitrary query parameter.
func NormalizeMCPResource(resource, expected string) (string, error) {
	expected = strings.TrimRight(strings.TrimSpace(expected), "/")
	raw := strings.TrimSpace(resource)
	if expected == "" {
		return strings.TrimRight(raw, "/"), nil
	}
	if raw == "" {
		return expected, nil
	}
	expectedURL, err := url.Parse(expected)
	if err != nil || expectedURL.Scheme == "" || expectedURL.Host == "" {
		return "", ErrUnsupportedResource
	}
	parsed, err := url.Parse(raw)
	if err != nil || !validMCPResourceCandidate(parsed, expectedURL) {
		return "", ErrUnsupportedResource
	}
	expectedPath := strings.TrimRight(expectedURL.Path, "/")
	candidatePath := strings.TrimRight(parsed.Path, "/")
	if candidatePath != expectedPath && candidatePath != expectedPath+"/code" {
		return "", ErrUnsupportedResource
	}
	if err := validateMCPResourceQuery(parsed.RawQuery, candidatePath, expectedPath); err != nil {
		return "", err
	}
	return expected, nil
}

func validatePKCE(challenge, method string) error {
	if strings.TrimSpace(method) != CodeChallengeMethodS256 {
		return ErrUnsupportedPKCE
	}
	if !validCodeParam(challenge) {
		return ErrInvalidRequest
	}
	return nil
}

func validateCodeVerifier(challenge, verifier string) error {
	if !validCodeParam(verifier) {
		return ErrInvalidGrant
	}
	sum := sha256.Sum256([]byte(verifier))
	expected := base64.RawURLEncoding.EncodeToString(sum[:])
	if subtle.ConstantTimeCompare([]byte(expected), []byte(challenge)) != 1 {
		return ErrInvalidGrant
	}
	return nil
}

func validCodeParam(value string) bool {
	value = strings.TrimSpace(value)
	if len(value) < 43 || len(value) > 128 {
		return false
	}
	for _, r := range value {
		if (r >= 'A' && r <= 'Z') || (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '-' || r == '.' || r == '_' || r == '~' {
			continue
		}
		return false
	}
	return true
}

func validateRedirectURI(raw string) (*url.URL, error) {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || parsed.Scheme == "" || parsed.Host == "" || parsed.Fragment != "" || parsed.User != nil {
		return nil, ErrInvalidRequest
	}
	if !oauthURLSchemeAllowed(parsed.Scheme, parsed.Hostname()) {
		return nil, ErrInvalidRequest
	}
	return parsed, nil
}

func validateClientMetadataURL(raw string) (*url.URL, error) {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || parsed.Scheme == "" || parsed.Host == "" || parsed.Fragment != "" || parsed.User != nil {
		return nil, ErrInvalidClient
	}
	if parsed.Scheme != "https" {
		return nil, ErrInvalidClient
	}
	return parsed, nil
}

func oauthURLSchemeAllowed(scheme, host string) bool {
	return scheme == "https" || (scheme == "http" && isLoopbackHost(host))
}

func fallbackRedirectAllowed(raw string) bool {
	parsed, err := validateRedirectURI(raw)
	if err != nil {
		return false
	}
	host := strings.ToLower(parsed.Hostname())
	switch host {
	case "chatgpt.com", "chat.openai.com":
		return strings.HasPrefix(parsed.EscapedPath(), "/connector")
	default:
		return isLoopbackHost(host)
	}
}

func isLoopbackHost(host string) bool {
	host = strings.Trim(strings.ToLower(host), "[]")
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func generateSecretHash() (string, string, error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", "", err
	}
	secret := base64.RawURLEncoding.EncodeToString(buf)
	return secret, hashSecret(secret), nil
}

func hashSecret(secret string) string {
	sum := sha256.Sum256([]byte(secret))
	return hex.EncodeToString(sum[:])
}

func buildRedirect(redirectURI *url.URL, params map[string]string) (weblink.Target, error) {
	redirect := *redirectURI
	query := redirect.Query()
	for key, value := range params {
		if strings.TrimSpace(value) == "" {
			continue
		}
		query.Set(key, value)
	}
	redirect.RawQuery = query.Encode()
	target, err := weblink.ParseTarget(redirect.String())
	if err != nil {
		return weblink.Target{}, ErrInvalidRequest
	}
	return target, nil
}

func issuerFromResource(resource string) string {
	if resource == "" {
		return ""
	}
	parsed, err := url.Parse(resource)
	if err != nil {
		return ""
	}
	parsed.Path = ""
	parsed.RawPath = ""
	parsed.RawQuery = ""
	parsed.Fragment = ""
	return strings.TrimRight(parsed.String(), "/")
}

func fallbackClientName(clientID string) string {
	parsed, err := url.Parse(clientID)
	if err == nil && parsed.Hostname() != "" {
		return parsed.Hostname()
	}
	return clientID
}

func tokenName(code models.MCPOAuthCode) string {
	if strings.TrimSpace(code.ClientName) != "" {
		return strings.TrimSpace(code.ClientName)
	}
	return "OpenPost MCP"
}

// Revoke invalidates MCP bearer tokens even when external application OAuth is
// disabled. Presented authorization codes and outstanding grants for the same
// client are retired so revocation cannot be undone by exchanging an old code.
func (s *Service) Revoke(ctx context.Context, rawToken string) error {
	principal, authErr := s.tokens.ValidateToken(ctx, rawToken)
	if err := s.tokens.RevokePresentedToken(ctx, rawToken); err != nil {
		return err
	}
	query := s.db.NewUpdate().Model((*models.MCPOAuthCode)(nil)).Set("consumed_at = ?", s.now()).Where("consumed_at IS NULL")
	if authErr == nil && principal.ClientID != "" && (principal.Scope == apitokens.ScopeMCP || principal.Scope == apitokens.ScopeMCPRead || strings.Contains(principal.Scope, "mcp:")) {
		query = query.Where("user_id = ? AND client_id = ?", principal.UserID, principal.ClientID)
	} else {
		query = query.Where("code_hash = ?", hashSecret(strings.TrimSpace(rawToken)))
	}
	_, err := query.Exec(ctx)
	return err
}
