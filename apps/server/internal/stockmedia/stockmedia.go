package stockmedia

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/openpost/backend/internal/bounded"
	"github.com/openpost/backend/internal/netguard"
	"github.com/openpost/backend/internal/services/ratelimit"
	"github.com/openpost/backend/internal/weblink"
)

var (
	ErrNotFound    = errors.New("stock media not found")
	ErrRateLimited = errors.New("stock media provider rate limited")
	ErrUnavailable = errors.New("stock media provider unavailable")
)

type Capabilities struct {
	Photos       bool     `json:"photos"`
	Videos       bool     `json:"videos"`
	Audio        bool     `json:"audio"`
	PhotoFilters []string `json:"photo_filters,omitempty"`
	VideoFilters []string `json:"video_filters,omitempty"`
}

type SearchQuery struct {
	Query         string
	Kind          string
	Orientation   string
	Size          string
	Color         string
	Locale        string
	Order         string
	ContentFilter string
	Collections   string
	Category      string
	MediaSubtype  string
	EditorsChoice bool
	MinWidth      int
	MinHeight     int
	Page          int
	PerPage       int
}

type Asset struct {
	ExternalID      string       `json:"external_id"`
	Kind            string       `json:"kind"`
	Title           string       `json:"title"`
	Width           int          `json:"width"`
	Height          int          `json:"height"`
	DurationSeconds int          `json:"duration_seconds,omitempty"`
	ThumbnailURL    string       `json:"thumbnail_url"`
	PreviewURL      string       `json:"preview_url,omitempty"`
	SourceURL       weblink.Link `json:"source_url"`
	CreatorName     string       `json:"creator_name"`
	CreatorURL      weblink.Link `json:"creator_url"`
	Provider        string       `json:"provider"`
	ProviderURL     weblink.Link `json:"provider_url"`
	AttributionText string       `json:"attribution_text"`
	LicenseName     string       `json:"license_name"`
	LicenseURL      weblink.Link `json:"license_url"`
}

type SearchPage struct {
	Items       []Asset      `json:"items"`
	Page        int          `json:"page"`
	PerPage     int          `json:"per_page"`
	Total       int          `json:"total"`
	HasMore     bool         `json:"has_more"`
	Provider    string       `json:"provider"`
	ProviderURL weblink.Link `json:"provider_url"`
}

type ResolvedAsset struct {
	Asset
	DownloadURL string `json:"download_url"`
	MIMEType    string `json:"mime_type"`
}

type Adapter interface {
	Key() string
	Capabilities() Capabilities
	Search(context.Context, SearchQuery) (SearchPage, error)
	Resolve(context.Context, string) (ResolvedAsset, error)
	TrackSelection(context.Context, string) error
}

type HTTPError struct {
	StatusCode int
	Body       string
}

func (e *HTTPError) Error() string {
	return fmt.Sprintf("stock provider returned HTTP %d", e.StatusCode)
}

// Spend takes one request from a provider's budget on behalf of whoever ctx
// belongs to, and reports whether it may be made.
type Spend func(context.Context, ...ratelimit.Budget) bool

// minRequestLimit is the smallest limit that still leaves every caller a share.
const minRequestLimit = 10

// keyBudget turns what a provider grants one key into what OpenPost spends. It
// keeps a tenth back, and one caller gets one part in shares of the rest. A
// limit too small to divide falls back to the provider's published default.
func keyBudget(name string, limit, published int, window time.Duration, shares int) ratelimit.Budget {
	if limit < minRequestLimit {
		limit = published
	}
	total := limit - limit/10
	return ratelimit.Budget{Name: name, Total: total, PerCaller: max(1, total/shares), Window: window}
}

// apiClient is the only way an adapter reaches its provider, so every request
// that counts against the operator's key is paid for before it is sent.
type apiClient struct {
	http    *http.Client
	spend   Spend
	budgets []ratelimit.Budget
}

func (c *apiClient) do(ctx context.Context, req *http.Request) (*http.Response, error) {
	if c.spend == nil || !c.spend(ctx, c.budgets...) {
		return nil, ErrRateLimited
	}
	resp, err := c.http.Do(req.WithContext(ctx))
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrUnavailable, netguard.SanitizeError(err))
	}
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		return resp, nil
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusNotFound:
		return nil, ErrNotFound
	case http.StatusTooManyRequests:
		return nil, ErrRateLimited
	default:
		return nil, &HTTPError{StatusCode: resp.StatusCode}
	}
}

const maxMetadataBytes = 4 << 20

func requestJSON(ctx context.Context, client *apiClient, req *http.Request, destination any, provider string) error {
	resp, err := client.do(ctx, req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	data, err := bounded.Prefix(resp.Body, maxMetadataBytes+1)
	if err != nil || len(data) > maxMetadataBytes || json.Unmarshal(data, destination) != nil {
		return fmt.Errorf("%w: invalid %s response", ErrUnavailable, provider)
	}
	return nil
}

var stockURLPolicy = netguard.URLPolicy{Label: "stock provider", AllowedSchemes: []string{"https"}}
var stockTransport = netguard.NewTransport(stockURLPolicy)

func newAPIClient(base *http.Client, spend Spend, budgets ...ratelimit.Budget) *apiClient {
	return &apiClient{http: providerHTTPClient(base), spend: spend, budgets: budgets}
}

func providerHTTPClient(base *http.Client) *http.Client {
	if base == nil {
		return netguard.NewHTTPClient(
			12*time.Second,
			stockURLPolicy,
			netguard.WithTransport(stockTransport),
			netguard.WithMaxRedirects(9),
			netguard.WithSameOriginRedirects(),
		)
	}
	guard := netguard.NewFixedHostClient(12*time.Second, netguard.WithMaxRedirects(9))
	client := *base
	previous := client.CheckRedirect
	client.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if err := guard.CheckRedirect(req, via); err != nil {
			return err
		}
		if previous != nil {
			return previous(req, via)
		}
		return nil
	}
	return &client
}

func NormalizeQuery(query SearchQuery) (SearchQuery, error) {
	query = normalizeSearchFilterValues(query)
	if query.Query == "" || len([]rune(query.Query)) > 120 {
		return query, errors.New("query must contain between 1 and 120 characters")
	}
	if query.Kind == "" {
		query.Kind = "photo"
	}
	if query.Kind != "photo" && query.Kind != "video" {
		return query, errors.New("kind must be photo or video")
	}
	if err := validateSearchEnums(query); err != nil {
		return query, err
	}
	if err := validateSearchFilterBounds(query); err != nil {
		return query, err
	}
	if query.Page < 1 {
		query.Page = 1
	}
	if query.PerPage < 1 {
		query.PerPage = 24
	}
	if query.PerPage > 40 {
		query.PerPage = 40
	}
	return query, nil
}

func normalizeSearchFilterValues(query SearchQuery) SearchQuery {
	query.Query = strings.TrimSpace(query.Query)
	query.Kind = strings.ToLower(strings.TrimSpace(query.Kind))
	query.Orientation = strings.ToLower(strings.TrimSpace(query.Orientation))
	query.Size = strings.ToLower(strings.TrimSpace(query.Size))
	query.Color = strings.ToLower(strings.TrimSpace(query.Color))
	query.Locale = strings.TrimSpace(query.Locale)
	query.Order = strings.ToLower(strings.TrimSpace(query.Order))
	query.ContentFilter = strings.ToLower(strings.TrimSpace(query.ContentFilter))
	query.Collections = strings.TrimSpace(query.Collections)
	query.Category = strings.ToLower(strings.TrimSpace(query.Category))
	query.MediaSubtype = strings.ToLower(strings.TrimSpace(query.MediaSubtype))
	return query
}

func validateSearchEnums(query SearchQuery) error {
	checks := []struct {
		value   string
		allowed []string
		message string
	}{
		{query.Orientation, []string{"landscape", "portrait", "square"}, "orientation must be landscape, portrait, or square"},
		{query.Size, []string{"small", "medium", "large"}, "size must be small, medium, or large"},
		{query.Order, []string{"relevant", "latest", "popular"}, "order must be relevant, latest, or popular"},
		{query.ContentFilter, []string{"low", "high"}, "content filter must be low or high"},
		{query.MediaSubtype, []string{"all", "photo", "illustration", "vector"}, "media subtype must be all, photo, illustration, or vector"},
	}
	for _, check := range checks {
		if !validOptionalValue(check.value, check.allowed) {
			return errors.New(check.message)
		}
	}
	return nil
}

func validOptionalValue(value string, allowed []string) bool {
	if value == "" {
		return true
	}
	for _, candidate := range allowed {
		if value == candidate {
			return true
		}
	}
	return false
}

func validateSearchFilterBounds(query SearchQuery) error {
	if len(query.Color) > 80 {
		return errors.New("color filter is too long")
	}
	if len(query.Locale) > 12 {
		return errors.New("locale is too long")
	}
	if len(query.Collections) > 500 {
		return errors.New("collections filter is too long")
	}
	if len(query.Category) > 40 {
		return errors.New("category filter is too long")
	}
	if query.MinWidth < 0 || query.MinWidth > 20000 || query.MinHeight < 0 || query.MinHeight > 20000 {
		return errors.New("minimum dimensions must be between 0 and 20000 pixels")
	}
	return nil
}

func APIURL(base string, values url.Values) string {
	if len(values) == 0 {
		return base
	}
	return base + "?" + values.Encode()
}

func IntString(value int) string {
	return strconv.Itoa(value)
}

func SafeHTTPSURL(value string) string {
	parsed, err := url.Parse(strings.TrimSpace(value))
	if err != nil || parsed.Scheme != "https" || parsed.Host == "" {
		return ""
	}
	return parsed.String()
}

func creditLink(value string) weblink.Link { return weblink.Clean(SafeHTTPSURL(value)) }
