package api

import (
	"context"
	"net/http"
	"time"
)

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

func (c *Client) PollCLIAuth(ctx context.Context, deviceCode string) (*CLIAuthPollOutput, error) {
	return doJSON[CLIAuthPollOutput](ctx, c, http.MethodPost, "/api/v1/cli/auth/poll", CLIAuthPollInput{DeviceCode: deviceCode})
}

// Logout ends the token the client uses and returns what the server ended. An
// older server keeps the token and leaves that empty.
func (c *Client) Logout(ctx context.Context) (string, error) {
	out, err := doJSON[struct {
		Ended string `json:"ended"`
	}](ctx, c, http.MethodPost, "/api/v1/auth/logout", nil)
	if err != nil {
		return "", err
	}
	return out.Ended, nil
}
