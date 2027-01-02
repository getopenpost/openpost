package identity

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
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/google/uuid"
	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/emailproof"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/netguard"
	"github.com/openpost/backend/internal/services/credentialguard"
	servicecrypto "github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/openpost/backend/internal/services/waitlist"
	"github.com/openpost/backend/internal/usernames"
	"github.com/openpost/backend/internal/weblink"
	"github.com/uptrace/bun"
	"golang.org/x/oauth2"
)

const (
	EnvironmentProviderID = "instance"
	GoogleProviderID      = "google"
	AuthRequestTTL        = 10 * time.Minute
	ReauthGrantTTL        = 5 * time.Minute
	defaultAssuranceAge   = 12 * time.Hour
	runtimeCacheTTL       = 15 * time.Minute
)

var (
	ErrProviderNotFound       = errors.New("identity provider not found")
	ErrProviderDisabled       = errors.New("identity provider is disabled")
	ErrInvalidAuthRequest     = errors.New("invalid or expired oidc authentication request")
	ErrBrowserBinding         = errors.New("oidc browser binding mismatch")
	ErrNonceMismatch          = errors.New("oidc nonce mismatch")
	ErrMissingIDToken         = errors.New("oidc token response did not contain an id token")
	ErrIdentityCollision      = errors.New("external identity is already linked to another user")
	ErrEmailConflict          = errors.New("an OpenPost account already uses this email")
	ErrJITDisabled            = errors.New("just-in-time provisioning is disabled")
	ErrVerifiedEmailRequired  = errors.New("a verified email claim is required")
	ErrEmailDomainNotVerified = emailproof.ErrDomainNotVerified
	ErrIssuerInUse            = errors.New("people already sign in through this issuer, so it cannot change; add the new issuer as another identity provider")
	ErrUserInfoSubject        = errors.New("userinfo subject does not match id token subject")
	ErrReauthRequired         = errors.New("recent reauthentication is required")
	ErrInvalidReauthGrant     = errors.New("invalid or expired reauthentication grant")
	ErrTokenPolicyDenied      = errors.New("organization policy does not allow this token")
	ErrSSOAssuranceRequired   = errors.New("organization sso authentication is required")
	ErrBackchannelLogout      = errors.New("invalid oidc back-channel logout request")
	ErrDomainVerification     = errors.New("identity provider domain verification failed")
	ErrOrganizationPermission = errors.New("organization administrator access required")
	ErrRegistrationsClosed    = errors.New("registrations are disabled")
	ErrExplicitSignupRequired = errors.New("new accounts must start from the signup flow")
	ErrIdentityNotFound       = errors.New("linked identity not found")
	ErrPasskeyNotFound        = errors.New("passkey not found")
	ErrFinalCredential        = errors.New("credential is the final usable sign-in method")
)

type EnvironmentProviderConfig struct {
	ID                string
	Source            string
	Issuer            string
	ClientID          string
	ClientSecret      string
	Name              string
	Scopes            []string
	JITEnabled        bool
	BootstrapSubjects []string
}

type Config struct {
	OnVerifiedSignup      func(context.Context, bun.Tx, string) error
	PublicURL             string
	Environment           EnvironmentProviderConfig
	FirstParty            []EnvironmentProviderConfig
	RegistrationsDisabled bool
	// RegistrationsClosedByDefault keeps first sign-in accounts from
	// configured single sign-on providers allowed when registration is closed
	// only by the self-hosted default.
	RegistrationsClosedByDefault bool
	WaitlistEnabled              bool
	RequireExplicitSignup        bool
	DefaultAssuranceAge          time.Duration
}

type Service struct {
	db        *bun.DB
	encryptor *servicecrypto.TokenEncryptor
	config    Config
	now       func() time.Time

	mu          sync.Mutex
	runtimes    map[string]cachedRuntime
	httpClients map[string]*http.Client
}

type cachedRuntime struct {
	value    *ProviderRuntime
	loadedAt time.Time
}

type ProviderRuntime struct {
	// Issuer is the issuer this runtime was discovered from.
	Issuer     string
	Provider   *oidc.Provider
	Verifier   *oidc.IDTokenVerifier
	OAuth2     oauth2.Config
	HTTPClient *http.Client
	userInfo   weblink.Target
	endSession weblink.Target
}

type BeginInput struct {
	ProviderID     string
	UserID         string
	SessionID      string
	OrganizationID string
	Intent         string
	ReauthAction   string
	ReturnPath     string
	BrowserBinding string
}

type BeginResult struct {
	AuthorizationURL weblink.Target
	BrowserBinding   string
	ExpiresAt        time.Time
}

type VerifiedIdentity struct {
	// Issuer vouches for Subject. A subject means nothing at another issuer.
	Issuer        string
	Subject       string
	Email         string
	EmailVerified bool
	Name          string
	Picture       string
	AuthTime      time.Time
	ACR           string
	AMR           []string
	UpstreamSID   string
}

type Completion struct {
	Request     models.OIDCAuthRequest
	Provider    models.IdentityProvider
	User        *models.User
	Identity    VerifiedIdentity
	ReauthGrant string
	NewUser     bool
}

var hostedIssuerPolicy = netguard.URLPolicy{
	Label:            "oidc issuer",
	AllowedSchemes:   []string{"https"},
	AllowCustomPorts: true,
}

func NewService(db *bun.DB, encryptor *servicecrypto.TokenEncryptor, cfg Config) *Service {
	cfg.PublicURL = strings.TrimRight(strings.TrimSpace(cfg.PublicURL), "/")
	cfg.Environment = normalizeManagedProvider(cfg.Environment, EnvironmentProviderID, "environment", "Single sign-on")
	if cfg.Environment.Name == "" {
		cfg.Environment.Name = "Single sign-on"
	}
	for index := range cfg.FirstParty {
		cfg.FirstParty[index] = normalizeManagedProvider(cfg.FirstParty[index], "", "first_party", "Sign in")
	}
	if cfg.DefaultAssuranceAge <= 0 {
		cfg.DefaultAssuranceAge = defaultAssuranceAge
	}
	return &Service{
		db:          db,
		encryptor:   encryptor,
		config:      cfg,
		now:         func() time.Time { return time.Now().UTC() },
		runtimes:    map[string]cachedRuntime{},
		httpClients: map[string]*http.Client{},
	}
}

func (s *Service) SetHTTPClient(providerID string, client *http.Client) {
	if client == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.httpClients[strings.TrimSpace(providerID)] = client
	delete(s.runtimes, strings.TrimSpace(providerID))
}

func (s *Service) SyncEnvironmentProvider(ctx context.Context) error {
	providers := append([]EnvironmentProviderConfig{s.config.Environment}, s.config.FirstParty...)
	for _, provider := range providers {
		if err := s.syncManagedProvider(ctx, provider); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) syncManagedProvider(ctx context.Context, config EnvironmentProviderConfig) error {
	issuer := config.Issuer
	clientID := config.ClientID
	if issuer == "" && clientID == "" {
		_, err := s.db.NewUpdate().
			Model((*models.IdentityProvider)(nil)).
			Set("is_active = ?", false).
			Set("updated_at = ?", s.now()).
			Where("id = ? AND source = ?", config.ID, config.Source).
			Exec(ctx)
		if err == nil {
			s.invalidateRuntime(config.ID)
		}
		return err
	}
	if issuer == "" || clientID == "" {
		return fmt.Errorf("identity provider %q issuer and client ID must be configured together", config.ID)
	}
	now := s.now()
	row := &models.IdentityProvider{
		ID:                   config.ID,
		Source:               config.Source,
		Issuer:               issuer,
		Name:                 config.Name,
		ClientID:             clientID,
		Scopes:               strings.Join(config.Scopes, " "),
		EmailClaim:           "email",
		NameClaim:            "name",
		PictureClaim:         "picture",
		RequireVerifiedEmail: true,
		JITEnabled:           config.JITEnabled,
		IsActive:             true,
		HealthStatus:         "unchecked",
		CreatedAt:            now,
		UpdatedAt:            now,
	}
	_, err := s.db.NewInsert().
		Model(row).
		On("CONFLICT (id) DO UPDATE").
		Set("source = EXCLUDED.source").
		Set("issuer = EXCLUDED.issuer").
		Set("name = EXCLUDED.name").
		Set("client_id = EXCLUDED.client_id").
		Set("scopes = EXCLUDED.scopes").
		Set("jit_enabled = EXCLUDED.jit_enabled").
		Set("is_active = EXCLUDED.is_active").
		Set("updated_at = EXCLUDED.updated_at").
		Exec(ctx)
	if err == nil {
		s.invalidateRuntime(row.ID)
	}
	return err
}

func (s *Service) ListPublicProviders(ctx context.Context) ([]models.IdentityProvider, error) {
	var providers []models.IdentityProvider
	err := s.db.NewSelect().
		Model(&providers).
		Where("organization_id IS NULL").
		Where("is_active = ?", true).
		Order("name ASC").
		Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return []models.IdentityProvider{}, nil
	}
	return providers, err
}

func (s *Service) ListLinkableProviders(ctx context.Context, userID string) ([]models.IdentityProvider, error) {
	var providers []models.IdentityProvider
	err := s.db.NewSelect().
		Model(&providers).
		Distinct().
		Where("identity_provider.is_active = ?", true).
		WhereGroup(" AND ", func(query *bun.SelectQuery) *bun.SelectQuery {
			return query.
				Where("identity_provider.organization_id IS NULL").
				WhereOr("identity_provider.organization_id IN (?)", s.db.NewSelect().
					Model((*models.OrganizationMember)(nil)).
					Column("organization_id").
					Where("user_id = ?", strings.TrimSpace(userID)))
		}).
		Order("identity_provider.name ASC").
		Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return []models.IdentityProvider{}, nil
	}
	return providers, err
}

func (s *Service) GetProvider(ctx context.Context, providerID string) (*models.IdentityProvider, error) {
	var provider models.IdentityProvider
	if err := s.db.NewSelect().
		Model(&provider).
		Where("id = ?", strings.TrimSpace(providerID)).
		Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrProviderNotFound
		}
		return nil, err
	}
	if !provider.IsActive {
		return nil, ErrProviderDisabled
	}
	return &provider, nil
}

func (s *Service) Begin(ctx context.Context, input BeginInput) (*BeginResult, error) {
	provider, err := s.GetProvider(ctx, input.ProviderID)
	if err != nil {
		return nil, err
	}
	intent, err := validateBeginInput(input)
	if err != nil {
		return nil, ErrInvalidAuthRequest
	}

	runtime, err := s.runtime(ctx, *provider)
	if err != nil {
		_ = s.recordProviderHealth(ctx, provider.ID, "unavailable", safeOperationalError(err))
		return nil, err
	}
	_ = s.recordProviderHealth(ctx, provider.ID, "healthy", "")

	request, state, nonce, verifier, binding, err := s.newAuthRequest(provider.ID, input, intent)
	if err != nil {
		return nil, err
	}
	if _, err := s.db.NewInsert().Model(request).Exec(ctx); err != nil {
		return nil, err
	}
	_, _ = s.db.NewDelete().
		Model((*models.OIDCAuthRequest)(nil)).
		Where("expires_at < ?", request.CreatedAt).
		Exec(ctx)

	options := []oauth2.AuthCodeOption{
		oidc.Nonce(nonce),
		oauth2.S256ChallengeOption(verifier),
	}
	if provider.Source == "first_party" && intent != models.OIDCIntentReauth {
		options = append(options, oauth2.SetAuthURLParam("prompt", "select_account"))
	}
	if intent == models.OIDCIntentReauth {
		options = append(options,
			oauth2.SetAuthURLParam("prompt", "login"),
			oauth2.SetAuthURLParam("max_age", "0"),
		)
	}
	authorizationURL, err := weblink.ParseTarget(runtime.OAuth2.AuthCodeURL(state, options...))
	if err != nil {
		return nil, err
	}
	return &BeginResult{
		AuthorizationURL: authorizationURL,
		BrowserBinding:   binding,
		ExpiresAt:        request.ExpiresAt,
	}, nil
}

func validateBeginInput(input BeginInput) (string, error) {
	intent := strings.TrimSpace(input.Intent)
	if !slices.Contains([]string{models.OIDCIntentLogin, models.OIDCIntentSignup, models.OIDCIntentLink, models.OIDCIntentReauth}, intent) {
		return "", ErrInvalidAuthRequest
	}
	if intent != models.OIDCIntentLogin && intent != models.OIDCIntentSignup &&
		(strings.TrimSpace(input.UserID) == "" || strings.TrimSpace(input.SessionID) == "") {
		return "", ErrInvalidAuthRequest
	}
	if intent == models.OIDCIntentReauth && strings.TrimSpace(input.ReauthAction) == "" {
		return "", ErrInvalidAuthRequest
	}
	return intent, nil
}

func (s *Service) newAuthRequest(
	providerID string,
	input BeginInput,
	intent string,
) (*models.OIDCAuthRequest, string, string, string, string, error) {
	state, err := randomToken(32)
	if err != nil {
		return nil, "", "", "", "", err
	}
	nonce, err := randomToken(32)
	if err != nil {
		return nil, "", "", "", "", err
	}
	verifier, err := randomToken(48)
	if err != nil {
		return nil, "", "", "", "", err
	}
	binding := strings.TrimSpace(input.BrowserBinding)
	if len(binding) < 32 || len(binding) > 256 {
		binding, err = randomToken(32)
		if err != nil {
			return nil, "", "", "", "", err
		}
	}
	encryptedVerifier, err := s.encryptor.Encrypt(verifier)
	if err != nil {
		return nil, "", "", "", "", err
	}
	now := s.now()
	request := &models.OIDCAuthRequest{
		ID:                 uuid.NewString(),
		ProviderID:         providerID,
		UserID:             strings.TrimSpace(input.UserID),
		SessionID:          strings.TrimSpace(input.SessionID),
		OrganizationID:     strings.TrimSpace(input.OrganizationID),
		StateHash:          hashSecret(state),
		NonceHash:          hashSecret(nonce),
		BrowserBindingHash: hashSecret(binding),
		PKCEVerifierEnc:    encryptedVerifier,
		Intent:             intent,
		ReauthAction:       strings.TrimSpace(input.ReauthAction),
		ReturnPath:         SafeReturnPath(input.ReturnPath),
		ExpiresAt:          now.Add(AuthRequestTTL),
		CreatedAt:          now,
	}
	return request, state, nonce, verifier, binding, nil
}

func (s *Service) Complete(ctx context.Context, providerID, state, code, browserBinding string) (*Completion, error) {
	request, err := s.consumeAuthRequest(ctx, providerID, state, browserBinding)
	if err != nil {
		return nil, err
	}
	provider, err := s.GetProvider(ctx, providerID)
	if err != nil {
		return nil, err
	}
	runtime, err := s.runtime(ctx, *provider)
	if err != nil {
		_ = s.recordProviderHealth(ctx, provider.ID, "unavailable", safeOperationalError(err))
		return nil, err
	}
	verified, err := s.verifyAuthorizationCode(ctx, *provider, runtime, request, code)
	if err != nil {
		return nil, err
	}

	user, newUser, err := s.resolveIdentity(ctx, *provider, *request, verified)
	if err != nil {
		return nil, err
	}
	completion := &Completion{
		Request:  *request,
		Provider: *provider,
		User:     user,
		Identity: verified,
		NewUser:  newUser,
	}
	if request.Intent == models.OIDCIntentReauth {
		completion.ReauthGrant, err = s.CreateReauthGrant(
			ctx,
			request.UserID,
			request.SessionID,
			request.ReauthAction,
			"oidc",
			provider.ID,
		)
		if err != nil {
			return nil, err
		}
	}
	return completion, nil
}

// StartedRequest finds the attempt a refused callback belongs to, so the person can return to
// where they began. It changes nothing and answers only the browser that started the attempt.
func (s *Service) StartedRequest(ctx context.Context, providerID, state, browserBinding string) *models.OIDCAuthRequest {
	var request models.OIDCAuthRequest
	if err := s.db.NewSelect().
		Model(&request).
		Where("provider_id = ? AND state_hash = ?", strings.TrimSpace(providerID), hashSecret(state)).
		Scan(ctx); err != nil {
		return nil
	}
	if subtle.ConstantTimeCompare(
		[]byte(request.BrowserBindingHash),
		[]byte(hashSecret(strings.TrimSpace(browserBinding))),
	) != 1 {
		return nil
	}
	return &request
}

func (s *Service) verifyAuthorizationCode(
	ctx context.Context,
	provider models.IdentityProvider,
	runtime *ProviderRuntime,
	request *models.OIDCAuthRequest,
	code string,
) (VerifiedIdentity, error) {
	verifier, err := s.encryptor.Decrypt(request.PKCEVerifierEnc)
	if err != nil || verifier == "" {
		return VerifiedIdentity{}, ErrInvalidAuthRequest
	}
	exchangeCtx := oidc.ClientContext(ctx, runtime.HTTPClient)
	token, err := runtime.OAuth2.Exchange(exchangeCtx, strings.TrimSpace(code), oauth2.VerifierOption(verifier))
	if err != nil {
		return VerifiedIdentity{}, fmt.Errorf("oidc code exchange failed: %w", netguard.SanitizeError(err))
	}
	rawIDToken, ok := token.Extra("id_token").(string)
	if !ok || strings.TrimSpace(rawIDToken) == "" {
		return VerifiedIdentity{}, ErrMissingIDToken
	}
	idToken, err := runtime.Verifier.Verify(exchangeCtx, rawIDToken)
	if err != nil {
		return VerifiedIdentity{}, fmt.Errorf("oidc id token verification failed: %w", err)
	}
	if subtle.ConstantTimeCompare([]byte(hashSecret(idToken.Nonce)), []byte(request.NonceHash)) != 1 {
		return VerifiedIdentity{}, ErrNonceMismatch
	}
	verified, err := s.normalizedIdentity(exchangeCtx, provider, runtime, token, idToken)
	if err != nil {
		return VerifiedIdentity{}, err
	}
	if request.Intent == models.OIDCIntentReauth && verified.AuthTime.IsZero() {
		return VerifiedIdentity{}, errors.New("oidc reauthentication response is missing auth_time")
	}
	return verified, nil
}

func (s *Service) consumeAuthRequest(ctx context.Context, providerID, state, browserBinding string) (*models.OIDCAuthRequest, error) {
	var request models.OIDCAuthRequest
	if err := s.db.NewSelect().
		Model(&request).
		Where("provider_id = ? AND state_hash = ?", strings.TrimSpace(providerID), hashSecret(state)).
		Scan(ctx); err != nil {
		return nil, ErrInvalidAuthRequest
	}
	now := s.now()
	if !request.ExpiresAt.After(now) || !request.ConsumedAt.IsZero() {
		return nil, ErrInvalidAuthRequest
	}
	if subtle.ConstantTimeCompare(
		[]byte(request.BrowserBindingHash),
		[]byte(hashSecret(strings.TrimSpace(browserBinding))),
	) != 1 {
		return nil, ErrBrowserBinding
	}
	result, err := s.db.NewUpdate().
		Model((*models.OIDCAuthRequest)(nil)).
		Set("consumed_at = ?", now).
		Where("id = ? AND consumed_at IS NULL AND expires_at > ?", request.ID, now).
		Exec(ctx)
	if err != nil {
		return nil, err
	}
	affected, err := result.RowsAffected()
	if err != nil || affected != 1 {
		return nil, ErrInvalidAuthRequest
	}
	request.ConsumedAt = now
	return &request, nil
}

func (s *Service) normalizedIdentity(
	ctx context.Context,
	provider models.IdentityProvider,
	runtime *ProviderRuntime,
	token *oauth2.Token,
	idToken *oidc.IDToken,
) (VerifiedIdentity, error) {
	var claims map[string]json.RawMessage
	if err := idToken.Claims(&claims); err != nil {
		return VerifiedIdentity{}, err
	}
	identity := VerifiedIdentity{
		Issuer:      runtime.Issuer,
		Subject:     strings.TrimSpace(idToken.Subject),
		Email:       claimString(claims, provider.EmailClaim),
		Name:        claimString(claims, provider.NameClaim),
		Picture:     claimString(claims, provider.PictureClaim),
		ACR:         claimString(claims, "acr"),
		UpstreamSID: claimString(claims, "sid"),
		AMR:         claimStrings(claims, "amr"),
	}
	identity.EmailVerified = claimBool(claims, "email_verified")
	if authTime := claimInt64(claims, "auth_time"); authTime > 0 {
		identity.AuthTime = time.Unix(authTime, 0).UTC()
	}
	if identity.AuthTime.After(s.now().Add(time.Minute)) {
		return VerifiedIdentity{}, errors.New("oidc auth_time is in the future")
	}
	if provider.UseUserInfo {
		userInfo, err := runtime.fetchUserInfo(ctx, token)
		if err != nil {
			return VerifiedIdentity{}, fmt.Errorf("oidc userinfo request failed: %w", netguard.SanitizeError(err))
		}
		if userInfo.Subject != identity.Subject {
			return VerifiedIdentity{}, ErrUserInfoSubject
		}
		var userInfoClaims map[string]json.RawMessage
		if err := userInfo.Claims(&userInfoClaims); err != nil {
			return VerifiedIdentity{}, err
		}
		if value := claimString(userInfoClaims, provider.EmailClaim); value != "" {
			identity.Email = value
			identity.EmailVerified = claimBool(userInfoClaims, "email_verified")
		}
		if value := claimString(userInfoClaims, provider.NameClaim); value != "" {
			identity.Name = value
		}
		if value := claimString(userInfoClaims, provider.PictureClaim); value != "" {
			identity.Picture = value
		}
	}
	identity.Email = strings.ToLower(strings.TrimSpace(identity.Email))
	if identity.Subject == "" {
		return VerifiedIdentity{}, errors.New("oidc subject is missing")
	}
	if provider.RequireVerifiedEmail && (identity.Email == "" || !identity.EmailVerified) {
		return VerifiedIdentity{}, ErrVerifiedEmailRequired
	}
	return identity, nil
}

func (s *Service) resolveIdentity(
	ctx context.Context,
	provider models.IdentityProvider,
	request models.OIDCAuthRequest,
	verified VerifiedIdentity,
) (*models.User, bool, error) {
	var linked models.UserIdentity
	err := s.db.NewSelect().
		Model(&linked).
		Where("provider_id = ? AND subject = ?", provider.ID, verified.Subject).
		Where("EXISTS (SELECT 1 FROM identity_providers AS provider WHERE provider.id = user_identity.provider_id AND provider.issuer = ?)", verified.Issuer).
		Scan(ctx)
	if err == nil {
		if request.Intent == models.OIDCIntentLink && linked.UserID != request.UserID {
			return nil, false, ErrIdentityCollision
		}
		if request.Intent == models.OIDCIntentReauth && linked.UserID != request.UserID {
			return nil, false, ErrIdentityCollision
		}
		if _, err := s.db.NewUpdate().
			Model((*models.UserIdentity)(nil)).
			Set("linked_email = ?", verified.Email).
			Set("linked_name = ?", strings.TrimSpace(verified.Name)).
			Set("last_login_at = ?", s.now()).
			Where("id = ?", linked.ID).
			Exec(ctx); err != nil {
			return nil, false, err
		}
		user, err := s.userByID(ctx, linked.UserID)
		if err != nil {
			return nil, false, err
		}
		return user, false, s.proveLinkedAddress(ctx, provider, verified, user)
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return nil, false, err
	}

	return s.resolveUnlinkedIdentity(ctx, provider, request, verified)
}

func (s *Service) resolveUnlinkedIdentity(
	ctx context.Context,
	provider models.IdentityProvider,
	request models.OIDCAuthRequest,
	verified VerifiedIdentity,
) (*models.User, bool, error) {
	switch request.Intent {
	case models.OIDCIntentLink:
		if request.UserID == "" {
			return nil, false, ErrInvalidAuthRequest
		}
		if err := s.linkIdentity(ctx, provider, request.UserID, request.SessionID, verified); err != nil {
			return nil, false, err
		}
		user, err := s.userByID(ctx, request.UserID)
		return user, false, err
	case models.OIDCIntentReauth:
		return nil, false, ErrIdentityCollision
	case models.OIDCIntentLogin:
		if s.config.RequireExplicitSignup {
			return nil, false, ErrExplicitSignupRequired
		}
		if !provider.JITEnabled {
			return nil, false, ErrJITDisabled
		}
		user, err := s.createJITUser(ctx, provider, verified)
		return user, err == nil, err
	case models.OIDCIntentSignup:
		if !provider.JITEnabled {
			return nil, false, ErrJITDisabled
		}
		user, err := s.createJITUser(ctx, provider, verified)
		return user, err == nil, err
	default:
		return nil, false, ErrInvalidAuthRequest
	}
}

func (s *Service) linkIdentity(
	ctx context.Context,
	provider models.IdentityProvider,
	userID, sessionID string,
	verified VerifiedIdentity,
) error {
	now := s.now()
	identity := &models.UserIdentity{
		ID:          uuid.NewString(),
		ProviderID:  provider.ID,
		Subject:     verified.Subject,
		UserID:      userID,
		LinkedEmail: verified.Email,
		LinkedName:  strings.TrimSpace(verified.Name),
		CreatedAt:   now,
		LastLoginAt: now,
	}
	return s.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		// The link outlives the session, so the session that asked for it must
		// still be there.
		if err := credentialguard.HoldLogin(txCtx, tx, userID, sessionID); err != nil {
			return err
		}
		if err := lockProviderOrganization(txCtx, tx, provider); err != nil {
			return err
		}
		if err := insertIdentity(txCtx, tx, identity, verified.Issuer); err != nil {
			return err
		}
		return insertAudit(txCtx, tx, AuditInput{
			OrganizationID: provider.OrganizationID,
			ProviderID:     provider.ID,
			ActorUserID:    userID,
			SubjectUserID:  userID,
			Action:         "identity.linked",
		}, now)
	})
}

// insertIdentity is the only way to link a person to a provider. It holds the
// provider row, so the issuer that vouched for the subject is still the
// provider's issuer when the link is stored and cannot change afterwards (see
// saveHostedProvider).
func insertIdentity(ctx context.Context, tx bun.Tx, identity *models.UserIdentity, issuer string) error {
	var current string
	err := tx.NewSelect().Model((*models.IdentityProvider)(nil)).Column("issuer").
		Where("id = ?", identity.ProviderID).For("KEY SHARE").Scan(ctx, &current)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if current != issuer {
		return ErrInvalidAuthRequest
	}
	if _, err := tx.NewInsert().Model(identity).Exec(ctx); err != nil {
		if database.IsUniqueViolation(err) {
			return ErrIdentityCollision
		}
		return err
	}
	return nil
}

// provisioningProof decides whether the provider may create an account for the
// address it named. The proof is empty when an organization's provider owns the
// domain but never says whether addresses are verified: the person gets an
// account whose address is not verified yet.
func (s *Service) provisioningProof(
	ctx context.Context,
	tx bun.Tx,
	provider models.IdentityProvider,
	verified VerifiedIdentity,
) (emailproof.Proof, error) {
	if verified.Email == "" {
		return emailproof.Proof{}, ErrVerifiedEmailRequired
	}
	if err := credentialguard.LockFirstUserBootstrap(ctx, tx); err != nil {
		return emailproof.Proof{}, err
	}
	if err := lockProviderOrganization(ctx, tx, provider); err != nil {
		return emailproof.Proof{}, err
	}
	proof, err := emailproof.ByProvider(ctx, tx, provider, verified.Email, verified.EmailVerified, s.now())
	if errors.Is(err, emailproof.ErrNotVerified) {
		if emailproof.ChosenByOperator(provider) || provider.RequireVerifiedEmail {
			return emailproof.Proof{}, ErrVerifiedEmailRequired
		}
		return emailproof.Proof{}, nil
	}
	return proof, err
}

// proveLinkedAddress verifies a linked account's own address once its provider
// can vouch for it, for example after the organization verified the domain.
func (s *Service) proveLinkedAddress(
	ctx context.Context,
	provider models.IdentityProvider,
	verified VerifiedIdentity,
	user *models.User,
) error {
	if !user.EmailVerifiedAt.IsZero() || user.Email != verified.Email {
		return nil
	}
	proof, err := emailproof.ByProvider(ctx, s.db, provider, verified.Email, verified.EmailVerified, s.now())
	if errors.Is(err, emailproof.ErrNotVerified) || errors.Is(err, emailproof.ErrDomainNotVerified) {
		return nil
	}
	if err != nil {
		return err
	}
	saved, err := proof.Save(ctx, s.db, user.ID, user.Email)
	if saved {
		proof.Apply(user)
	}
	return err
}

func (s *Service) createJITUser(
	ctx context.Context,
	provider models.IdentityProvider,
	verified VerifiedIdentity,
) (*models.User, error) {
	user, linkedIdentity, err := s.newJITIdentity(ctx, provider, verified)
	if err != nil {
		return nil, err
	}
	err = s.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		proof, err := s.provisioningProof(txCtx, tx, provider, verified)
		if err != nil {
			return err
		}
		if err := ensureJITEmailAvailable(txCtx, tx, verified.Email); err != nil {
			return err
		}
		proof.Apply(user)
		user.IsAdmin = provider.ID == EnvironmentProviderID && provider.Source == "environment" &&
			s.bootstrapSubjectAllowed(provider.Issuer, verified.Subject, proof.Address())
		if err := s.insertJITUser(txCtx, tx, provider, user, linkedIdentity, verified.Issuer); err != nil {
			return err
		}
		if s.config.OnVerifiedSignup == nil || proof.Address() == "" {
			return nil
		}
		return s.config.OnVerifiedSignup(txCtx, tx, user.ID)
	})
	if err != nil {
		return nil, err
	}
	return user, nil
}

// lockProviderOrganization holds the provider's organization before any of its
// rows. Deleting the organization and moving its domains take the same lock
// first, so they wait for a sign-in being stored, or it waits for them.
func lockProviderOrganization(ctx context.Context, tx bun.Tx, provider models.IdentityProvider) error {
	if provider.OrganizationID == "" {
		return nil
	}
	err := organizationguard.LockOrganization(ctx, tx, provider.OrganizationID)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrProviderNotFound
	}
	return err
}

// ensureJITEmailAvailable tells someone who has an account to sign in and link
// the provider, also while registration is closed to new people.
func ensureJITEmailAvailable(ctx context.Context, tx bun.Tx, email string) error {
	exists, err := tx.NewSelect().Model((*models.User)(nil)).Where("email = ?", email).Exists(ctx)
	if err != nil {
		return err
	}
	if exists {
		return ErrEmailConflict
	}
	return nil
}

func (s *Service) newJITIdentity(
	ctx context.Context,
	provider models.IdentityProvider,
	verified VerifiedIdentity,
) (*models.User, *models.UserIdentity, error) {
	now := s.now()
	userID := uuid.NewString()
	username, err := s.availableUsername(ctx, usernames.Suggest(verified.Name, verified.Email), userID)
	if err != nil {
		return nil, nil, err
	}
	user := &models.User{
		ID:          userID,
		Email:       verified.Email,
		Username:    username,
		DisplayName: verified.Name,
		AvatarURL:   verified.Picture,
		CreatedAt:   now,
	}
	linkedIdentity := &models.UserIdentity{
		ID:          uuid.NewString(),
		ProviderID:  provider.ID,
		Subject:     verified.Subject,
		UserID:      user.ID,
		LinkedEmail: verified.Email,
		LinkedName:  strings.TrimSpace(verified.Name),
		CreatedAt:   now,
		LastLoginAt: now,
	}
	return user, linkedIdentity, nil
}

// UnlinkIdentity removes one sign-in identity while serializing credential
// inspection and deletion on the user row. This prevents two concurrent
// disconnects from each observing the other identity as a safe fallback.
func (s *Service) UnlinkIdentity(ctx context.Context, userID, identityID string) error {
	userID = strings.TrimSpace(userID)
	identityID = strings.TrimSpace(identityID)
	if userID == "" || identityID == "" {
		return ErrIdentityNotFound
	}

	return s.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		return s.unlinkIdentityInTx(txCtx, tx, userID, identityID)
	})
}

func (s *Service) unlinkIdentityInTx(ctx context.Context, tx bun.Tx, userID, identityID string) error {
	user, err := lockCredentialUser(ctx, tx, userID, ErrIdentityNotFound)
	if err != nil {
		return err
	}
	linked, err := loadLinkedIdentity(ctx, tx, userID, identityID)
	if err != nil {
		return err
	}
	providerActive, err := identityProviderActive(ctx, tx, linked.ProviderID)
	if err != nil {
		return err
	}
	fallbacks, err := inspectCredentialFallbacks(ctx, tx, user, identityID)
	if err != nil {
		return err
	}
	if providerActive && fallbacks.identityCount == 0 && !fallbacks.passwordUsable && fallbacks.passkeyCount == 0 {
		return ErrFinalCredential
	}
	if err := deleteLinkedIdentity(ctx, tx, userID, identityID); err != nil {
		return err
	}
	return insertAudit(ctx, tx, AuditInput{
		ProviderID:    linked.ProviderID,
		ActorUserID:   userID,
		SubjectUserID: userID,
		Action:        "identity.unlinked",
	}, s.now())
}

// RemovePasskey removes a passkey within the same serialized credential
// mutation boundary used by UnlinkIdentity. Concurrent removals therefore
// cannot each count the other credential as a fallback and leave the account
// without a sign-in method.
func (s *Service) RemovePasskey(ctx context.Context, userID, passkeyID string) error {
	userID = strings.TrimSpace(userID)
	passkeyID = strings.TrimSpace(passkeyID)
	if userID == "" || passkeyID == "" {
		return ErrPasskeyNotFound
	}

	return s.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		return s.removePasskeyInTx(txCtx, tx, userID, passkeyID)
	})
}

func (s *Service) removePasskeyInTx(ctx context.Context, tx bun.Tx, userID, passkeyID string) error {
	user, err := lockCredentialUser(ctx, tx, userID, ErrPasskeyNotFound)
	if err != nil {
		return err
	}
	exists, err := userPasskeyExists(ctx, tx, userID, passkeyID)
	if err != nil {
		return err
	}
	if !exists {
		return ErrPasskeyNotFound
	}
	fallbacks, err := inspectCredentialFallbacks(ctx, tx, user, "")
	if err != nil {
		return err
	}
	if fallbacks.passkeyCount <= 1 && !fallbacks.passwordUsable && fallbacks.identityCount == 0 {
		return ErrFinalCredential
	}
	if err := deleteUserPasskey(ctx, tx, userID, passkeyID); err != nil {
		return err
	}
	if fallbacks.passkeyCount == 1 {
		_, err = tx.NewUpdate().Model((*models.User)(nil)).
			Set("passkey_enabled_at = NULL").
			Where("id = ?", userID).
			Exec(ctx)
	}
	return err
}

type credentialFallbacks struct {
	identityCount  int
	passkeyCount   int64
	passwordUsable bool
}

func lockCredentialUser(ctx context.Context, tx bun.Tx, userID string, notFound error) (*models.User, error) {
	user, err := credentialguard.LockUserMutation(ctx, tx, userID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, notFound
	}
	return user, err
}

func loadLinkedIdentity(ctx context.Context, tx bun.Tx, userID, identityID string) (*models.UserIdentity, error) {
	var linked models.UserIdentity
	err := tx.NewSelect().Model(&linked).
		Where("id = ? AND user_id = ?", identityID, userID).
		Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrIdentityNotFound
	}
	return &linked, err
}

func identityProviderActive(ctx context.Context, tx bun.Tx, providerID string) (bool, error) {
	return tx.NewSelect().Model((*models.IdentityProvider)(nil)).
		Where("id = ? AND is_active = ?", providerID, true).
		Exists(ctx)
}

func inspectCredentialFallbacks(
	ctx context.Context,
	tx bun.Tx,
	user *models.User,
	excludedIdentityID string,
) (credentialFallbacks, error) {
	state := credentialFallbacks{}
	var err error
	state.identityCount, err = activeIdentityCount(ctx, tx, user.ID, excludedIdentityID)
	if err != nil {
		return state, err
	}
	state.passkeyCount, err = tx.NewSelect().Model((*models.UserPasskey)(nil)).
		Where("user_id = ?", user.ID).
		Count(ctx)
	if err != nil {
		return state, err
	}
	state.passwordUsable, err = usablePasswordCredential(ctx, tx, user)
	return state, err
}

func deleteLinkedIdentity(ctx context.Context, tx bun.Tx, userID, identityID string) error {
	result, err := tx.NewDelete().Model((*models.UserIdentity)(nil)).
		Where("id = ? AND user_id = ?", identityID, userID).
		Exec(ctx)
	if err != nil {
		return err
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected != 1 {
		return ErrIdentityNotFound
	}
	return nil
}

func userPasskeyExists(ctx context.Context, tx bun.Tx, userID, passkeyID string) (bool, error) {
	return tx.NewSelect().Model((*models.UserPasskey)(nil)).
		Where("id = ? AND user_id = ?", passkeyID, userID).
		Exists(ctx)
}

func deleteUserPasskey(ctx context.Context, tx bun.Tx, userID, passkeyID string) error {
	result, err := tx.NewDelete().Model((*models.UserPasskey)(nil)).
		Where("id = ? AND user_id = ?", passkeyID, userID).
		Exec(ctx)
	if err != nil {
		return err
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected != 1 {
		return ErrPasskeyNotFound
	}
	return nil
}

func activeIdentityCount(ctx context.Context, db bun.IDB, userID, excludedIdentityID string) (int, error) {
	query := db.NewSelect().
		TableExpr("user_identities AS identity").
		Join("JOIN identity_providers AS provider ON provider.id = identity.provider_id").
		Where("identity.user_id = ?", strings.TrimSpace(userID)).
		Where("provider.is_active = ?", true)
	if excludedIdentityID = strings.TrimSpace(excludedIdentityID); excludedIdentityID != "" {
		query = query.Where("identity.id <> ?", excludedIdentityID)
	}
	count, err := query.Count(ctx)
	return int(count), err
}

func usablePasswordCredential(ctx context.Context, db bun.IDB, user *models.User) (bool, error) {
	if user == nil || strings.TrimSpace(user.PasswordHash) == "" {
		return false, nil
	}
	return passwordCredentialAllowed(ctx, db, user.ID)
}

func (s *Service) insertJITUser(
	ctx context.Context,
	tx bun.Tx,
	provider models.IdentityProvider,
	user *models.User,
	linkedIdentity *models.UserIdentity,
	issuer string,
) error {
	if waitlist.BlocksSignup(ctx, s.config.WaitlistEnabled) {
		return ErrRegistrationsClosed
	}
	userCount, err := tx.NewSelect().Model((*models.User)(nil)).Count(ctx)
	if err != nil {
		return err
	}
	ssoProvisioning := provider.Source != "first_party" && s.config.RegistrationsClosedByDefault
	if s.config.RegistrationsDisabled && userCount > 0 && !ssoProvisioning {
		return ErrRegistrationsClosed
	}
	if provider.Source == "first_party" && userCount == 0 {
		user.IsAdmin = true
	}
	if _, err := tx.NewInsert().Model(user).Exec(ctx); err != nil {
		if database.IsUniqueViolation(err) {
			return ErrEmailConflict
		}
		return err
	}
	if err := insertIdentity(ctx, tx, linkedIdentity, issuer); err != nil {
		return err
	}
	return recordProvisioning(ctx, tx, provider, user)
}

func recordProvisioning(ctx context.Context, tx bun.Tx, provider models.IdentityProvider, user *models.User) error {
	if provider.OrganizationID != "" {
		member := &models.OrganizationMember{
			OrganizationID: provider.OrganizationID,
			UserID:         user.ID,
			Role:           models.OrganizationRoleMember,
			CreatedAt:      user.CreatedAt,
		}
		if _, err := tx.NewInsert().
			Model(member).
			On("CONFLICT (organization_id, user_id) DO NOTHING").
			Exec(ctx); err != nil {
			return err
		}
	}
	return insertAudit(ctx, tx, AuditInput{
		OrganizationID: provider.OrganizationID,
		ProviderID:     provider.ID,
		SubjectUserID:  user.ID,
		Action:         "identity.jit_provisioned",
	}, user.CreatedAt)
}

func (s *Service) availableUsername(ctx context.Context, base, stableID string) (string, error) {
	for attempt := 0; attempt < 100; attempt++ {
		candidate := usernames.Candidate(base, stableID, attempt)
		exists, err := s.db.NewSelect().Model((*models.User)(nil)).
			Where("username = ?", candidate).
			Exists(ctx)
		if err != nil {
			return "", err
		}
		if !exists {
			return candidate, nil
		}
	}
	return "", errors.New("unable to allocate username")
}

func (s *Service) bootstrapSubjectAllowed(issuer, subject, provenEmail string) bool {
	values := []string{strings.TrimSpace(issuer) + "|" + strings.TrimSpace(subject)}
	if provenEmail != "" {
		values = append(values, provenEmail)
	}
	for _, allowed := range s.config.Environment.BootstrapSubjects {
		if slices.Contains(values, strings.TrimSpace(allowed)) {
			return true
		}
	}
	return false
}

func (s *Service) userByID(ctx context.Context, userID string) (*models.User, error) {
	var user models.User
	if err := s.db.NewSelect().Model(&user).Where("id = ?", userID).Scan(ctx); err != nil {
		return nil, err
	}
	return &user, nil
}

func (s *Service) runtime(ctx context.Context, provider models.IdentityProvider) (*ProviderRuntime, error) {
	s.mu.Lock()
	if cached, ok := s.runtimes[provider.ID]; ok && cached.value.Issuer == provider.Issuer && s.now().Sub(cached.loadedAt) < runtimeCacheTTL {
		s.mu.Unlock()
		return cached.value, nil
	}
	client := s.httpClients[provider.ID]
	s.mu.Unlock()

	if client == nil {
		if operatorConfigured(provider) {
			client = netguard.NewFixedHostClient(10*time.Second, netguard.WithCrossOriginGETRedirects())
		} else {
			issuerURL, err := url.Parse(provider.Issuer)
			if err != nil {
				return nil, err
			}
			if err := netguard.ValidateURL(ctx, issuerURL, hostedIssuerPolicy); err != nil {
				return nil, err
			}
			client = netguard.NewHTTPClient(10*time.Second, hostedIssuerPolicy)
		}
	}
	discoveryCtx := oidc.ClientContext(ctx, client)
	discovered, err := oidc.NewProvider(discoveryCtx, provider.Issuer)
	if err != nil {
		return nil, netguard.SanitizeError(err)
	}
	endpoints, err := checkedEndpoints(provider, discovered)
	if err != nil {
		slog.WarnContext(ctx, "Identity provider refused", "provider_id", provider.ID, "reason", err)
		return nil, err
	}
	secret, err := s.providerSecret(provider)
	if err != nil {
		return nil, err
	}
	runtime := &ProviderRuntime{
		Issuer:     provider.Issuer,
		Provider:   discovered,
		Verifier:   discovered.Verifier(&oidc.Config{ClientID: provider.ClientID}),
		HTTPClient: client,
		OAuth2: oauth2.Config{
			ClientID:     provider.ClientID,
			ClientSecret: secret,
			RedirectURL:  s.callbackURL(provider.ID),
			Endpoint:     endpoints.oauth2,
			Scopes:       normalizeScopes(strings.Fields(provider.Scopes)),
		},
		userInfo:   endpoints.userInfo,
		endSession: endpoints.endSession,
	}
	s.mu.Lock()
	s.runtimes[provider.ID] = cachedRuntime{value: runtime, loadedAt: s.now()}
	s.mu.Unlock()
	return runtime, nil
}

func (s *Service) providerSecret(provider models.IdentityProvider) (string, error) {
	if provider.Source == "environment" && provider.ID == EnvironmentProviderID {
		return s.config.Environment.ClientSecret, nil
	}
	if provider.Source == "first_party" {
		for _, configured := range s.config.FirstParty {
			if configured.ID == provider.ID {
				return configured.ClientSecret, nil
			}
		}
	}
	return s.encryptor.Decrypt(provider.ClientSecretEnc)
}

func (s *Service) callbackURL(providerID string) string {
	return s.config.PublicURL + "/api/v1/auth/oidc/" + url.PathEscape(providerID) + "/callback"
}

func (s *Service) PublicURL() string {
	return s.config.PublicURL
}

func (s *Service) invalidateRuntime(providerID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.runtimes, providerID)
}

func (s *Service) recordProviderHealth(ctx context.Context, providerID, status, message string) error {
	_, err := s.db.NewUpdate().
		Model((*models.IdentityProvider)(nil)).
		Set("health_status = ?", status).
		Set("health_message = ?", message).
		Set("last_checked_at = ?", s.now()).
		Where("id = ?", providerID).
		Exec(ctx)
	return err
}

func normalizeScopes(scopes []string) []string {
	result := make([]string, 0, len(scopes)+1)
	seen := map[string]bool{}
	for _, scope := range append([]string{oidc.ScopeOpenID}, scopes...) {
		for _, field := range strings.Fields(scope) {
			if field == "" || seen[field] || field == oidc.ScopeOfflineAccess {
				continue
			}
			seen[field] = true
			result = append(result, field)
		}
	}
	if len(result) == 1 {
		result = append(result, oidc.ScopeProfile, oidc.ScopeEmail)
	}
	return result
}

func normalizeManagedProvider(
	config EnvironmentProviderConfig,
	defaultID string,
	defaultSource string,
	defaultName string,
) EnvironmentProviderConfig {
	config.ID = strings.TrimSpace(config.ID)
	if config.ID == "" {
		config.ID = defaultID
	}
	config.Source = strings.TrimSpace(config.Source)
	if config.Source == "" {
		config.Source = defaultSource
	}
	config.Issuer = strings.TrimSpace(config.Issuer)
	config.ClientID = strings.TrimSpace(config.ClientID)
	config.Name = strings.TrimSpace(config.Name)
	if config.Name == "" {
		config.Name = defaultName
	}
	config.Scopes = normalizeScopes(config.Scopes)
	return config
}

func SafeReturnPath(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "/"
	}
	parsed, err := url.ParseRequestURI(raw)
	if err != nil || parsed.IsAbs() || parsed.Host != "" || !strings.HasPrefix(parsed.Path, "/") ||
		strings.HasPrefix(parsed.Path, "//") || strings.HasPrefix(raw, "\\") {
		return "/"
	}
	return parsed.String()
}

func randomToken(size int) (string, error) {
	bytes := make([]byte, size)
	if _, err := rand.Read(bytes); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(bytes), nil
}

func hashSecret(raw string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(raw)))
	return hex.EncodeToString(sum[:])
}

func claimString(claims map[string]json.RawMessage, name string) string {
	name = strings.TrimSpace(name)
	if name == "" {
		return ""
	}
	var value string
	_ = json.Unmarshal(claims[name], &value)
	return strings.TrimSpace(value)
}

func claimStrings(claims map[string]json.RawMessage, name string) []string {
	var values []string
	if err := json.Unmarshal(claims[name], &values); err == nil {
		return values
	}
	if value := claimString(claims, name); value != "" {
		return strings.Fields(value)
	}
	return []string{}
}

func claimBool(claims map[string]json.RawMessage, name string) bool {
	var value bool
	_ = json.Unmarshal(claims[name], &value)
	return value
}

func claimInt64(claims map[string]json.RawMessage, name string) int64 {
	var value int64
	_ = json.Unmarshal(claims[name], &value)
	return value
}

func safeOperationalError(err error) string {
	if err == nil {
		return ""
	}
	message := strings.TrimSpace(err.Error())
	if len(message) > 240 {
		message = message[:240]
	}
	return message
}
