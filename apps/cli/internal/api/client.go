// Package api is the OpenPost CLI client for /api/v1.
package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/openpost/cli/internal/transport"
)

const defaultVersion = "dev"

var (
	versionMu     sync.RWMutex
	clientVersion = defaultVersion
)

func SetVersion(version string) {
	version = strings.TrimSpace(version)
	if version == "" {
		version = defaultVersion
	}
	versionMu.Lock()
	clientVersion = version
	versionMu.Unlock()
}

func Version() string {
	versionMu.RLock()
	defer versionMu.RUnlock()
	return clientVersion
}

// Client makes authenticated requests to an OpenPost instance.
type Client struct {
	BaseURL   string
	Token     string
	HTTP      *http.Client
	UserAgent string
	// UploadProgress, when set, receives bytes acknowledged and total bytes
	// during multipart media uploads.
	UploadProgress func(sent, total int64)
}

// New returns a client targeting baseURL with the given bearer token.
// Pass an empty token for unauthenticated calls (e.g. /health).
func New(baseURL, token string) *Client {
	return &Client{
		BaseURL:   strings.TrimRight(baseURL, "/"),
		Token:     token,
		HTTP:      &http.Client{Timeout: 60 * time.Second},
		UserAgent: "openpost-cli/" + Version(),
	}
}

// Error reports a failed API request.
type Error struct {
	StatusCode int    `json:"status"`
	ResetAt    string `json:"reset_at,omitempty"`
	Code       string `json:"code,omitempty"`
	Title      string `json:"title,omitempty"`
	Detail     string `json:"detail,omitempty"`
	Message    string `json:"message,omitempty"`
	Errors     []struct {
		Location string `json:"location,omitempty"`
		Message  string `json:"message"`
	} `json:"errors,omitempty"`
}

func responseError(status int, body []byte) *Error {
	var problem Error
	if err := json.Unmarshal(body, &problem); err != nil {
		problem = Error{Message: strings.TrimSpace(string(body))}
	}
	problem.StatusCode = status
	return &problem
}

func (e *Error) Error() string {
	for _, s := range []string{e.Detail, e.Message, e.Title} {
		if s != "" {
			return fmt.Sprintf("HTTP %d: %s", e.StatusCode, s)
		}
	}
	return fmt.Sprintf("HTTP %d", e.StatusCode)
}

func (c *Client) do(ctx context.Context, method, path string, body any, out any) error {
	_, err := c.send(ctx, method, path, body, out)
	return err
}

// responseMeta is the status and headers of a successful response, whose body
// send has already decoded and closed.
type responseMeta struct {
	StatusCode int
	Header     http.Header
}

func (c *Client) send(ctx context.Context, method, path string, body any, out any) (*responseMeta, error) {
	u, err := url.Parse(c.BaseURL + path)
	if err != nil {
		return nil, fmt.Errorf("invalid URL %s: %w", c.BaseURL+path, err)
	}
	if err := transport.ValidateURL(u); err != nil {
		return nil, err
	}
	var rdr io.Reader
	if body != nil {
		if r, ok := body.(io.Reader); ok {
			rdr = r
		} else if s, ok := body.(string); ok {
			rdr = strings.NewReader(s)
		} else {
			data, err := json.Marshal(body)
			if err != nil {
				return nil, fmt.Errorf("marshal request: %w", err)
			}
			rdr = bytes.NewReader(data)
		}
	}
	req, err := http.NewRequestWithContext(ctx, method, u.String(), rdr)
	if err != nil {
		return nil, err
	}
	if c.Token != "" {
		req.Header.Set("Authorization", "Bearer "+c.Token)
	}
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set("User-Agent", c.UserAgent)

	client := *c.HTTP
	client.CheckRedirect = transport.NoRedirect
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("request failed: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()

	respBody, err := transport.ReadResponse(resp)
	if err != nil {
		return nil, fmt.Errorf("read response: %w", err)
	}

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, responseError(resp.StatusCode, respBody)
	}

	meta := &responseMeta{StatusCode: resp.StatusCode, Header: resp.Header}
	if out == nil || len(respBody) == 0 {
		return meta, nil
	}
	if err := json.Unmarshal(respBody, out); err != nil {
		return nil, fmt.Errorf("decode response: %w", err)
	}
	return meta, nil
}

func (c *Client) GetJSON(ctx context.Context, path string, out any) error {
	return c.do(ctx, http.MethodGet, path, nil, out)
}

func (c *Client) PostJSON(ctx context.Context, path string, body, out any) error {
	return c.do(ctx, http.MethodPost, path, body, out)
}

func (c *Client) DeleteJSON(ctx context.Context, path string, out any) error {
	return c.do(ctx, http.MethodDelete, path, nil, out)
}

func doJSON[Resp any](ctx context.Context, c *Client, method, path string, body any) (*Resp, error) {
	var out Resp
	if err := c.do(ctx, method, path, body, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func listQuery(limit, offset int, filters map[string]string) url.Values {
	query := url.Values{}
	for name, value := range filters {
		if value != "" {
			query.Set(name, value)
		}
	}
	if limit > 0 {
		query.Set("limit", strconv.Itoa(limit))
	}
	if offset > 0 {
		query.Set("offset", strconv.Itoa(offset))
	}
	return query
}

func getList[T any](ctx context.Context, c *Client, path string, query url.Values) ([]T, error) {
	if len(query) > 0 {
		path += "?" + query.Encode()
	}
	var out []T
	if err := c.GetJSON(ctx, path, &out); err != nil {
		return nil, err
	}
	return out, nil
}

// ErrAuthRequired is returned when a call needs a token and none is set.
var ErrAuthRequired = errors.New("not logged in: run `openpost auth login <instance>` or set OPENPOST_TOKEN")

func (c *Client) CheckToken() error {
	if c.Token == "" {
		return ErrAuthRequired
	}
	return nil
}

// Health is the public /api/v1/health probe.
func (c *Client) Health(ctx context.Context) error {
	var out struct {
		Status string `json:"status"`
	}
	if err := c.GetJSON(ctx, "/api/v1/health", &out); err != nil {
		return err
	}
	if out.Status != "ok" {
		return fmt.Errorf("health: unexpected status %q", out.Status)
	}
	return nil
}

type Readiness struct {
	Status   string `json:"status"`
	Database string `json:"database"`
}

// Ready is the public /api/v1/ready dependency probe.
func (c *Client) Ready(ctx context.Context) (*Readiness, error) {
	var out Readiness
	if err := c.GetJSON(ctx, "/api/v1/ready", &out); err != nil {
		return nil, err
	}
	if out.Status != "ready" {
		return nil, fmt.Errorf("readiness: unexpected status %q", out.Status)
	}
	if out.Database != "ok" {
		return nil, fmt.Errorf("readiness: unexpected database status %q", out.Database)
	}
	return &out, nil
}
