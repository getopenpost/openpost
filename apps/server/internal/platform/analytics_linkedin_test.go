package platform

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestLinkedInMemberDailyAnalyticsIncludesAllPostsWithoutListingAccess(t *testing.T) {
	daily, ok := any(communityManagementAdapter(t)).(AccountDailyAnalyticsAdapter)
	require.True(t, ok, "personal LinkedIn accounts should expose provider-reported daily measurements")
	input := AccountAnalyticsRequest{
		AccountID: "urn:li:person:me", GrantedScopes: []string{"r_member_profileAnalytics", "r_member_postAnalytics"},
		ReportingPeriodStart: time.Date(2025, 12, 31, 12, 0, 0, 0, time.UTC),
		ReportingPeriodEnd:   time.Date(2026, 1, 2, 12, 0, 0, 0, time.UTC),
	}
	const first = `"dateRange":{"start":{"year":2025,"month":12,"day":31},"end":{"year":2026,"month":1,"day":1}}`
	const second = `"dateRange":{"start":{"year":2026,"month":1,"day":1},"end":{"year":2026,"month":1,"day":2}}`
	var calls []string
	ReplaceHTTPClientForTest(t, &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		require.Equal(t, "api.linkedin.com", r.URL.Host)
		require.Equal(t, "/rest/memberCreatorPostAnalytics", r.URL.Path)
		require.Equal(t, "Bearer secret", r.Header.Get("Authorization"))
		require.Equal(t, "me", r.URL.Query().Get("q"))
		require.False(t, r.URL.Query().Has("entity"))
		require.Equal(t, "DAILY", r.URL.Query().Get("aggregation"))
		require.Contains(t, r.URL.RawQuery, "dateRange=(start:(day:31,month:12,year:2025),end:(day:2,month:1,year:2026))")
		metric := r.URL.Query().Get("queryType")
		calls = append(calls, metric)
		switch metric {
		case "IMPRESSION":
			if r.URL.Query().Get("start") == "1" {
				return jsonResponse(r, `{"elements":[{"metricType":"IMPRESSION","count":122,`+first+`}]}`), nil
			}
			return jsonResponse(r, `{"elements":[{"metricType":"IMPRESSION","count":728,`+second+`}],"paging":{"links":[{"rel":"next","href":"/rest/memberCreatorPostAnalytics?start=1"}]}}`), nil
		case "COMMENT":
			return jsonResponse(r, `{"elements":[{"metricType":"COMMENT","count":-1,`+second+`}]}`), nil
		case "REACTION":
			return jsonResponse(r, `{"elements":[{"metricType":{"com.linkedin.adsexternalapi.memberanalytics.v1.CreatorPostAnalyticsMetricTypeV1":"REACTION"},"count":0,`+first+`}]}`), nil
		default:
			return jsonResponse(r, `{"elements":[]}`), nil
		}
	})})
	rows, err := daily.FetchAccountDailyAnalytics(t.Context(), "secret", input)
	require.NoError(t, err)
	require.ElementsMatch(t, []string{"IMPRESSION", "IMPRESSION", "REACTION", "COMMENT", "RESHARE", "POST_SAVE", "POST_SEND"}, calls)
	require.Len(t, rows, 2)
	require.Equal(t, "2025-12-31", rows[0].Date)
	require.Equal(t, "2026-01-01", rows[1].Date)
	values, meta, err := rows[0].Measurements.ValuesAndMetadata("linkedin")
	require.NoError(t, err)
	require.Equal(t, AnalyticsValues{"impressions": 122, "reactions": 0}, values)
	require.Equal(t, AnalyticsMetricAggregationReportingPeriodTotal, meta["impressions"].Aggregation)
	require.Equal(t, "2025-12-31", meta["impressions"].PeriodStart.Format(time.DateOnly))
	require.Equal(t, "2026-01-01", meta["impressions"].PeriodEnd.Format(time.DateOnly))
	values, _, err = rows[1].Measurements.ValuesAndMetadata("linkedin")
	require.NoError(t, err)
	require.Equal(t, AnalyticsValues{"impressions": 728, "comments": -1}, values)
}

func TestLinkedInMemberDailyAnalyticsSkipsPagesAndProfileOnlyGrants(t *testing.T) {
	daily, ok := any(communityManagementAdapter(t)).(AccountDailyAnalyticsAdapter)
	require.True(t, ok)
	ReplaceHTTPClientForTest(t, &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
		t.Fatal("must never retrieve the admin's personal metrics for a Page or without a grant")
		return nil, nil
	})})
	for _, input := range []AccountAnalyticsRequest{
		{AccountID: "urn:li:organization:1234", GrantedScopes: []string{"r_member_postAnalytics"}},
		{AccountID: "urn:li:person:1234", GrantedScopes: []string{"r_member_profileAnalytics"}},
	} {
		rows, err := daily.FetchAccountDailyAnalytics(t.Context(), "secret", input)
		require.NoError(t, err)
		require.Empty(t, rows)
	}
}

func TestLinkedInMemberDailyAnalyticsRejectsPartialOrAmbiguousReports(t *testing.T) {
	input := AccountAnalyticsRequest{
		AccountID: "urn:li:person:me", GrantedScopes: []string{"r_member_postAnalytics"},
		ReportingPeriodStart: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC),
		ReportingPeriodEnd:   time.Date(2026, 1, 3, 0, 0, 0, 0, time.UTC),
	}
	const period = `"dateRange":{"start":{"year":2026,"month":1,"day":1},"end":{"year":2026,"month":1,"day":2}}`
	for name, point := range map[string]string{
		"missing count":   `{` + period + `}`,
		"duplicate date":  `{"count":20,` + period + `}`,
		"multi-day total": `{"count":20,"dateRange":{"start":{"year":2026,"month":1,"day":1},"end":{"year":2026,"month":1,"day":3}}}`,
	} {
		t.Run(name, func(t *testing.T) {
			ReplaceHTTPClientForTest(t, &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
				return jsonResponse(r, `{"elements":[{"count":10,`+period+`},`+point+`]}`), nil
			})})
			rows, err := communityManagementAdapter(t).FetchAccountDailyAnalytics(t.Context(), "secret", input)
			var failure *AnalyticsError
			require.ErrorAs(t, err, &failure)
			require.Equal(t, AnalyticsStatusFailed, failure.Status)
			require.Nil(t, rows)
		})
	}
}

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

func TestLinkedInDailyAnalyticsWithOnlyPostScope(t *testing.T) {
	l := communityManagementAdapter(t)
	support := l.AnalyticsSupportForAccount(AnalyticsAccountContext{AccountID: "urn:li:person:me", GrantedScopes: "r_member_postAnalytics"})
	require.Empty(t, MissingAnalyticsScopes("r_member_postAnalytics", support.AccountRequiredScopes))
	ReplaceHTTPClientForTest(t, &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
		t.Fatal("no follower read without member profile grant")
		return nil, nil
	})})
	values, err := l.FetchAccountAnalytics(t.Context(), "secret", AccountAnalyticsRequest{AccountID: "urn:li:person:me", GrantedScopes: []string{"r_member_postAnalytics"}})
	require.NoError(t, err)
	require.Empty(t, values)
}
