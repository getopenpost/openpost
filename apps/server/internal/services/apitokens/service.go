package apitokens

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

const (
	TokenPrefix       = "op_cli"
	ScopeCLI          = "cli:full"
	ScopeMCPRead      = "mcp:read"
	ScopeMCP          = "mcp:full"
	ScopeAPIRead      = "api:read"
	ScopeAPIWrite     = "api:write"
	ScopeExternalApp  = "external:delegated"
	DefaultScope      = ScopeCLI
	DefaultExpiration = 90 * 24 * time.Hour
	MaximumExpiration = 365 * 24 * time.Hour
	// expiryClockSkewLeeway tolerates client/server clock differences when a
	// caller requests the maximum lifetime computed against its own clock
	// (the settings UI's "1 year" preset is exactly 365 days). The stored
	// expiry is unchanged, so no token gains extra lifetime beyond the skew.
	expiryClockSkewLeeway = 5 * time.Minute
	MaximumNameLength     = 120
	secretBytes           = 32
	hashHexLength         = 64
	prefixHexLength       = 8
)

var (
	ErrInvalidToken  = errors.New("invalid api token")
	ErrExpiredToken  = errors.New("expired api token")
	ErrInvalidScope  = errors.New("invalid api token scope")
	ErrInvalidName   = errors.New("invalid api token name")
	ErrInvalidExpiry = errors.New("invalid api token expiration")
	ErrRevokedToken  = errors.New("revoked api token")
)

type Service struct {
	db *bun.DB
}

type Principal struct {
	UserID          string
	Email           string
	Scope           string
	WorkspaceID     string
	Audience        string
	ClientID        string
	TokenID         string
	TokenName       string
	TokenPrefix     string
	InstallationID  string
	DelegatedScopes string
}

type GeneratedToken struct {
	Token string
	Model *models.APIToken
}

type GenerateOptions struct {
	ExpiresAt *time.Time
	// NeverExpires stores the token without an expiry, so it stays valid
	// until it is revoked. It is an explicit choice: a nil ExpiresAt still
	// means the default lifetime, and combining both is rejected.
	NeverExpires       bool
	WorkspaceID        string
	OrganizationID     string
	IdentityProviderID string
	AssuredAt          time.Time
	Audience           string
	ClientID           string
	InstallationID     string
}

func NewService(db *bun.DB) *Service {
	return &Service{db: db}
}

func (s *Service) GenerateToken(ctx context.Context, userID, name, scope string, expiresAt *time.Time) (*GeneratedToken, error) {
	return s.GenerateTokenWithOptions(ctx, userID, name, scope, GenerateOptions{ExpiresAt: expiresAt})
}

func (s *Service) GenerateTokenWithOptions(ctx context.Context, userID, name, scope string, options GenerateOptions) (*GeneratedToken, error) {
	return s.generateTokenWithOptions(ctx, s.db, userID, name, scope, options)
}

// GenerateTokenWithOptionsInTx inserts a token as part of the caller's
// transaction. This keeps one-time authorization grants and their resulting
// token secret on a single commit boundary.
func (s *Service) GenerateTokenWithOptionsInTx(
	ctx context.Context,
	tx bun.Tx,
	userID, name, scope string,
	options GenerateOptions,
) (*GeneratedToken, error) {
	return s.generateTokenWithOptions(ctx, tx, userID, name, scope, options)
}

func (s *Service) generateTokenWithOptions(
	ctx context.Context,
	db bun.IDB,
	userID, name, scope string,
	options GenerateOptions,
) (*GeneratedToken, error) {
	scope, err := NormalizeScope(scope)
	if err != nil {
		return nil, err
	}
	if scope == ScopeExternalApp && (strings.TrimSpace(options.InstallationID) == "" || strings.TrimSpace(options.Audience) == "") {
		return nil, ErrInvalidScope
	}
	// An MCP token tied to an installation is how an OAuth-registered MCP
	// client connects; it must name its resource so audience checks apply.
	if strings.TrimSpace(options.InstallationID) != "" && (strings.TrimSpace(options.Audience) == "" || scope == ScopeCLI || scope == ScopeAPIRead || scope == ScopeAPIWrite) {
		return nil, ErrInvalidScope
	}
	name, err = NormalizeName(name)
	if err != nil {
		return nil, ErrInvalidName
	}
	now := time.Now().UTC()

	secret, err := generateSecret()
	if err != nil {
		return nil, err
	}
	tokenPrefix, tokenHash := HashToken(secret)
	rawToken := strings.Join([]string{TokenPrefix, tokenPrefix, secret}, "_")

	expiry, err := tokenExpiry(options, now)
	if err != nil {
		return nil, err
	}

	model := &models.APIToken{
		ID:                 uuid.NewString(),
		UserID:             userID,
		Name:               name,
		ClientID:           strings.TrimSpace(options.ClientID),
		InstallationID:     strings.TrimSpace(options.InstallationID),
		TokenHash:          tokenHash,
		TokenPrefix:        tokenPrefix,
		Scope:              scope,
		WorkspaceID:        strings.TrimSpace(options.WorkspaceID),
		OrganizationID:     strings.TrimSpace(options.OrganizationID),
		IdentityProviderID: strings.TrimSpace(options.IdentityProviderID),
		AssuredAt:          options.AssuredAt.UTC(),
		Audience:           strings.TrimSpace(options.Audience),
		ExpiresAt:          expiry,
		CreatedAt:          now,
	}

	if _, err := db.NewInsert().Model(model).Exec(ctx); err != nil {
		return nil, err
	}

	return &GeneratedToken{Token: rawToken, Model: model}, nil
}

// tokenExpiry resolves the stored expiry. A zero result means the token
// never expires and is stored as NULL. Dated tokens keep the one-year cap,
// so every long-lived token is visibly marked as never expiring rather than
// hidden behind a distant date.
func tokenExpiry(options GenerateOptions, now time.Time) (time.Time, error) {
	if options.NeverExpires {
		if options.ExpiresAt != nil {
			return time.Time{}, ErrInvalidExpiry
		}
		return time.Time{}, nil
	}
	expiry := now.Add(DefaultExpiration)
	if options.ExpiresAt != nil {
		expiry = options.ExpiresAt.UTC()
	}
	if !expiry.After(now) || expiry.After(now.Add(MaximumExpiration+expiryClockSkewLeeway)) {
		return time.Time{}, ErrInvalidExpiry
	}
	return expiry, nil
}

func NormalizeScope(scope string) (string, error) {
	scope = strings.TrimSpace(scope)
	if scope == "" {
		return DefaultScope, nil
	}
	switch scope {
	case ScopeCLI, ScopeMCPRead, ScopeMCP, ScopeAPIRead, ScopeAPIWrite, ScopeExternalApp:
		return scope, nil
	default:
		return "", ErrInvalidScope
	}
}

func NormalizeName(name string) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" || utf8.RuneCountInString(name) > MaximumNameLength {
		return "", ErrInvalidName
	}
	return name, nil
}

func HashToken(secret string) (string, string) {
	sum := sha256.Sum256([]byte(secret))
	hash := hex.EncodeToString(sum[:])
	return hash[:prefixHexLength], hash
}

func (s *Service) ValidateToken(ctx context.Context, rawToken string) (*Principal, error) {
	prefix, secret, err := parseToken(rawToken)
	if err != nil {
		return nil, err
	}

	_, tokenHash := HashToken(secret)
	var candidates []models.APIToken
	if err := s.db.NewSelect().
		Model(&candidates).
		Where("token_prefix = ?", prefix).
		Scan(ctx); err != nil {
		return nil, err
	}

	for _, token := range candidates {
		if subtle.ConstantTimeCompare([]byte(token.TokenHash), []byte(tokenHash)) != 1 {
			continue
		}
		return s.validateMatchedToken(ctx, &token)
	}

	return nil, ErrInvalidToken
}

func (s *Service) ListTokens(ctx context.Context, userID string) ([]models.APIToken, error) {
	var tokens []models.APIToken
	err := s.db.NewSelect().
		Model(&tokens).
		Where("user_id = ?", userID).
		Order("created_at DESC").
		Scan(ctx)
	return tokens, err
}

func (s *Service) RevokeToken(ctx context.Context, userID, tokenID string) error {
	result, err := s.db.NewUpdate().
		Model((*models.APIToken)(nil)).
		Set("revoked_at = ?", time.Now().UTC()).
		Where("id = ? AND user_id = ? AND revoked_at IS NULL", tokenID, userID).
		Exec(ctx)
	if err != nil {
		return err
	}
	rows, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if rows == 0 {
		return sql.ErrNoRows
	}
	return nil
}

func (s *Service) TouchLastUsedAt(ctx context.Context, tokenID string) error {
	now := time.Now().UTC()
	result, err := s.db.NewUpdate().
		Model((*models.APIToken)(nil)).
		Set("last_used_at = ?", now).
		Where("id = ? AND revoked_at IS NULL", tokenID).
		Where("expires_at IS NULL OR expires_at > ?", now).
		Exec(ctx)
	if err != nil {
		return err
	}
	rows, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if rows != 1 {
		return ErrInvalidToken
	}
	return nil
}

func (s *Service) validateMatchedToken(ctx context.Context, token *models.APIToken) (*Principal, error) {
	now := time.Now().UTC()
	if !token.RevokedAt.IsZero() {
		return nil, ErrRevokedToken
	}
	if !token.ExpiresAt.IsZero() && !token.ExpiresAt.After(now) {
		return nil, ErrExpiredToken
	}

	var user models.User
	if err := s.db.NewSelect().
		Model(&user).
		Where("id = ?", token.UserID).
		Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrInvalidToken
		}
		return nil, err
	}

	if err := s.TouchLastUsedAt(ctx, token.ID); err != nil {
		return nil, err
	}
	delegatedScopes := ""
	if token.InstallationID != "" {
		scopes, err := InstallationScopes(ctx, s.db, token.InstallationID, token.UserID, token.ClientID, token.Scope)
		if err != nil {
			return nil, err
		}
		delegatedScopes = scopes
	}

	return &Principal{
		UserID:          user.ID,
		Email:           user.Email,
		Scope:           token.Scope,
		WorkspaceID:     token.WorkspaceID,
		Audience:        token.Audience,
		ClientID:        token.ClientID,
		TokenID:         token.ID,
		TokenName:       token.Name,
		TokenPrefix:     token.TokenPrefix,
		InstallationID:  token.InstallationID,
		DelegatedScopes: delegatedScopes,
	}, nil
}

// InstallationScopes resolves the current delegation for both incoming
// credentials and accepted work. The app must still allow the installation's
// scopes, including the scope used to issue an MCP credential.
func InstallationScopes(ctx context.Context, db bun.IDB, installationID, userID, applicationID, scope string) (string, error) {
	var grant struct{ Scopes, AllowedScopes string }
	err := db.NewSelect().TableExpr("external_app_installations AS i").
		ColumnExpr("i.scopes, app.allowed_scopes").
		Join("JOIN external_applications AS app ON app.id = i.application_id").
		Where("i.id = ? AND i.sponsor_user_id = ? AND i.application_id = ?", installationID, userID, applicationID).
		Where("i.revoked_at IS NULL AND app.revoked_at IS NULL").Scan(ctx, &grant)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrRevokedToken
	}
	if err != nil {
		return "", err
	}
	scopes, allowed := strings.Fields(grant.Scopes), strings.Fields(grant.AllowedScopes)
	for _, s := range scopes {
		if !slices.Contains(allowed, s) {
			return "", ErrRevokedToken
		}
	}
	switch scope {
	case ScopeMCP, ScopeMCPRead:
		if slices.Contains(scopes, scope) {
			return MCPDelegatedScopes(scope), nil
		}
	case ScopeExternalApp:
		if len(scopes) != 0 {
			return grant.Scopes, nil
		}
	}
	return "", ErrRevokedToken
}

// RevokePresentedToken implements the non-enumerating access-token half of
// RFC 7009. Unknown and already-revoked values are intentionally successful.
func (s *Service) RevokePresentedToken(ctx context.Context, rawToken string) error {
	prefix, secret, err := parseToken(rawToken)
	if err != nil {
		return nil
	}
	_, tokenHash := HashToken(secret)
	_, err = s.db.NewUpdate().Model((*models.APIToken)(nil)).
		Set("revoked_at = ?", time.Now().UTC()).
		Where("token_prefix = ? AND token_hash = ? AND revoked_at IS NULL", prefix, tokenHash).
		Exec(ctx)
	return err
}

func generateSecret() (string, error) {
	buf := make([]byte, secretBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

func parseToken(rawToken string) (string, string, error) {
	rest, ok := strings.CutPrefix(rawToken, TokenPrefix+"_")
	if !ok {
		return "", "", ErrInvalidToken
	}
	prefix, secret, ok := strings.Cut(rest, "_")
	if !ok {
		return "", "", ErrInvalidToken
	}
	if len(prefix) != prefixHexLength || len(secret) < 43 {
		return "", "", ErrInvalidToken
	}
	if _, err := hex.DecodeString(prefix); err != nil {
		return "", "", ErrInvalidToken
	}
	return prefix, secret, nil
}

// MCPDelegatedScopes is the granular permission set behind an installation's
// MCP token. mcp:read maps to the read scopes and mcp:full adds the write ones.
// events:subscribe is never part of MCP access.
func MCPDelegatedScopes(mcpScope string) string {
	read := []string{"accounts:read", "media:read", "publications:read", "workspace:read"}
	if mcpScope != ScopeMCP {
		return strings.Join(read, " ")
	}
	full := slices.Concat(read, []string{"drafts:write", "media:write", "publications:cancel", "publications:publish", "publications:schedule"})
	slices.Sort(full)
	return strings.Join(full, " ")
}
