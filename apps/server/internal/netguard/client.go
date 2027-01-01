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
	// ErrRedirectDisallowedMethod reports a redirect on a request whose method
	// is neither GET nor HEAD.
	ErrRedirectDisallowedMethod = errors.New("redirect is only allowed for GET and HEAD requests")

	// ErrCrossOriginRedirect reports a redirect that changed scheme, host, or port
	// when cross-origin redirects are not permitted.
	ErrCrossOriginRedirect = errors.New("redirect changed origin")

	// ErrRedirectCredentials reports a redirect target carrying URL userinfo.
	ErrRedirectCredentials = errors.New("redirect URL must not include credentials")
)

type clientConfig struct {
	maxRedirects      int
	noRedirects       bool
	noTimeout         bool
	transport         http.RoundTripper
	redirectValidator func(context.Context, *url.URL) error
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

// WithRedirectValidator replaces the per-hop URL validator run after the
// redirect count, method, and origin checks pass.
func WithRedirectValidator(validator func(context.Context, *url.URL) error) ClientOption {
	return func(cfg *clientConfig) {
		cfg.redirectValidator = validator
	}
}

// CloneDefaultTransport returns a fresh clone of http.DefaultTransport for
// callers that need custom transport tuning without constructing a bare literal.
func CloneDefaultTransport() *http.Transport {
	if transport, ok := http.DefaultTransport.(*http.Transport); ok && transport != nil {
		return transport.Clone()
	}
	return &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          100,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   10 * time.Second,
		ExpectContinueTimeout: 1 * time.Second,
	}
}

func defaultFixedHostTransport() http.RoundTripper {
	if transport, ok := http.DefaultTransport.(*http.Transport); ok && transport != nil {
		return transport.Clone()
	}
	return http.DefaultTransport
}

// NewHTTPClient builds an outbound HTTP client for addresses chosen outside
// OpenPost. By default it enforces the SSRF URLPolicy at dial and redirect time,
// bounds overall request time, caps redirects at DefaultMaxRedirects (5),
// follows redirects only for GET and HEAD, and refuses cross-origin redirects
// when the original request carried credentials, a signature, or a body.
func NewHTTPClient(timeout time.Duration, policy URLPolicy, opts ...ClientOption) *http.Client {
	cfg := defaultClientConfig(opts)
	transport := cfg.transport
	if transport == nil {
		transport = NewTransport(policy)
	}
	validator := cfg.redirectValidator
	if validator == nil {
		validator = func(ctx context.Context, target *url.URL) error {
			return ValidateURL(ctx, target, policy)
		}
	}
	return &http.Client{
		Timeout:       resolveTimeout(timeout, cfg.noTimeout),
		Transport:     transport,
		CheckRedirect: buildRedirectPolicy(cfg, false, validator),
	}
}

// NewFixedHostClient builds an outbound HTTP client for fixed hosts chosen by
// OpenPost (such as GitHub, X, Discord, Telegram, or AI providers). By default
// it enforces an overall timeout, caps redirects at DefaultMaxRedirects (5),
// allows redirects only for GET and HEAD, and refuses all cross-origin redirects.
func NewFixedHostClient(timeout time.Duration, opts ...ClientOption) *http.Client {
	cfg := defaultClientConfig(opts)
	transport := cfg.transport
	if transport == nil {
		transport = defaultFixedHostTransport()
	}
	return &http.Client{
		Timeout:       resolveTimeout(timeout, cfg.noTimeout),
		Transport:     transport,
		CheckRedirect: buildRedirectPolicy(cfg, true, cfg.redirectValidator),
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
	if req.URL != nil {
		if req.URL.User != nil || hasSensitiveQuery(req.URL) {
			return true
		}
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

func hasSensitiveQuery(u *url.URL) bool {
	if u == nil || u.RawQuery == "" {
		return false
	}
	for key := range u.Query() {
		normalized := strings.ToLower(sensitiveHeaderReplacer.Replace(key))
		switch normalized {
		case "accesstoken", "token", "apikey", "key", "secret", "clientsecret", "signature", "sig", "password":
			return true
		}
	}
	return false
}
