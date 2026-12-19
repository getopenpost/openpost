package platform

import (
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestInstagramProfessionalAccountLookup(t *testing.T) {
	t.Setenv("META_GRAPH_API_VERSION", "v25.0")
	adapter := NewInstagramAdapter("", "", "")
	input := PublishingOptionsInput{
		Source: "instagram_professional_accounts", Search: " @Blue.Bottle_1 ",
		Context: map[string]string{"instagram_user_id": "17841405309211844"},
	}
	for _, tc := range []struct {
		name      string
		status    int
		body      string
		wantLabel string
		wantError int
	}{
		{"professional", 200, `{"id":"17841405309211844","business_discovery":{"id":"17841401441775531","username":"blue.bottle_1","name":"Blue Bottle"}}`, "@blue.bottle_1 · Blue Bottle", 0},
		{"no display name", 200, `{"business_discovery":{"id":"17841401441775531","username":"blue.bottle_1"}}`, "@blue.bottle_1", 0},
		{"no match", 200, `{"id":"17841405309211844"}`, "", 0},
		{"wrong username", 200, `{"business_discovery":{"id":"17841401441775531","username":"different"}}`, "", 0},
		{"invalid id", 200, `{"business_discovery":{"id":"bad","username":"blue.bottle_1"}}`, "", 0},
		{"unknown username", 400, `{"error":{"code":110,"error_subcode":2207013}}`, "", 0},
		{"permission", 400, `{"error":{"code":10}}`, "", 403},
		{"rate limit", 200, `{"error":{"code":4}}`, "", 429},
		{"inaccessible source", 400, `{"error":{"code":100,"error_subcode":33}}`, "", 400},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			ReplaceHTTPClientForTest(t, &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
				calls++
				require.Equal(t, "GET", r.Method)
				require.Equal(t, "graph.facebook.com", r.URL.Host)
				require.Equal(t, "/v25.0/17841405309211844", r.URL.Path)
				require.Equal(t, "business_discovery.username(blue.bottle_1){id,username,name}", r.URL.Query().Get("fields"))
				require.False(t, r.URL.Query().Has("access_token"))
				require.Equal(t, "Bearer test-token", r.Header.Get("Authorization"))
				return jsonResponseWithStatus(r, tc.status, tc.body), nil
			})})
			page, err := adapter.SearchPublishingOptions(t.Context(), "test-token", input)
			require.Equal(t, 1, calls)
			require.Empty(t, page.NextCursor)
			if tc.wantError != 0 {
				var upstream *HTTPError
				require.ErrorAs(t, err, &upstream)
				require.Equal(t, tc.wantError, upstream.StatusCode)
				return
			}
			require.NoError(t, err)
			if tc.wantLabel == "" {
				require.Empty(t, page.Options)
			} else {
				require.Equal(t, []DestinationOption{{Value: "blue.bottle_1", Label: tc.wantLabel}}, page.Options)
			}
		})
	}
}

func TestInstagramProfessionalLookupRejectsInvalidInputBeforeGraph(t *testing.T) {
	ReplaceHTTPClientForTest(t, &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
		t.Fatal("invalid lookup reached Graph")
		return nil, nil
	})})
	adapter := NewInstagramAdapter("", "", "")
	input := PublishingOptionsInput{Source: "instagram_professional_accounts", Context: map[string]string{"instagram_user_id": "123"}}
	for _, query := range []string{"", "@", "a..b", ".first", "last.", "a b", "a){media}", strings.Repeat("x", 31)} {
		input.Search = query
		page, err := adapter.SearchPublishingOptions(t.Context(), "token", input)
		require.NoError(t, err, query)
		require.Empty(t, page.Options, query)
	}
	input.Search = "brand"
	_, err := NewInstagramLoginAdapter("", "", "").SearchPublishingOptions(t.Context(), "token", input)
	require.Error(t, err)
	input.Context = map[string]string{"value": "123"}
	_, err = adapter.SearchPublishingOptions(t.Context(), "token", input)
	require.Error(t, err)
}
