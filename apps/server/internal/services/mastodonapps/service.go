package mastodonapps

import (
	"context"
	"database/sql"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/netguard"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/uptrace/bun"
)

const (
	defaultScopes                   = "read write"
	registrationStatusActive        = "registered"
	defaultRegistrationClient       = "OpenPost"
	maxAppRegistrationResponseBytes = 64 * 1024
)

type URLValidator func(context.Context, *url.URL) error

type Service struct {
	db          *bun.DB
	encryptor   *crypto.TokenEncryptor
	redirectURI string
	website     string
	clientName  string
	httpClient  *http.Client
	validator   URLValidator
	listing     map[string]models.MastodonInstance
	listingErr  error
}

type Options struct {
	RedirectURI string
	Website     string
	ClientName  string
	HTTPClient  *http.Client
	Validator   URLValidator
}

func NewService(db *bun.DB, encryptor *crypto.TokenEncryptor, opts Options) *Service {
	clientName := strings.TrimSpace(opts.ClientName)
	if clientName == "" {
		clientName = defaultRegistrationClient
	}
	redirectURI := strings.TrimSpace(opts.RedirectURI)
	if redirectURI == "" {
		redirectURI = "urn:ietf:wg:oauth:2.0:oob"
	}
	return &Service{
		db:          db,
		encryptor:   encryptor,
		redirectURI: redirectURI,
		website:     strings.TrimRight(strings.TrimSpace(opts.Website), "/"),
		clientName:  clientName,
		httpClient:  opts.HTTPClient,
		validator:   opts.Validator,
	}
}

// Register ensures that a connect request has a client on this server.
// A shared registration never determines the network of an account.
func (s *Service) Register(ctx context.Context, provider, rawInstanceURL string) (string, error) {
	if s.listing != nil || s.listingErr != nil {
		return "", fmt.Errorf("instance listing is read-only")
	}
	if provider != "mastodon" && provider != "pixelfed" {
		return "", fmt.Errorf("unsupported instance provider")
	}
	instanceURL, host, err := s.normalizeInstanceURL(ctx, rawInstanceURL)
	if err != nil {
		return "", err
	}
	if err := s.loadOrRegister(ctx, provider, instanceURL, host); err != nil {
		return "", err
	}
	return instanceURL, nil
}

// InstanceApp returns credentials shared by compatible networks. The stored
// provider is a registration label and cannot select an account's adapter.
func (s *Service) InstanceApp(ctx context.Context, db bun.IDB, server string) (platform.AppConfig, error) {
	if db == nil {
		db = s.db
	}
	row, err := s.load(ctx, db, server)
	if err == sql.ErrNoRows {
		return platform.AppConfig{}, nil
	}
	if err != nil {
		return platform.AppConfig{}, err
	}
	if row.RegistrationStatus != registrationStatusActive {
		return platform.AppConfig{}, fmt.Errorf("instance registration is inactive")
	}
	secret, err := s.encryptor.Decrypt(row.ClientSecretEnc)
	if err != nil {
		return platform.AppConfig{}, fmt.Errorf("decrypt instance app secret: %w", err)
	}
	return platform.AppConfig{ClientID: row.ClientID, ClientSecret: secret, RedirectURI: row.RedirectURI, InstanceURL: row.InstanceURL}, nil
}

// ForListing pins just the requested registrations for a read-only list.
func (s *Service) ForListing(ctx context.Context, db bun.IDB, servers []string) platform.InstanceApps {
	if db == nil {
		db = s.db
	}
	snapshot := *s
	snapshot.listing, snapshot.listingErr = loadServers(ctx, db, servers)
	return &snapshot
}

// loadServers also finds registrations written before default ports were
// stripped. Prefer the canonical spelling unless either row is blocked.
func loadServers(ctx context.Context, db bun.IDB, servers []string) (map[string]models.MastodonInstance, error) {
	urls := make([]string, 0, len(servers)*2)
	for _, server := range servers {
		urls = append(urls, server, server+":443")
	}
	var rows []models.MastodonInstance
	if err := db.NewSelect().Model(&rows).Where("instance_url IN (?)", bun.List(urls)).Scan(ctx); err != nil {
		return nil, err
	}
	byServer := make(map[string]models.MastodonInstance, len(rows))
	for _, row := range rows {
		key := platform.CanonicalServerURL(row.InstanceURL)
		existing, found := byServer[key]
		if !found || !row.BlockedAt.IsZero() || (existing.BlockedAt.IsZero() && row.InstanceURL == key) {
			byServer[key] = row
		}
	}
	return byServer, nil
}

func (s *Service) load(ctx context.Context, db bun.IDB, instanceURL string) (models.MastodonInstance, error) {
	rows, err := s.listing, s.listingErr
	if rows == nil && err == nil {
		rows, err = loadServers(ctx, db, []string{instanceURL})
	}
	if err != nil {
		return models.MastodonInstance{}, err
	}
	instance, found := rows[instanceURL]
	if !found {
		return instance, sql.ErrNoRows
	}
	if !instance.BlockedAt.IsZero() {
		return instance, fmt.Errorf("instance is blocked: %s", instance.BlockReason)
	}
	return instance, nil
}

func (s *Service) loadOrRegister(ctx context.Context, provider, instanceURL, host string) error {
	instance, err := s.load(ctx, s.db, instanceURL)
	if err == nil {
		if instance.RedirectURI != s.redirectURI {
			return s.reregisterApp(ctx, instance)
		}
		return nil
	}
	if err != sql.ErrNoRows {
		return fmt.Errorf("failed to load mastodon instance: %w", err)
	}

	app, err := s.registerApp(ctx, instanceURL)
	if err != nil {
		return err
	}
	secretEnc, err := s.encryptor.Encrypt(app.ClientSecret)
	if err != nil {
		return fmt.Errorf("failed to encrypt mastodon app secret: %w", err)
	}

	now := time.Now().UTC()
	instance = models.MastodonInstance{
		ID:                 uuid.NewString(),
		Provider:           provider,
		InstanceURL:        instanceURL,
		Host:               host,
		ClientID:           app.ClientID,
		ClientSecretEnc:    secretEnc,
		RedirectURI:        s.redirectURI,
		Scopes:             defaultScopes,
		RegistrationStatus: registrationStatusActive,
		LastVerifiedAt:     now,
		CreatedAt:          now,
		UpdatedAt:          now,
	}
	if _, err := s.db.NewInsert().Model(&instance).Exec(ctx); err != nil {
		if _, selectErr := s.load(ctx, s.db, instanceURL); selectErr == nil {
			return nil
		}
		return fmt.Errorf("failed to save mastodon instance app: %w", err)
	}
	return nil
}

func (s *Service) reregisterApp(ctx context.Context, instance models.MastodonInstance) error {
	app, err := s.registerApp(ctx, instance.InstanceURL)
	if err != nil {
		return fmt.Errorf("failed to update Mastodon app redirect URI: %w", err)
	}
	secretEnc, err := s.encryptor.Encrypt(app.ClientSecret)
	if err != nil {
		return fmt.Errorf("failed to encrypt updated Mastodon app secret: %w", err)
	}

	now := time.Now().UTC()
	result, err := s.db.NewUpdate().
		Model((*models.MastodonInstance)(nil)).
		Set("client_id = ?", app.ClientID).
		Set("client_secret_encrypted = ?", secretEnc).
		Set("redirect_uri = ?", s.redirectURI).
		Set("registration_status = ?", registrationStatusActive).
		Set("last_verified_at = ?", now).
		Set("updated_at = ?", now).
		Where("id = ?", instance.ID).
		Where("redirect_uri = ?", instance.RedirectURI).
		Where("blocked_at IS NULL").
		Exec(ctx)
	if err != nil {
		return fmt.Errorf("failed to save updated Mastodon app: %w", err)
	}
	updated, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("failed to inspect updated Mastodon app: %w", err)
	}
	if updated == 0 {
		_, err = s.load(ctx, s.db, platform.CanonicalServerURL(instance.InstanceURL))
		return err
	}
	return nil
}

type appRegistrationResponse struct {
	ClientID     string `json:"client_id"`
	ClientSecret string `json:"client_secret"`
}

func (s *Service) registerApp(ctx context.Context, instanceURL string) (appRegistrationResponse, error) {
	form := url.Values{}
	form.Set("client_name", s.clientName)
	form.Set("redirect_uris", s.redirectURI)
	form.Set("scopes", defaultScopes)
	if s.website != "" {
		form.Set("website", s.website)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, instanceURL+"/api/v1/apps", strings.NewReader(form.Encode()))
	if err != nil {
		return appRegistrationResponse{}, fmt.Errorf("failed to build mastodon app registration request: %w", netguard.SanitizeError(err))
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	resp, err := s.client().Do(req)
	if err != nil {
		return appRegistrationResponse{}, fmt.Errorf("failed to register mastodon app: %w", netguard.SanitizeError(err))
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode >= 300 && resp.StatusCode < 400 {
		return appRegistrationResponse{}, fmt.Errorf("mastodon instance address redirects (HTTP %d); use the final address", resp.StatusCode)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return appRegistrationResponse{}, fmt.Errorf("mastodon app registration returned HTTP %d", resp.StatusCode)
	}
	var app appRegistrationResponse
	if err := netguard.DecodeJSON(resp.Body, maxAppRegistrationResponseBytes, &app); err != nil {
		return appRegistrationResponse{}, fmt.Errorf("failed to decode mastodon app registration: %w", err)
	}
	if strings.TrimSpace(app.ClientID) == "" || strings.TrimSpace(app.ClientSecret) == "" {
		return appRegistrationResponse{}, fmt.Errorf("mastodon app registration response missing credentials")
	}
	return app, nil
}

func (s *Service) normalizeInstanceURL(ctx context.Context, raw string) (string, string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", "", fmt.Errorf("instance_url is required")
	}
	if !strings.Contains(raw, "://") {
		raw = "https://" + raw
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed == nil || parsed.Hostname() == "" {
		return "", "", fmt.Errorf("instance_url must be a valid URL")
	}
	parsed.Scheme = strings.ToLower(parsed.Scheme)
	parsed.Host = strings.ToLower(parsed.Host)
	parsed.User = nil
	parsed.Path, parsed.RawPath, parsed.RawQuery, parsed.Fragment, parsed.RawFragment = "", "", "", "", ""
	parsed.ForceQuery = false
	if err := s.validateURL(ctx, parsed); err != nil {
		return "", "", err
	}
	return platform.CanonicalServerURL(parsed.String()), parsed.Hostname(), nil
}

func (s *Service) validateURL(ctx context.Context, instanceURL *url.URL) error {
	validator := s.validator
	if validator == nil {
		validator = defaultValidateURL
	}
	return validator(ctx, instanceURL)
}

func defaultValidateURL(ctx context.Context, instanceURL *url.URL) error {
	return netguard.ValidateURL(ctx, instanceURL, mastodonURLPolicy())
}

func (s *Service) client() *http.Client {
	if s.httpClient != nil {
		return s.httpClient
	}
	return netguard.NewHTTPClient(20*time.Second, mastodonURLPolicy(), netguard.WithNoRedirects())
}

func mastodonURLPolicy() netguard.URLPolicy {
	return netguard.URLPolicy{
		Label:            "instance_url",
		AllowedSchemes:   []string{"https"},
		AllowCustomPorts: false,
	}
}
