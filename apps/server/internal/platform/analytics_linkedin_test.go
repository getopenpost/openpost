package platform

import (
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestLinkedInOrganizationShareAnalyticsPreservesRestliListSyntax(t *testing.T) {
	originalClient := httpClient
	t.Cleanup(func() { httpClient = originalClient })
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		require.Equal(t, "/rest/organizationalEntityShareStatistics", req.URL.Path)
		require.Equal(t, "urn:li:organization:2414183", req.URL.Query().Get("organizationalEntity"))
		require.Contains(t, req.URL.RawQuery, "ugcPosts=List(urn%3Ali%3AugcPost%3A1000002,urn%3Ali%3AugcPost%3A1000003)")
		// Rest.li 2.0 encodes each URN, retaining the list's structural punctuation.
		if !strings.Contains(req.URL.RawQuery, "shares=List(urn%3Ali%3Ashare%3A1000000,urn%3Ali%3Ashare%3A1000001)") {
			response := jsonResponse(req, `{"status":400,"code":"ILLEGAL_ARGUMENT","message":"Invalid query parameters"}`)
			response.StatusCode = http.StatusBadRequest
			return response, nil
		}
		return jsonResponse(req, `{"elements":[{"totalShareStatistics":{"clickCount":78,"commentCount":24,"impressionCount":5287,"likeCount":14,"shareCount":5,"uniqueImpressionsCount":4000}}]}`), nil
	})}
	values, err := communityManagementAdapter(t).FetchContentAnalytics(t.Context(), "token", ContentAnalyticsRequest{
		AccountID:   "urn:li:organization:2414183",
		ExternalIDs: []string{"urn:li:share:1000000", "urn:li:share:1000001", "urn:li:ugcPost:1000002", "urn:li:ugcPost:1000003"},
	})
	require.NoError(t, err)
	require.Equal(t, AnalyticsValues{MetricClicks: 78, MetricComments: 24, MetricImpressions: 5287, MetricLikes: 14, MetricShares: 5, MetricReach: 4000}, values)
}

func TestLinkedInMemberPostAnalyticsSendsTheEntityAsARestliUnion(t *testing.T) {
	originalClient := httpClient
	t.Cleanup(func() { httpClient = originalClient })
	counts := map[string]int{"IMPRESSION": 900, "MEMBERS_REACHED": 700, "REACTION": 30, "COMMENT": 4, "RESHARE": 2, "POST_SAVE": 3, "LINK_CLICKS": 11}
	entities := map[string]bool{}
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		require.Equal(t, "/rest/memberCreatorPostAnalytics", req.URL.Path)
		require.Equal(t, "entity", req.URL.Query().Get("q"))
		// LinkedIn's documented form: a union tag with the URN encoded inside literal parentheses.
		raw := req.URL.RawQuery
		switch {
		case strings.Contains(raw, "entity=(share:urn%3Ali%3Ashare%3A7001)"):
			entities["share"] = true
		case strings.Contains(raw, "entity=(ugc:urn%3Ali%3AugcPost%3A7002)"):
			entities["ugc"] = true
		default:
			response := jsonResponse(req, `{"status":400,"code":"ILLEGAL_ARGUMENT","message":"Invalid param"}`)
			response.StatusCode = http.StatusBadRequest
			return response, nil
		}
		count, ok := counts[req.URL.Query().Get("queryType")]
		require.True(t, ok, "unexpected queryType %q", req.URL.Query().Get("queryType"))
		return jsonResponse(req, fmt.Sprintf(`{"elements":[{"count":%d,"metricType":%q}]}`, count, req.URL.Query().Get("queryType"))), nil
	})}
	values, err := communityManagementAdapter(t).FetchContentAnalytics(t.Context(), "token", ContentAnalyticsRequest{
		AccountID:   "urn:li:person:abc",
		ExternalIDs: []string{"urn:li:share:7001", "urn:li:ugcPost:7002"},
	})
	require.NoError(t, err)
	require.Equal(t, map[string]bool{"share": true, "ugc": true}, entities)
	require.Equal(t, AnalyticsValues{
		MetricImpressions: 1800, MetricReach: 1400, MetricLikes: 60, MetricComments: 8,
		MetricReposts: 4, MetricSaves: 6, MetricClicks: 22,
	}, values)
}
