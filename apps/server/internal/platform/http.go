package platform

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/openpost/backend/internal/netguard"
	"github.com/openpost/backend/internal/services/mediastore"
)

var httpClient = newDefaultHTTPClient()

type TransportFailureKind string

const (
	TransportFailureConnection TransportFailureKind = "connection"
	TransportFailureTimeout    TransportFailureKind = "timeout"
	TransportFailureCanceled   TransportFailureKind = "canceled"
)

// TransportError classifies a failed provider request without retaining the
// request URL, which may contain credentials in its query string.
type TransportError struct {
	Kind TransportFailureKind
	// cause keeps timeouts, cancellation and typed refusals matchable. Its text
	// never holds the request URL.
	cause error
}

func (e *TransportError) Error() string {
	if errors.Is(e.cause, mediastore.ErrObjectChanged) {
		return "provider request stopped: " + mediastore.ErrObjectChanged.Error()
	}
	switch e.Kind {
	case TransportFailureTimeout:
		return "provider request timed out"
	case TransportFailureCanceled:
		return "provider request was canceled"
	default:
		return "provider request transport failed"
	}
}

func (e *TransportError) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.cause
}

// SanitizeTransportError scrubs request URLs from a transport failure while
// preserving timeout, cancellation, and typed refusal matching.
func SanitizeTransportError(err error) *TransportError {
	return sanitizeTransportError(err)
}

func sanitizeTransportError(err error) *TransportError {
	sanitized := netguard.SanitizeError(err)
	// A changed file stopped this request, not the connection.
	if errors.Is(sanitized, context.Canceled) || errors.Is(sanitized, mediastore.ErrObjectChanged) {
		return &TransportError{Kind: TransportFailureCanceled, cause: sanitized}
	}
	if errors.Is(sanitized, context.DeadlineExceeded) {
		return &TransportError{Kind: TransportFailureTimeout, cause: sanitized}
	}
	var networkErr net.Error
	if errors.As(sanitized, &networkErr) && networkErr.Timeout() {
		return &TransportError{Kind: TransportFailureTimeout, cause: sanitized}
	}
	return &TransportError{Kind: TransportFailureConnection, cause: sanitized}
}

func newDefaultHTTPClient() *http.Client {
	policy := netguard.URLPolicy{Label: "provider URL", AllowedSchemes: []string{"https", "http"}, AllowCustomPorts: true}
	transport := netguard.NewTransport(policy)
	if certFile := strings.TrimSpace(os.Getenv("SSL_CERT_FILE")); certFile != "" {
		if certPEM, err := os.ReadFile(certFile); err == nil {
			roots, poolErr := x509.SystemCertPool()
			if poolErr != nil || roots == nil {
				roots = x509.NewCertPool()
			}
			if roots.AppendCertsFromPEM(certPEM) {
				tlsConfig := transport.TLSClientConfig
				if tlsConfig == nil {
					tlsConfig = &tls.Config{}
				} else {
					tlsConfig = tlsConfig.Clone()
				}
				tlsConfig.RootCAs = roots
				transport.TLSClientConfig = tlsConfig
			}
		}
	}
	return netguard.NewHTTPClient(30*time.Second, policy, netguard.WithTransport(transport))
}

// Give binary transfers the same ceiling as YouTube uploads. A shorter
// caller deadline still wins. Preserve the transport and redirect rules.
func mediaHTTPClient(base *http.Client) *http.Client {
	client := *base
	client.Timeout = 10 * time.Minute
	return &client
}

func doMediaRequest(ctx context.Context, method, url string, body io.Reader, headers map[string]string) ([]byte, error) {
	return doRequestWithClient(ctx, mediaHTTPClient(httpClient), method, url, body, headers)
}

// doUploadTargetRequest sends a binary upload to a provider-validated target
// without following redirects.
func doUploadTargetRequest(ctx context.Context, method string, target uploadTarget, body io.Reader, headers map[string]string) ([]byte, error) {
	respBody, _, err := sendUploadTargetRequest(ctx, method, target, body, headers)
	return respBody, err
}

// sendUploadTargetRequest sends a binary upload to a provider-validated target
// without following redirects and returns the response body and headers.
func sendUploadTargetRequest(ctx context.Context, method string, target uploadTarget, body io.Reader, headers map[string]string) ([]byte, http.Header, error) {
	if target.raw == "" {
		return nil, nil, errors.New("provider upload target is missing")
	}
	client := mediaHTTPClient(httpClient)
	client.CheckRedirect = func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}
	return sendProviderRequest(ctx, client, method, target.raw, body, headers)
}

// DoRequest executes an HTTP request and returns the response body.
// Non-2xx responses retain only status, stable provider code, and Retry-After.
func DoRequest(ctx context.Context, method, url string, body io.Reader, headers map[string]string) ([]byte, error) {
	return doRequestWithClient(ctx, httpClient, method, url, body, headers)
}

// DoRequestNoRedirect is for credential-bearing URLs whose redirect target
// must never receive the original request implicitly.
func DoRequestNoRedirect(ctx context.Context, method, url string, body io.Reader, headers map[string]string) ([]byte, error) {
	return requestWithoutRedirect(ctx, httpClient, method, url, body, headers)
}

func requestWithoutRedirect(ctx context.Context, base *http.Client, method, url string, body io.Reader, headers map[string]string) ([]byte, error) {
	client := *base
	client.CheckRedirect = func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}
	return doRequestWithClient(ctx, &client, method, url, body, headers)
}

func doRequestWithClient(ctx context.Context, client *http.Client, method, url string, body io.Reader, headers map[string]string) ([]byte, error) {
	respBody, _, err := sendProviderRequest(ctx, client, method, url, body, headers)
	if err != nil {
		return nil, err
	}
	return respBody, nil
}

// sendProviderRequest returns the bounded body and headers. A non-2xx status
// also returns the body so a provider can refine the *HTTPError it carries.
func sendProviderRequest(ctx context.Context, client *http.Client, method, url string, body io.Reader, headers map[string]string) ([]byte, http.Header, error) {
	req, err := http.NewRequestWithContext(ctx, method, url, body)
	if err != nil {
		return nil, nil, fmt.Errorf("creating request: %w", netguard.SanitizeError(err))
	}
	if media, ok := body.(*mediaBody); ok {
		req.ContentLength, req.GetBody = media.size, media.reopen
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}

	resp, err := client.Do(req)
	if err != nil {
		return nil, nil, sanitizeTransportError(err)
	}
	defer resp.Body.Close()

	respBody, err := readProviderBody(resp)
	// A truncated or oversized error document cannot undo the HTTP refusal.
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return respBody, resp.Header, NewHTTPError(resp.StatusCode, resp.Header, respBody)
	}
	if err != nil {
		if isResponseTooLarge(err) {
			return nil, nil, err
		}
		return nil, nil, fmt.Errorf("reading response: %w", err)
	}
	return respBody, resp.Header, nil
}

// maxProviderResponseBytes is the default bound for provider response bodies.
// Provider API responses are small JSON or metadata payloads; anything larger
// indicates a misbehaving or compromised endpoint, so it is rejected before
// it can exhaust memory.
const maxProviderResponseBytes = 16 * 1024 * 1024

// responseTooLargeError reports a provider body over the bound. Its message
// keeps the historical "provider response exceeds N bytes" shape so every
// provider surfaces the same failure.
type responseTooLargeError struct {
	limit int
}

func (e *responseTooLargeError) Error() string {
	return fmt.Sprintf("provider response exceeds %d bytes", e.limit)
}

func isResponseTooLarge(err error) bool {
	var tooLarge *responseTooLargeError
	return errors.As(err, &tooLarge)
}

// readProviderBody reads a provider response body bounded by
// maxProviderResponseBytes. I/O failures are returned unwrapped so callers
// keep their existing error prefixes; oversized bodies return a
// *responseTooLargeError that callers must pass through unchanged to preserve
// the shared error shape.
func readProviderBody(resp *http.Response) ([]byte, error) {
	body, err := netguard.ReadBounded(resp.Body, maxProviderResponseBytes)
	if errors.Is(err, netguard.ErrResponseTooLarge) {
		return nil, &responseTooLargeError{limit: maxProviderResponseBytes}
	}
	return body, err
}

// DoJSON marshals payload to JSON, sets Content-Type, and calls DoRequest.
func DoJSON(ctx context.Context, method, url string, payload any, headers map[string]string) ([]byte, error) {
	body, headers, err := jsonRequestBody(payload, headers)
	if err != nil {
		return nil, err
	}
	return DoRequest(ctx, method, url, body, headers)
}

// jsonRequestBody marshals a non-nil payload and defaults Content-Type to JSON.
func jsonRequestBody(payload any, headers map[string]string) (io.Reader, map[string]string, error) {
	var body io.Reader
	if payload != nil {
		data, err := json.Marshal(payload)
		if err != nil {
			return nil, nil, fmt.Errorf("marshaling JSON: %w", err)
		}
		body = bytes.NewReader(data)
	}
	return body, withContentType(headers, contentTypeJSON, false), nil
}

// Headers may be reused across requests. A multipart boundary belongs to
// exactly one body, while JSON and form encodings allow a caller override.
func withContentType(headers map[string]string, value string, replace bool) map[string]string {
	result := make(map[string]string, len(headers)+1)
	for key, v := range headers {
		if strings.EqualFold(key, headerContentType) {
			if !replace {
				return headers
			}
			continue
		}
		result[key] = v
	}
	result[headerContentType] = value
	return result
}

// DoBearerJSON executes a JSON request with bearer auth and decodes the response.
func DoBearerJSON[T any](ctx context.Context, method, url, accessToken string, payload any, label string) (*T, error) {
	respBody, err := DoJSON(ctx, method, url, payload, map[string]string{
		headerAuthorization: bearerPrefix + accessToken,
	})
	return decodeJSONResponse[T](respBody, err, label)
}

func decodeJSONResponse[T any](body []byte, requestErr error, label string) (*T, error) {
	if requestErr != nil {
		return nil, requestErr
	}
	var result T
	if err := json.Unmarshal(body, &result); err != nil {
		return nil, fmt.Errorf("decoding %s: %w", label, err)
	}
	return &result, nil
}

// DoMultipart streams a single file with related form fields using a known
// Content-Length and never buffers the file payload in memory.
func DoMultipart(ctx context.Context, url string, fieldName string, reader io.Reader, filename string, extraFields map[string]string, headers map[string]string) ([]byte, error) {
	spool, err := spoolMedia(reader, 0, maxMediaFile)
	if err != nil {
		return nil, fmt.Errorf("copying file data: %w", err)
	}
	defer spool.close()
	body, contentType, err := spool.multipart(fieldName, filename, extraFields)
	if err != nil {
		return nil, err
	}
	return doMediaRequest(ctx, http.MethodPost, url, body, withContentType(headers, contentType, true))
}

// DoFormURLEncoded encodes values as application/x-www-form-urlencoded and calls DoRequest.
func DoFormURLEncoded(ctx context.Context, method, url string, values map[string]string, headers map[string]string) ([]byte, error) {
	headers = withContentType(headers, contentTypeForm, false)

	body := encodeFormValues(values)
	return DoRequest(ctx, method, url, bytes.NewReader(body), headers)
}

// DoFormURLEncodedValues encodes url.Values (supports duplicate keys) and calls DoRequest.
func DoFormURLEncodedValues(ctx context.Context, method, url string, values url.Values, headers map[string]string) ([]byte, error) {
	headers = withContentType(headers, contentTypeForm, false)

	return DoRequest(ctx, method, url, strings.NewReader(values.Encode()), headers)
}

func encodeFormValues(values map[string]string) []byte {
	v := url.Values{}
	for k, val := range values {
		v.Set(k, val)
	}
	return []byte(v.Encode())
}
