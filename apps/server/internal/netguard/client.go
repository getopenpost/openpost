package netguard

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	// DefaultTimeout bounds outbound HTTP requests when a caller does not
	// supply a specific timeout.
	DefaultTimeout = 30 * time.Second

	// DefaultMaxRedirects is the default redirect hop limit for outbound clients.
	DefaultMaxRedirects = 5
)

var (
	// ErrTooManyRedirects reports a redirect chain longer than the caller's bound.
	ErrTooManyRedirects = errors.New("too many redirects")

	// ErrRedirectDisallowedMethod reports a redirect on a request whose method
	// is neither GET nor HEAD.
	ErrRedirectDisallowedMethod = errors.New("redirect is only allowed for GET and HEAD requests")

	// ErrCrossOriginRedirect reports a redirect that changed scheme, host, or port
	// when cross-origin redirects are not permitted.
	ErrCrossOriginRedirect = errors.New("redirect changed origin")

	// ErrRedirectCredentials reports a redirect target carrying URL userinfo.
	ErrRedirectCredentials = errors.New("redirect URL must not include credentials")
)

type redirectOriginMode int

const (
	redirectOriginDefault redirectOriginMode = iota
	redirectOriginSameOnly
	redirectOriginAllowPublicGET
)

type clientConfig struct {
	maxRedirects int
	noRedirects  bool
	noTimeout    bool
	originMode   redirectOriginMode
	transport    http.RoundTripper
}

// ClientOption configures safe outbound HTTP clients constructed by netguard.
type ClientOption func(*clientConfig)

// WithMaxRedirects sets the maximum number of redirects followed by the client.
// Values <= 0 allow zero redirects.
func WithMaxRedirects(limit int) ClientOption {
	return func(cfg *clientConfig) {
		if limit < 0 {
			limit = 0
		}
		cfg.maxRedirects = limit
	}
}

// WithNoRedirects disables following redirects and returns the 3xx response to
// the caller instead.
func WithNoRedirects() ClientOption {
	return func(cfg *clientConfig) {
		cfg.noRedirects = true
	}
}

// WithNoTimeout explicitly disables http.Client.Timeout for long-lived streams
// whose lifetime is bounded by per-request contexts instead.
func WithNoTimeout() ClientOption {
	return func(cfg *clientConfig) {
		cfg.noTimeout = true
	}
}

// WithTransport overrides the client's HTTP transport while retaining netguard's
// timeout and redirect policy.
func WithTransport(transport http.RoundTripper) ClientOption {
	return func(cfg *clientConfig) {
		cfg.transport = transport
	}
}

// WithClientTransport reuses the transport already configured on base while
// retaining netguard's timeout and redirect policy.
func WithClientTransport(base *http.Client) ClientOption {
	return func(cfg *clientConfig) {
		if base != nil {
			cfg.transport = base.Transport
		}
	}
}

// WithSameOriginRedirects restricts every redirect to the original scheme,
// host, and effective port even for requests without recognized credential headers.
func WithSameOriginRedirects() ClientOption {
	return func(cfg *clientConfig) {
		cfg.originMode = redirectOriginSameOnly
	}
}

// WithCrossOriginGETRedirects permits plain uncredentialed GET and HEAD
// requests on a fixed-host client to follow redirects across origins while
// still blocking cross-origin redirects for requests carrying credentials or a
// body and blocking all non-GET/HEAD redirects.
func WithCrossOriginGETRedirects() ClientOption {
	return func(cfg *clientConfig) {
		cfg.originMode = redirectOriginAllowPublicGET
	}
}

// CloneDefaultTransport returns a fresh clone of http.DefaultTransport for
// callers that need custom transport tuning without constructing a bare literal.
func CloneDefaultTransport() *http.Transport {
	return http.DefaultTransport.(*http.Transport).Clone()
}

type defaultRoundTripper struct{}

func (defaultRoundTripper) RoundTrip(req *http.Request) (*http.Response, error) {
	rt := http.DefaultTransport
	if rt == nil {
		return nil, errors.New("default HTTP transport is not configured")
	}
	return rt.RoundTrip(req)
}

// DefaultRoundTripper returns a reusable RoundTripper that looks up
// http.DefaultTransport per request so connection pools stay shared and tests
// replacing http.DefaultTransport intercept calls without per-request cloning.
func DefaultRoundTripper() http.RoundTripper {
	return defaultRoundTripper{}
}

// NewHTTPClient builds an outbound HTTP client for addresses chosen outside
// OpenPost. By default it enforces the SSRF URLPolicy at dial and redirect time,
// bounds overall request time, caps redirects at DefaultMaxRedirects (5),
// follows redirects only for GET and HEAD, strips Referer on every redirect,
// and refuses cross-origin redirects when the original request carried
// credentials, a signature, or a body.
func NewHTTPClient(timeout time.Duration, policy URLPolicy, opts ...ClientOption) *http.Client {
	cfg := defaultClientConfig(opts)
	transport := cfg.transport
	if transport == nil {
		transport = NewTransport(policy)
	}
	pinOrigin := cfg.originMode == redirectOriginSameOnly
	validator := func(ctx context.Context, target *url.URL) error {
		return ValidateURL(ctx, target, policy)
	}
	return &http.Client{
		Timeout:       resolveTimeout(timeout, cfg.noTimeout),
		Transport:     transport,
		CheckRedirect: buildRedirectPolicy(cfg, pinOrigin, validator),
	}
}

// NewFixedHostClient builds an outbound HTTP client for fixed hosts chosen by
// OpenPost (such as GitHub, X, Discord, Telegram, or AI providers). By default
// it leaves Transport nil so http.DefaultTransport is looked up per request,
// enforces an overall timeout, caps redirects at DefaultMaxRedirects (5),
// allows redirects only for GET and HEAD, strips Referer on every redirect,
// and refuses all cross-origin redirects.
func NewFixedHostClient(timeout time.Duration, opts ...ClientOption) *http.Client {
	cfg := defaultClientConfig(opts)
	pinOrigin := cfg.originMode != redirectOriginAllowPublicGET
	return &http.Client{
		Timeout:       resolveTimeout(timeout, cfg.noTimeout),
		Transport:     cfg.transport,
		CheckRedirect: buildRedirectPolicy(cfg, pinOrigin, nil),
	}
}

func defaultClientConfig(opts []ClientOption) clientConfig {
	cfg := clientConfig{maxRedirects: DefaultMaxRedirects}
	for _, opt := range opts {
		if opt != nil {
			opt(&cfg)
		}
	}
	return cfg
}

func resolveTimeout(timeout time.Duration, noTimeout bool) time.Duration {
	if noTimeout {
		return 0
	}
	if timeout <= 0 {
		return DefaultTimeout
	}
	return timeout
}

func buildRedirectPolicy(cfg clientConfig, pinOrigin bool, validator func(context.Context, *url.URL) error) func(*http.Request, []*http.Request) error {
	if cfg.noRedirects {
		return func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		}
	}
	return func(req *http.Request, via []*http.Request) error {
		if req != nil {
			// Go sets Referer to the previous URL before calling CheckRedirect,
			// which can leak query tokens or signed URLs to redirect targets.
			req.Header.Del("Referer")
		}
		if len(via) > cfg.maxRedirects {
			return ErrTooManyRedirects
		}
		if req == nil || req.URL == nil {
			return ErrCrossOriginRedirect
		}
		if req.URL.User != nil {
			return ErrRedirectCredentials
		}
		if len(via) > 0 {
			original := via[0]
			if !sameOrigin(original.URL, req.URL) && (pinOrigin || requestHasSensitiveData(original)) {
				return ErrCrossOriginRedirect
			}
			if !isSafeRedirectMethod(original.Method) {
				return ErrRedirectDisallowedMethod
			}
		}
		if !isSafeRedirectMethod(req.Method) {
			return ErrRedirectDisallowedMethod
		}
		if validator != nil {
			return validator(req.Context(), req.URL)
		}
		return nil
	}
}

func isSafeRedirectMethod(method string) bool {
	return method == http.MethodGet || method == http.MethodHead || method == ""
}

func sameOrigin(a, b *url.URL) bool {
	if a == nil || b == nil {
		return false
	}
	return strings.EqualFold(a.Scheme, b.Scheme) &&
		strings.EqualFold(a.Hostname(), b.Hostname()) &&
		effectivePort(a) == effectivePort(b)
}

func effectivePort(u *url.URL) string {
	if p := u.Port(); p != "" {
		return p
	}
	return defaultPort(strings.ToLower(u.Scheme))
}

func requestHasSensitiveData(req *http.Request) bool {
	if req == nil {
		return false
	}
	if req.URL != nil && req.URL.User != nil {
		return true
	}
	if req.Body != nil && req.Body != http.NoBody {
		return true
	}
	return hasSensitiveHeader(req.Header)
}

func hasSensitiveHeader(headers http.Header) bool {
	for name, values := range headers {
		if len(values) == 0 {
			continue
		}
		if isSensitiveHeaderName(name) {
			return true
		}
	}
	return false
}

var sensitiveHeaderReplacer = strings.NewReplacer("-", "", "_", "", ".", "")

func isSensitiveHeaderName(name string) bool {
	normalized := strings.ToLower(sensitiveHeaderReplacer.Replace(name))
	for _, token := range []string{
		"authorization",
		"cookie",
		"token",
		"secret",
		"apikey",
		"signature",
		"credential",
		"password",
		"privatekey",
		"hmac",
	} {
		if strings.Contains(normalized, token) {
			return true
		}
	}
	return false
}
