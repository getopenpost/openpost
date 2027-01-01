package stockmedia

import (
	"context"
	"io"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/services/ratelimit"
	"github.com/stretchr/testify/require"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (fn roundTripFunc) RoundTrip(request *http.Request) (*http.Response, error) {
	return fn(request)
}

func unlimited(context.Context, ...ratelimit.Budget) bool { return true }

func response(body string) *http.Response {
	return &http.Response{
		StatusCode: http.StatusOK,
		Header:     make(http.Header),
		Body:       io.NopCloser(strings.NewReader(body)),
	}
}

func TestPexelsNormalizesPhotoAndKeepsCredentialServerSide(t *testing.T) {
	client := &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
		require.Equal(t, "pexels-secret", request.Header.Get("Authorization"))
		require.Equal(t, "desk", request.URL.Query().Get("query"))
		require.Equal(t, "portrait", request.URL.Query().Get("orientation"))
		require.Equal(t, "large", request.URL.Query().Get("size"))
		require.Equal(t, "blue", request.URL.Query().Get("color"))
		require.Equal(t, "pt-BR", request.URL.Query().Get("locale"))
		return response(`{
			"page": 1,
			"per_page": 1,
			"total_results": 1,
			"photos": [{
				"id": 42,
				"width": 1920,
				"height": 1080,
				"url": "https://www.pexels.com/photo/42/",
				"photographer": "A Creator",
				"photographer_url": "https://www.pexels.com/@creator/",
				"alt": "Desk setup",
				"src": {
					"medium": "https://images.pexels.com/medium.jpg",
					"large": "https://images.pexels.com/large.jpg",
					"original": "https://images.pexels.com/original.jpg"
				}
			}]
		}`), nil
	})}
	adapter := NewPexels("pexels-secret", client, unlimited, PexelsLimits{})

	page, err := adapter.Search(context.Background(), SearchQuery{
		Query: "desk", Kind: "photo", Orientation: "portrait", Size: "large", Color: "blue", Locale: "pt-BR",
	})
	require.NoError(t, err)
	require.Len(t, page.Items, 1)
	require.Equal(t, "photo:42", page.Items[0].ExternalID)
	require.Equal(t, "Photo by A Creator on Pexels", page.Items[0].AttributionText)
	encoded := page.Items[0].Title + string(page.Items[0].SourceURL) + page.Items[0].PreviewURL
	require.NotContains(t, encoded, "pexels-secret")
}

func TestUnsplashSelectionTracksDownloadBeforeResolve(t *testing.T) {
	var requests []string
	client := &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
		requests = append(requests, request.URL.String())
		require.Equal(t, "Client-ID unsplash-secret", request.Header.Get("Authorization"))
		if strings.Contains(request.URL.Path, "/download") {
			return response(`{"url":"https://images.unsplash.com/file.jpg"}`), nil
		}
		return response(`{
			"id":"abc",
			"width":1000,
			"height":1200,
			"alt_description":"Portrait",
			"urls":{
				"thumb":"https://images.unsplash.com/thumb.jpg",
				"small":"https://images.unsplash.com/small.jpg",
				"full":"https://images.unsplash.com/full.jpg"
			},
			"links":{
				"html":"https://unsplash.com/photos/abc",
				"download_location":"https://api.unsplash.com/photos/abc/download"
			},
			"user":{"name":"A Creator","links":{"html":"https://unsplash.com/@creator"}}
		}`), nil
	})}
	adapter := NewUnsplash("unsplash-secret", client, unlimited, 0)

	require.NoError(t, adapter.TrackSelection(context.Background(), "abc"))
	resolved, err := adapter.Resolve(context.Background(), "abc")
	require.NoError(t, err)
	require.Equal(t, "https://images.unsplash.com/full.jpg", resolved.DownloadURL)
	require.Len(t, requests, 3)
	require.Contains(t, requests[1], "/download")
}

func TestPixabayResolveReturnsTheOriginalPhoto(t *testing.T) {
	client := &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
		require.Equal(t, "pixabay.com", request.URL.Host)
		require.Equal(t, "42", request.URL.Query().Get("id"))
		return response(`{"hits":[{
			"id":42,
			"pageURL":"https://pixabay.com/photos/example-42/",
			"tags":"example",
			"webformatURL":"https://cdn.pixabay.com/photo/web.jpg",
			"largeImageURL":"https://cdn.pixabay.com/photo/large.jpg",
			"fullHDURL":"https://cdn.pixabay.com/photo/fullhd.jpg",
			"imageURL":"https://cdn.pixabay.com/photo/original.png",
			"imageWidth":4000,
			"imageHeight":3000,
			"user":"A Creator",
			"user_id":7
		}]}`), nil
	})}

	resolved, err := NewPixabay("key", client, unlimited).Resolve(context.Background(), "photo:42")
	require.NoError(t, err)
	require.Equal(t, "https://cdn.pixabay.com/photo/original.png", resolved.DownloadURL)
	require.Equal(t, "image/png", resolved.MIMEType)
	require.Equal(t, "photo:42", resolved.ExternalID)
	require.Equal(t, 4000, resolved.Width)
	require.Equal(t, 3000, resolved.Height)
}

func TestStockSearchBoundsMetadata(t *testing.T) {
	body := strings.Repeat(" ", (4<<20)+1) + "{}"
	client := &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) { return response(body), nil })}
	for _, adapter := range []Adapter{NewPexels("key", client, unlimited, PexelsLimits{}), NewPixabay("key", client, unlimited), NewUnsplash("key", client, unlimited, 0)} {
		t.Run(adapter.Key(), func(t *testing.T) {
			_, err := adapter.Search(t.Context(), SearchQuery{Query: "desk", Kind: "photo"})
			require.ErrorIs(t, err, ErrUnavailable)
		})
	}
}

func TestUnsplashSelectionKeepsCredentialsOnAPIOrigin(t *testing.T) {
	var hosts []string
	client := &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		hosts = append(hosts, r.URL.Host)
		return response(`{"links":{"download_location":"https://other.example/photos/id/download"}}`), nil
	})}
	err := NewUnsplash("key", client, unlimited, 0).TrackSelection(t.Context(), "id")
	require.Error(t, err)
	require.Equal(t, []string{"api.unsplash.com"}, hosts)
}

func TestStockSearchRejectsCrossOriginRedirect(t *testing.T) {
	var calls int
	client := &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		calls++
		if calls > 1 {
			return response("{}"), nil
		}
		return &http.Response{StatusCode: 302, Header: http.Header{"Location": {"https://other.example/search"}}, Body: http.NoBody, Request: r}, nil
	})}
	_, err := NewPexels("key", client, unlimited, PexelsLimits{}).Search(t.Context(), SearchQuery{Query: "desk", Kind: "photo"})
	require.Error(t, err)
	require.Equal(t, 1, calls)
}

func TestPixabaySearchRedactsKeyAndPreservesCancellation(t *testing.T) {
	client := &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) { return nil, context.Canceled })}
	_, err := NewPixabay("pixabay-secret", client, unlimited).Search(t.Context(), SearchQuery{Query: "desk", Kind: "photo"})
	require.ErrorIs(t, err, ErrUnavailable)
	require.NotContains(t, err.Error(), "pixabay-secret")
	require.ErrorIs(t, err, context.Canceled)

	timeoutClient := &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) { return nil, context.DeadlineExceeded })}
	_, err = NewPixabay("pixabay-secret", timeoutClient, unlimited).Search(t.Context(), SearchQuery{Query: "desk", Kind: "photo"})
	require.ErrorIs(t, err, ErrUnavailable)
	require.ErrorIs(t, err, context.DeadlineExceeded)
	var netErr net.Error
	require.ErrorAs(t, err, &netErr)
	require.True(t, netErr.Timeout())
	require.NotContains(t, err.Error(), "pixabay-secret")
}

func TestAdaptersSendNothingWithoutABudget(t *testing.T) {
	client := &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
		t.Fatal("a refused request must not reach the provider")
		return nil, nil
	})}
	for _, spend := range []Spend{nil, func(context.Context, ...ratelimit.Budget) bool { return false }} {
		for _, adapter := range []Adapter{NewPexels("key", client, spend, PexelsLimits{}), NewUnsplash("key", client, spend, 0), NewPixabay("key", client, spend)} {
			_, err := adapter.Search(t.Context(), SearchQuery{Query: "desk", Kind: "photo", Page: 1, PerPage: 1})
			require.ErrorIs(t, err, ErrRateLimited, adapter.Key())
			_, err = adapter.Resolve(t.Context(), "photo:1")
			require.ErrorIs(t, err, ErrRateLimited, adapter.Key())
		}
		require.ErrorIs(t, NewUnsplash("key", client, spend, 0).TrackSelection(t.Context(), "1"), ErrRateLimited)
	}
}

func TestBudgetsStayInsideEachProvidersPublishedLimit(t *testing.T) {
	const month = 31 * 24 * time.Hour
	type published struct {
		requests int
		window   time.Duration
	}
	pexels, unsplash := NewPexels("key", nil, nil, PexelsLimits{}), NewUnsplash("key", nil, nil, 0)
	raised := NewPexels("key", nil, nil, PexelsLimits{PerHour: 2000, PerMonth: 300_000})
	for name, tc := range map[string]struct {
		client *apiClient
		limits []published
	}{
		"pexels":            {pexels.client, []published{{200, time.Hour}, {20_000, month}}},
		"unsplash":          {unsplash.client, []published{{50, time.Hour}}},
		"pixabay":           {NewPixabay("key", nil, nil).client, []published{{100, time.Minute}}},
		"pexels, raised":    {raised.client, []published{{2000, time.Hour}, {300_000, month}}},
		"unsplash, raised":  {NewUnsplash("key", nil, nil, 1000).client, []published{{1000, time.Hour}}},
		"unsplash, too low": {NewUnsplash("key", nil, nil, 3).client, []published{{50, time.Hour}}},
	} {
		t.Run(name, func(t *testing.T) {
			require.Len(t, tc.client.budgets, len(tc.limits))
			names := map[string]bool{}
			for i, limit := range tc.limits {
				budget := tc.client.budgets[i]
				names[budget.Name] = true
				require.Equal(t, limit.window, budget.Window)
				require.Less(t, budget.Total, limit.requests)
				require.Greater(t, budget.Total, limit.requests*3/4, "most of the grant is used")
				require.LessOrEqual(t, budget.PerCaller, budget.Total/3, "one caller leaves most of it to the others")
				require.Positive(t, budget.PerCaller)
			}
			require.Len(t, names, len(tc.limits), "each window counts for itself")
		})
	}
}
