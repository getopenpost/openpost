package platform

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestFacebookFallsBackToTextOnlyOnScrapeFailure(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()

	calls := 0
	var bodies []string
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		calls++
		raw, _ := io.ReadAll(req.Body)
		bodies = append(bodies, string(raw))
		if calls == 1 {
			return jsonResponseWithStatus(req, http.StatusBadRequest, `{"error":{"message":"link scrape failed","code":1609005}}`), nil
		}
		return jsonResponse(req, `{"id":"post-1"}`), nil
	})}

	adapter := &FacebookAdapter{graphVersion: "v25.0"}
	result, err := adapter.Publish(context.Background(), "token", "page-1", &PublishRequest{
		Content:  "Read https://example.com/blocked",
		Settings: map[string]interface{}{},
	})
	require.NoError(t, err)
	require.Equal(t, "post-1", result.ExternalID)
	require.Len(t, bodies, 2, "scrape failure must retry once text-only")
	require.Contains(t, bodies[0], "link=", "first attempt attaches the native card")
	require.NotContains(t, bodies[1], "link=", "retry must drop the card parameter")
}

// Only a real client-error rejection proves the linked post was not created,
// so only then may the post go out a second time without the link. After a
// 5xx or 408 the first write may already be live.
func TestFacebookLinkScrapeFallbackRequiresAClientError(t *testing.T) {
	const scrapeInCode = `{"error":{"message":"link scrape failed","code":1609005}}`
	const scrapeInSubcode = `{"error":{"message":"link scrape failed","code":100,"error_subcode":1609005}}`
	const unknownWithScrapeSubcode = `{"error":{"message":"An unknown error occurred","code":1,"error_subcode":1609005}}`
	for _, tc := range []struct {
		name       string
		status     int
		body       string
		wantCalls  int
		wantStatus int
		wantCode   string
	}{
		{"client error with scrape code falls back", http.StatusBadRequest, scrapeInCode, 2, 0, ""},
		{"client error with scrape subcode falls back", http.StatusBadRequest, scrapeInSubcode, 2, 0, ""},
		{"client error with unknown code and scrape subcode falls back", http.StatusBadRequest, unknownWithScrapeSubcode, 2, 0, ""},
		{"too many requests with scrape code does not fall back", http.StatusTooManyRequests, scrapeInCode, 1, http.StatusTooManyRequests, "meta:1609005"},
		{"server error with scrape code does not fall back", http.StatusInternalServerError, scrapeInCode, 1, http.StatusInternalServerError, "meta:1609005"},
		{"server error with scrape subcode does not fall back", http.StatusServiceUnavailable, scrapeInSubcode, 1, http.StatusServiceUnavailable, "meta:100"},
		// Graph code 1 is classified separately from the fallback decision, which
		// reads the status Meta sent. These two rows therefore check only that no
		// second write happens, not the status and code recorded for the error.
		{"server error with unknown code and scrape subcode does not fall back", http.StatusInternalServerError, unknownWithScrapeSubcode, 1, 0, ""},
		{"request timeout with unknown code and scrape subcode does not fall back", http.StatusRequestTimeout, unknownWithScrapeSubcode, 1, 0, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			originalClient := httpClient
			defer func() { httpClient = originalClient }()
			calls := 0
			httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
				calls++
				if calls == 1 {
					return jsonResponseWithStatus(req, tc.status, tc.body), nil
				}
				return jsonResponse(req, `{"id":"post-1"}`), nil
			})}

			result, err := (&FacebookAdapter{graphVersion: "v25.0"}).Publish(context.Background(), "token", "page-1", &PublishRequest{
				Content: "Read https://example.com/blocked",
			})
			require.Equal(t, tc.wantCalls, calls)
			if tc.wantCalls == 2 {
				require.NoError(t, err)
				require.Equal(t, "post-1", result.ExternalID)
				return
			}
			var providerErr *HTTPError
			require.ErrorAs(t, err, &providerErr)
			if tc.wantCode == "" {
				return
			}
			require.Equal(t, tc.wantStatus, providerErr.StatusCode)
			require.Equal(t, tc.wantCode, providerErr.Code)
		})
	}
}

func TestFacebookLinkScrapeFailureNeedsAProviderResponse(t *testing.T) {
	// Provider codes only travel in HTTPError fields. Error text proves nothing:
	// a transport or decoding failure leaves it unknown whether the post went out.
	require.False(t, isFacebookLinkScrapeFailure(errors.New("facebook feed publish: 1609005")))
	require.False(t, isFacebookLinkScrapeFailure(nil))
	require.True(t, isFacebookLinkScrapeFailure(&HTTPError{StatusCode: http.StatusBadRequest, Code: "1609005"}))
	require.True(t, isFacebookLinkScrapeFailure(fmt.Errorf("wrapped: %w", &HTTPError{StatusCode: http.StatusBadRequest, Code: "100", Subcode: "1609005"})))
	require.False(t, isFacebookLinkScrapeFailure(&HTTPError{StatusCode: http.StatusInternalServerError, Code: "1609005"}))
	require.False(t, isFacebookLinkScrapeFailure(&HTTPError{StatusCode: http.StatusRequestTimeout, Subcode: "1609005"}))
	require.False(t, isFacebookLinkScrapeFailure(&HTTPError{StatusCode: http.StatusTooManyRequests, Code: "1609005"}))
}

// Meta sometimes answers HTTP 200 with the error in the body. That error is
// reported as a 400, so a link scrape failure there still falls back.
func TestFacebookLinkScrapeFailureEmbeddedInAnOKBodyStillFallsBack(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()
	calls := 0
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		calls++
		if calls == 1 {
			return jsonResponse(req, `{"error":{"message":"link scrape failed","code":1609005}}`), nil
		}
		return jsonResponse(req, `{"id":"post-1"}`), nil
	})}

	result, err := (&FacebookAdapter{graphVersion: "v25.0"}).Publish(context.Background(), "token", "page-1", &PublishRequest{
		Content: "Read https://example.com/blocked",
	})
	require.NoError(t, err)
	require.Equal(t, "post-1", result.ExternalID)
	require.Equal(t, 2, calls)
}

func TestParseOpenGraphMetadataImageAndSiteName(t *testing.T) {
	t.Parallel()
	page, err := url.Parse("https://example.com/blog/post?id=1")
	require.NoError(t, err)
	for _, tc := range []struct {
		name      string
		document  string
		wantImage string
		wantSite  string
	}{
		{"absolute og image", `<meta property="og:image" content="https://cdn.example.com/a.png"><meta property="og:site_name" content="Tom &amp; Jerry">`, "https://cdn.example.com/a.png", "Tom & Jerry"},
		{"relative og image resolves against page", `<meta content="/img/a.png?x=1&amp;y=2" property="og:image">`, "https://example.com/img/a.png?x=1&y=2", ""},
		{"twitter image by name", `<meta name="twitter:image" content="cover.jpg">`, "https://example.com/blog/cover.jpg", ""},
		{"twitter image by property", `<meta property='twitter:image' content='https://t.example.com/c.jpg'>`, "https://t.example.com/c.jpg", ""},
		{"og image wins over twitter", `<meta name="twitter:image" content="https://t.example.com/c.jpg"><meta property="og:image" content="https://o.example.com/o.jpg">`, "https://o.example.com/o.jpg", ""},
		{"secure url fallback", `<meta property="og:image:secure_url" content="https://s.example.com/s.jpg">`, "https://s.example.com/s.jpg", ""},
		{"non http image dropped", `<meta property="og:image" content="javascript:alert(1)"><meta property="og:site_name" content="Site">`, "", "Site"},
		{"data image dropped", `<meta property="og:image" content="data:image/png;base64,AAAA">`, "", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := parseOpenGraphMetadata(tc.document, page)
			require.Equal(t, tc.wantImage, got.ImageURL)
			require.Equal(t, tc.wantSite, got.SiteName)
		})
	}
}
