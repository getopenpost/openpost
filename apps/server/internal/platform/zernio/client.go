// Package zernio implements the API-key-backed publishing path for workspace accounts.
package zernio

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/openpost/backend/internal/bounded"
	"github.com/openpost/backend/internal/netguard"
	"github.com/openpost/backend/internal/platform"
)

const api = "https://api.zernio.com/v2"

var (
	ErrUnauthorized = errors.New("invalid Zernio API key")
	ErrForbidden    = errors.New("insufficient Zernio access")
	errResponse     = errors.New("invalid Zernio response")
	errRequest      = errors.New("request to Zernio failed")
	identifier      = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,128}$`)
)

type Client struct {
	http   *http.Client
	policy netguard.URLPolicy
	// syncPauses holds, by account, until when Zernio wants no further sync.
	syncPauses sync.Map
	// rejected is set by OnRejected.
	rejected func(key string)
}

func New() *Client {
	policy := netguard.URLPolicy{AllowedSchemes: []string{"https"}}
	client := netguard.NewHTTPClient(60*time.Second, policy, netguard.WithNoRedirects())
	return &Client{http: client, policy: policy}
}

// OnRejected sets who hears each key that Zernio calls invalid.
func (c *Client) OnRejected(rejected func(key string)) *Client {
	c.rejected = rejected
	return c
}

func (c *Client) publicURL(ctx context.Context, raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.User != nil || u.Fragment != "" {
		return false
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	return netguard.ValidateURL(ctx, u, c.policy) == nil
}

func (c *Client) get(ctx context.Context, key, path string, out any) error {
	_, err := c.call(ctx, key, http.MethodGet, path, "", nil, out)
	return err
}

// Only fixed API paths receive the bearer. Provider error bodies never cross
// this boundary, and transport errors lose their URLs, which may be signed.
func (c *Client) call(ctx context.Context, key, method, path, idempotency string, payload, out any) (string, error) {
	if key == "" || strings.ContainsAny(key, " \t\r\n") {
		return "", ErrUnauthorized
	}
	var body io.Reader
	if payload != nil {
		data, err := json.Marshal(payload)
		if err != nil {
			return "", errRequest
		}
		body = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, api+path, body)
	if err != nil {
		return "", errRequest
	}
	req.Header.Set("Authorization", "Bearer "+key)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if idempotency != "" {
		req.Header.Set("Idempotency-Key", idempotency)
		req.GetBody = nil // The durable fence owns retries, including on stale connections.
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return "", errors.Join(errRequest, platform.SanitizeTransportError(err))
	}
	defer resp.Body.Close()
	if err := responseError(resp); err != nil {
		if c.rejected != nil && errors.Is(err, ErrUnauthorized) {
			c.rejected(key)
		}
		return "", err
	}
	const limit = 2 << 20
	data, err := bounded.Prefix(resp.Body, limit+1)
	location := resp.Header.Get("Location")
	if err != nil || len(data) > limit || json.Unmarshal(data, out) != nil {
		return location, errResponse
	}
	return location, nil
}

// refusal keeps the documented error code next to the sentinel that write
// safety depends on. Reads use the code to say what went wrong.
type refusal struct {
	error
	status int
	code   string
}

func (r *refusal) Unwrap() error { return r.error }

// readError exposes the reason for a refused read. Only an account that needs
// a new sign-in is reported as unauthorized, whichever status carried it.
func readError(err error) error {
	var refused *refusal
	if !errors.As(err, &refused) {
		return err
	}
	status := refused.status
	switch refused.code {
	case "reconnect_required", "account_reconnect_required", "account_disconnected", "account_parked", "account_restricted":
		status = http.StatusUnauthorized
	}
	return errors.Join(err, &platform.HTTPError{StatusCode: status, Code: refused.code})
}

var errorCode = regexp.MustCompile(`^[a-z_]{1,64}$`)

// responseCode reads only the machine code. Messages can quote user content.
func responseCode(resp *http.Response) string {
	var failure struct{ Error struct{ Code string } }
	if json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&failure) != nil || !errorCode.MatchString(failure.Error.Code) {
		return ""
	}
	return failure.Error.Code
}

func responseError(resp *http.Response) error {
	switch resp.StatusCode {
	case http.StatusUnauthorized:
		// Zernio also uses 401 for a disconnected social account. Never
		// revoke a workspace key on the platform's own credential failure.
		if code := responseCode(resp); code != "" && code != "invalid_credentials" {
			return &refusal{ErrForbidden, resp.StatusCode, code}
		}
		return ErrUnauthorized
	case http.StatusForbidden:
		return &refusal{ErrForbidden, resp.StatusCode, responseCode(resp)}
	case http.StatusConflict, http.StatusUnprocessableEntity:
		// Zernio also answers these about an earlier request: a key in flight,
		// a key reused for another body, or the same content within 24 hours.
		// Only the codes below prove that nothing was published.
		code := responseCode(resp)
		switch code {
		case "account_parked", "account_reconnect_required", "account_restricted", "workspace_deletion_scheduled":
			return &refusal{ErrForbidden, resp.StatusCode, code}
		case "invalid_field_value":
			return &platform.HTTPError{StatusCode: resp.StatusCode, Code: code}
		}
		return &refusal{errRequest, resp.StatusCode, code}
	case http.StatusOK, http.StatusCreated, http.StatusAccepted:
		return nil
	default:
		err := platform.NewHTTPError(resp.StatusCode, resp.Header, nil)
		var failure *platform.HTTPError
		if errors.As(err, &failure) {
			failure.Code = responseCode(resp)
		}
		return err
	}
}
