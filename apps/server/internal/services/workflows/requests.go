package workflows

import (
	"context"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/openpost/backend/internal/bounded"
	"github.com/openpost/backend/internal/bytebudget"
	"github.com/openpost/backend/internal/netguard"
)

const maxResponseDiagnosticHeaderBytes = 256

// maxWorkflowRedirects preserves the historical len(via) >= 5 redirect bound:
// four redirects are followed and the fifth is refused.
const maxWorkflowRedirects = 4

var headerNamePattern = regexp.MustCompile("^[!#$%&'*+.^_`|~0-9a-zA-Z-]+$")

var forbiddenHeaderNames = []string{
	"host", "content-length", "connection", "transfer-encoding", "upgrade",
	"proxy-authorization", "proxy-connection", "te", "trailer",
}

func forbiddenHeader(name string) bool {
	for _, forbidden := range forbiddenHeaderNames {
		if strings.EqualFold(name, forbidden) {
			return true
		}
	}
	return false
}

func normalizeIdentifier(name string) string {
	return strings.Map(func(r rune) rune {
		if r == '-' || r == '_' || r == '.' {
			return -1
		}
		return unicode.ToLower(r)
	}, name)
}

func secretHeader(name string) bool {
	name = normalizeIdentifier(name)
	return strings.Contains(name, "authorization") || strings.Contains(name, "cookie") || strings.Contains(name, "token") || strings.Contains(name, "secret") || strings.Contains(name, "apikey")
}

func stringMap(value any) (map[string]string, error) {
	if value == nil || value == "" {
		return map[string]string{}, nil
	}
	switch raw := value.(type) {
	case map[string]string:
		if len(raw) > 50 {
			return nil, errors.New("enter a JSON object with at most 50 text values")
		}
		return maps.Clone(raw), nil
	case map[string]any:
		if len(raw) > 50 {
			return nil, errors.New("enter a JSON object with at most 50 text values")
		}
		fields := make(map[string]string, len(raw))
		for k, v := range raw {
			if v == nil {
				fields[k] = ""
				continue
			}
			text, ok := v.(string)
			if !ok {
				return nil, errors.New("enter a JSON object with at most 50 text values")
			}
			fields[k] = text
		}
		return fields, nil
	case string:
		var fields map[string]string
		if json.Unmarshal([]byte(raw), &fields) != nil || fields == nil || len(fields) > 50 {
			return nil, errors.New("enter a JSON object with at most 50 text values")
		}
		return fields, nil
	default:
		return nil, errors.New("enter a JSON object with at most 50 text values")
	}
}

func (s *Service) request(ctx context.Context, workspaceID, key string, inputs map[string]any) (map[string]any, error) {
	timeout, err := requestTimeout(inputs)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	request, err := s.prepareHTTPRequest(ctx, key, inputs)
	if err != nil {
		return nil, err
	}
	secret, err := s.authorizeRequest(ctx, workspaceID, request, textInput(inputs, "connection_id"))
	if err != nil {
		return nil, err
	}
	client := *s.client
	client.CheckRedirect = func(next *http.Request, via []*http.Request) error {
		if err := netguard.SameHostHTTPSRedirectPolicy(next, via, maxWorkflowRedirects, secret != ""); err != nil {
			if errors.Is(err, netguard.ErrTooManyRedirects) {
				return errors.New("too many redirects")
			}
			return errors.New("credentialed redirects must stay on the same HTTPS host")
		}
		return netguard.ValidateURL(next.Context(), next.URL, s.urlPolicy)
	}
	response, err := client.Do(request)
	if err != nil {
		return nil, errors.New("request did not complete; inspect the remote service before starting another run")
	}
	defer response.Body.Close()
	return decodeHTTPResponse(response, secret, textInput(inputs, "response_format"))
}

func requestTimeout(inputs map[string]any) (time.Duration, error) {
	timeout := 20.0
	var err error
	if value, ok := inputs["timeout"]; ok {
		timeout, err = number(value)
	}
	if err != nil || timeout < 1 || timeout > 30 {
		return 0, errors.New("request timeout must be between 1 and 30 seconds")
	}
	return time.Duration(timeout * float64(time.Second)), nil
}

func (s *Service) prepareHTTPRequest(ctx context.Context, key string, inputs map[string]any) (*http.Request, error) {
	if err := validateInlineCredentials(inputs); err != nil {
		return nil, err
	}
	address, err := url.Parse(textInput(inputs, "url"))
	if err != nil || address.User != nil {
		return nil, errors.New("enter an HTTP or HTTPS URL without credentials")
	}
	if err := netguard.ValidateURL(ctx, address, s.urlPolicy); err != nil {
		return nil, errors.New("request URL must resolve to a public HTTP or HTTPS address")
	}
	method := textInput(inputs, "method")
	if !slices.Contains([]string{http.MethodGet, http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete, http.MethodHead, http.MethodOptions}, method) {
		return nil, errors.New("unsupported HTTP method")
	}
	query, err := stringMap(inputs["query"])
	if err != nil {
		return nil, err
	}
	params := address.Query()
	for k, v := range query {
		params.Set(k, v)
	}
	encodedQuery, err := bytebudget.URLEncodeQuery(bytebudget.NewScoped("step", maxResolvedStepInputBytes), params)
	if err != nil {
		return nil, stepInputLimitError(err)
	}
	address.RawQuery = encodedQuery
	request, err := http.NewRequestWithContext(ctx, method, address.String(), strings.NewReader(textInput(inputs, "body")))
	if err != nil {
		return nil, errors.New("invalid request")
	}
	request.Header.Set("User-Agent", "OpenPost-Workflows")
	request.Header.Set("Idempotency-Key", key)
	if err := setRequestHeaders(request, inputs["headers"]); err != nil {
		return nil, err
	}
	return request, nil
}

func setRequestHeaders(request *http.Request, value any) error {
	headers, err := stringMap(value)
	if err != nil {
		return err
	}
	for name, value := range headers {
		if !headerNamePattern.MatchString(name) || forbiddenHeader(name) || strings.ContainsAny(value, "\r\n") {
			return errors.New("request contains an invalid header")
		}
		if secretHeader(name) {
			return errors.New("store authentication headers in Connections instead of the workflow")
		}
		request.Header.Set(name, value)
	}
	return nil
}

func (s *Service) authorizeRequest(ctx context.Context, workspaceID string, request *http.Request, id string) (string, error) {
	address := request.URL
	secret := ""
	if id != "" {
		var connection connectionRecord
		if err := s.db.NewSelect().Model(&connection).Where("id = ? AND workspace_id = ?", id, workspaceID).Scan(ctx); err != nil {
			return "", errors.New("request connection is unavailable")
		}
		if address.Scheme != "https" || address.Hostname() != connection.Host || address.Port() != "" {
			return "", errors.New("request credentials require their configured HTTPS host")
		}
		if s.encryptor == nil {
			return "", errors.New("credential storage is unavailable")
		}
		var err error
		secret, err = s.encryptor.Decrypt(connection.Ciphertext)
		if err != nil {
			return "", errors.New("request credentials could not be decrypted")
		}
		switch connection.Kind {
		case "bearer":
			request.Header.Set("Authorization", "Bearer "+secret)
		case "header":
			request.Header.Set(connection.HeaderName, secret)
		case "basic":
			request.Header.Set("Authorization", "Basic "+base64.StdEncoding.EncodeToString([]byte(secret)))
		default:
			return "", errors.New("choose an HTTP request connection")
		}
	}
	return secret, nil
}

func decodeHTTPResponse(response *http.Response, secret, format string) (map[string]any, error) {
	raw, err := bounded.Prefix(response.Body, maxHTTPResponseBytes+1)
	if err != nil || int64(len(raw)) > maxHTTPResponseBytes {
		return nil, httpResponseLimitError(bytebudget.ErrExceeded)
	}
	variants, err := secretRedactionVariants(secret)
	if err != nil {
		return nil, httpResponseLimitError(err)
	}
	// Leave headroom inside maxStepOutputBytes for status, safe headers, and
	// small secret-redaction replacements so a 256 KiB response always fits.
	maxBodyBytes := maxStepOutputBytes - maxHTTPHeadersBytes - 1024
	text, err := redactString(string(raw), variants, maxBodyBytes)
	if err != nil {
		return nil, httpResponseLimitError(err)
	}
	body, diagOutput, err := decodeHTTPBody(response, text, format, variants, maxBodyBytes)
	if err != nil {
		return diagOutput, err
	}
	if len(variants) > 0 {
		body, err = redactValue(body, variants, bytebudget.New(maxBodyBytes))
		if err != nil {
			return nil, httpResponseLimitError(err)
		}
	}
	safeHeaders := redactSafeResponseHeaders(response.Header, variants, maxHTTPHeadersBytes)
	output := map[string]any{"status": response.StatusCode, "body": body, "headers": safeHeaders}
	if response.StatusCode >= 400 {
		return output, fmt.Errorf("request returned HTTP %d", response.StatusCode)
	}
	return output, nil
}

func httpResponseLimitError(cause error) error {
	return newSizeLimitError("request response could not be read within the 256 KiB limit", cause)
}

func decodeHTTPBody(response *http.Response, text, format string, variants []string, maxOutputBytes int64) (any, map[string]any, error) {
	if format != "json" && (format == "text" || !strings.Contains(response.Header.Get("Content-Type"), "json")) {
		return text, nil, nil
	}
	var body any
	if err := json.Unmarshal([]byte(text), &body); err != nil {
		headers := map[string]string{}
		if contentType := response.Header.Get("Content-Type"); contentType != "" {
			safeType, redactErr := redactString(contentType, variants, maxOutputBytes)
			if redactErr != nil {
				safeType = "[redacted]"
			}
			headers["Content-Type"] = strings.ToValidUTF8(safeType[:min(len(safeType), maxResponseDiagnosticHeaderBytes)], "")
		}
		diag := map[string]any{"status": response.StatusCode, "headers": headers}
		if strings.Contains(err.Error(), "exceeded max depth") {
			return nil, diag, depthLimitError(err)
		}
		return nil, diag, fmt.Errorf("response is not valid JSON (HTTP %d); choose Text or Auto detect for a text response, or correct the remote JSON response", response.StatusCode)
	}
	return body, nil, nil
}

func redactSafeResponseHeaders(header http.Header, variants []string, limit int64) map[string]string {
	safeHeaders := map[string]string{}
	budget := bytebudget.New(limit)
	_ = budget.Reserve(bytebudget.NodeBytes)
	for _, name := range []string{"Content-Type", "Content-Length", "ETag", "Last-Modified", "Retry-After"} {
		value := header.Get(name)
		if value == "" {
			continue
		}
		keyCost := bytebudget.StringBytes(name) + 1
		if budget.Check(keyCost+bytebudget.NodeBytes) != nil {
			continue
		}
		safe, err := redactString(value, variants, budget.Remaining()-keyCost-bytebudget.NodeBytes)
		if err != nil {
			continue
		}
		if budget.Reserve(keyCost+bytebudget.StringBytes(safe)) != nil {
			continue
		}
		safeHeaders[name] = safe
	}
	return safeHeaders
}

func secretRedactionVariants(secret string) ([]string, error) {
	if secret == "" {
		return nil, nil
	}
	quoted, err := marshalControlJSON(secret)
	if err != nil {
		return nil, err
	}
	hexLower := hex.EncodeToString([]byte(secret))
	hexUpper, err := bytebudget.ToUpper(bytebudget.New(maxInternalControlBytes), hexLower)
	if err != nil {
		return nil, err
	}
	jsonEscaped := string(quoted[1 : len(quoted)-1])
	variants := []string{
		secret,
		base64.StdEncoding.EncodeToString([]byte(secret)),
		base64.RawStdEncoding.EncodeToString([]byte(secret)),
		base64.URLEncoding.EncodeToString([]byte(secret)),
		url.QueryEscape(secret),
		url.PathEscape(secret),
		hexLower,
		hexUpper,
		jsonEscaped,
	}
	if strings.ContainsAny(jsonEscaped, "<>&") {
		htmlEscaped, err := escapeHTMLJSON(jsonEscaped)
		if err != nil {
			return nil, err
		}
		variants = append(variants, htmlEscaped)
	}
	slices.SortFunc(variants, func(a, b string) int { return len(b) - len(a) })
	return slices.Compact(variants), nil
}

func escapeHTMLJSON(s string) (string, error) {
	var err error
	for _, pair := range [][2]string{{"<", `\u003c`}, {">", `\u003e`}, {"&", `\u0026`}} {
		if strings.Contains(s, pair[0]) {
			s, err = bytebudget.ReplaceAll(bytebudget.New(maxInternalControlBytes), s, pair[0], pair[1])
			if err != nil {
				return "", err
			}
		}
	}
	return s, nil
}

func redactString(text string, variants []string, limit int64) (string, error) {
	for _, variant := range variants {
		if variant == "" || !strings.Contains(text, variant) {
			continue
		}
		var err error
		text, err = bytebudget.ReplaceAll(bytebudget.New(limit), text, variant, "[redacted]")
		if err != nil {
			return "", err
		}
	}
	return text, nil
}

func redactValue(value any, variants []string, budget *bytebudget.Budget) (any, error) {
	switch data := value.(type) {
	case string:
		safe, err := redactString(data, variants, budget.Remaining())
		if err != nil {
			return nil, err
		}
		if err := budget.Reserve(int64(len(safe))); err != nil {
			return nil, err
		}
		return safe, nil
	case []any:
		for i, child := range data {
			safe, err := redactValue(child, variants, budget)
			if err != nil {
				return nil, err
			}
			data[i] = safe
		}
		return data, nil
	case map[string]any:
		result := make(map[string]any, len(data))
		for key, child := range data {
			safeKey, err := redactString(key, variants, budget.Remaining())
			if err != nil {
				return nil, err
			}
			if err := budget.Reserve(int64(len(safeKey))); err != nil {
				return nil, err
			}
			safeVal, err := redactValue(child, variants, budget)
			if err != nil {
				return nil, err
			}
			result[safeKey] = safeVal
		}
		return result, nil
	default:
		return value, nil
	}
}

// Credential fields belong to encrypted Connections. Inspect structured HTTP
// inputs only, leaving ordinary authored text and AI instructions unrestricted.
func credentialField(name string) bool {
	name = normalizeIdentifier(name)
	return slices.Contains([]string{"authorization", "password", "passwd", "token", "accesstoken", "refreshtoken", "apikey", "clientsecret", "secret"}, name)
}

func hasCredentialField(value any) bool {
	switch data := value.(type) {
	case map[string]any:
		for name, child := range data {
			if credentialField(name) && child != nil && child != "" {
				return true
			}
			if hasCredentialField(child) {
				return true
			}
		}
	case []any:
		for _, child := range data {
			if hasCredentialField(child) {
				return true
			}
		}
	}
	return false
}

func validateInlineCredentials(inputs map[string]any) error {
	reject := errors.New("store authentication in Connections instead of the workflow")
	if address, err := url.Parse(textInput(inputs, "url")); err == nil && (address.User != nil || hasCredentialParameters(address.Query())) {
		return reject
	}

	if query, err := stringMap(inputs["query"]); err == nil {
		for name, value := range query {
			if credentialField(name) && value != "" {
				return reject
			}
		}
	}
	body := textInput(inputs, "body")
	var value any
	if json.Unmarshal([]byte(body), &value) == nil {
		if hasCredentialField(value) {
			return reject
		}
	} else if fields, err := url.ParseQuery(body); err == nil && hasCredentialParameters(fields) {
		return reject
	}

	return nil
}

func hasCredentialParameters(fields url.Values) bool {
	for name, values := range fields {
		if !credentialField(name) {
			continue
		}
		for _, value := range values {
			if value != "" {
				return true
			}
		}
	}
	return false
}
