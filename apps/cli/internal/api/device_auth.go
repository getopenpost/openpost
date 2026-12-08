package api

import (
	"context"
	"net/http"
	"net/url"
	"time"
)

// Me fetches the authenticated user profile.
func (c *Client) Me(ctx context.Context) (*Me, error) {
	return doJSON[Me](ctx, c, http.MethodGet, "/api/v1/auth/me", nil)
}

type Me struct {
	ID        string    `json:"id"`
	Email     string    `json:"email"`
	CreatedAt time.Time `json:"created_at"`
}

type CLIAuthStartInput struct {
	ClientName      string `json:"client_name"`
	ClientVersion   string `json:"client_version"`
	ClientOS        string `json:"client_os"`
	RequestedScopes string `json:"requested_scopes"`
}

type CLIAuthStartOutput struct {
	DeviceCode      string `json:"device_code"`
	UserCode        string `json:"user_code"`
	VerificationURL string `json:"verification_url"`
	ExpiresIn       int    `json:"expires_in"`
	Interval        int    `json:"interval"`
}

// StartCLIAuth begins a CLI device-flow session.
func (c *Client) StartCLIAuth(ctx context.Context, in CLIAuthStartInput) (*CLIAuthStartOutput, error) {
	return doJSON[CLIAuthStartOutput](ctx, c, http.MethodPost, "/api/v1/cli/auth/start", in)
}

type CLIAuthPollInput struct {
	DeviceCode string `json:"device_code"`
}

type CLIAuthPollOutput struct {
	Status    string    `json:"status"` // authorization_pending, approved, access_denied, expired_token
	Token     string    `json:"token,omitempty"`
	TokenID   string    `json:"token_id,omitempty"`
	ExpiresAt time.Time `json:"expires_at,omitempty"`
}

// PollCLIAuth reports the current status of a pending CLI device-flow.
func (c *Client) PollCLIAuth(ctx context.Context, deviceCode string) (*CLIAuthPollOutput, error) {
	return doJSON[CLIAuthPollOutput](ctx, c, http.MethodPost, "/api/v1/cli/auth/poll", CLIAuthPollInput{DeviceCode: deviceCode})
}

type Token struct {
	ID          string     `json:"id"`
	Name        string     `json:"name"`
	TokenPrefix string     `json:"token_prefix"`
	Scope       string     `json:"scope"`
	WorkspaceID string     `json:"workspace_id"`
	ExpiresAt   *time.Time `json:"expires_at,omitempty"`
	LastUsedAt  *time.Time `json:"last_used_at,omitempty"`
	RevokedAt   *time.Time `json:"revoked_at,omitempty"`
	CreatedAt   time.Time  `json:"created_at"`
}

func (c *Client) ListAPITokens(ctx context.Context) ([]Token, error) {
	return doJSONSlice[Token](ctx, c, http.MethodGet, "/api/v1/api-tokens", nil)
}

func (c *Client) RevokeAPIToken(ctx context.Context, id string) error {
	return c.DeleteJSON(ctx, "/api/v1/api-tokens/"+url.PathEscape(id), nil)
}
