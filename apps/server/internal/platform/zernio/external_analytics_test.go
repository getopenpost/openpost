package zernio

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/platform"
	"github.com/stretchr/testify/require"
)

func mockAccountForUser(t *testing.T, network, account, user string, state AccountState, reject func(context.Context, string), steps ...exchange) *Features {
	t.Helper()
	if reject == nil {
		reject = func(context.Context, string) { t.Fatal("unexpected key revocation") }
	}
	return mock(t, steps...).Features(network, account, user, state, func(context.Context) (string, error) { return "secret", nil }, reject)
}

func TestExternalAnalyticsSupportPolicy(t *testing.T) {
	t.Run("Features does not implement platform.NativePostReader", func(t *testing.T) {
		f := mockAccount(t, "facebook")
		_, implementsNativeReader := any(f).(platform.NativePostReader)
		require.False(t, implementsNativeReader)
	})

	t.Run("supported platforms follow official Zernio v2 automatic discovery", func(t *testing.T) {
		for _, tt := range []struct {
			name      string
			network   string
			user      string
			analytics string
			supported bool
		}{
			{"facebook page", "facebook", "page_123", read, true},
			{"threads", "threads", "threads_123", read, true},
			{"instagram", "instagram", "ig_123", read, true},
			{"bluesky", "bluesky", "did:plc:abc123", read, true},
			{"tiktok", "tiktok", "tt_123", read, true},
			{"youtube", "youtube", "UC12345", read, true},
			{"pinterest", "pinterest", "pin_123", read, true},
			{"linkedin organization", "linkedin", "urn:li:organization:42", read, true},
			{"linkedin unknown numeric id refused", "linkedin", "42", read, false},
			{"linkedin malformed organization refused", "linkedin", "urn:li:organization:42:extra", read, false},
			{"linkedin member urn refused", "linkedin", "urn:li:person:42", read, false},
			{"linkedin opaque member refused", "linkedin", "member42", read, false},
			{"linkedin empty org refused", "linkedin", "urn:li:organization:", read, false},
			{"x refused even with analytics read", "x", "x_123", read, false},
			{"googlebusiness has no per-post analytics", "googlebusiness", "loc_123", read, false},
			{"telegram unsupported", "telegram", "chan_123", read, false},
			{"slack unsupported", "slack", "C123", read, false},
			{"whatsapp unsupported", "whatsapp", "+351123456789", read, false},
			{"discord unsupported", "discord", "guild_123", read, false},
			{"facebook without analytics access", "facebook", "page_123", "", false},
			{"threads without analytics access", "threads", "threads_123", "", false},
			{"linkedin organization without analytics access", "linkedin", "urn:li:organization:42", "", false},
		} {
			t.Run(tt.name, func(t *testing.T) {
				state := AccountState{ProfileID: "p1", FeatureAccess: FeatureAccess{Analytics: tt.analytics}}
				f := mockAccountForUser(t, tt.network, "dest", tt.user, state, nil)
				support := f.ExternalAnalyticsSupport()
				require.Equal(t, tt.supported, support.Supported)
				require.Empty(t, support.RequiredScopes)
				if tt.supported {
					require.Equal(t, 1, support.MinPageSize)
					require.Equal(t, platform.NativePostMaxPageSize, support.MaxPageSize)
					require.Empty(t, support.UnavailableReason)
				} else {
					require.NotEmpty(t, support.UnavailableReason)
				}
			})
		}
	})

	t.Run("missing or malformed account identity fails closed", func(t *testing.T) {
		for _, tt := range []struct {
			name    string
			account string
			profile string
			user    string
		}{
			{"empty zernio account", "", "p1", "page_123"},
			{"invalid zernio account", "dest:bad", "p1", "page_123"},
			{"empty profile", "dest", "", "page_123"},
			{"invalid profile", "dest", "p1/bad", "page_123"},
			{"empty user", "dest", "p1", ""},
			{"invalid user", "dest", "p1", "bad user"},
		} {
			t.Run(tt.name, func(t *testing.T) {
				state := AccountState{ProfileID: tt.profile, FeatureAccess: FeatureAccess{Analytics: read}}
				f := mockAccountForUser(t, "facebook", tt.account, tt.user, state, nil)
				support := f.ExternalAnalyticsSupport()
				require.False(t, support.Supported)
				require.NotEmpty(t, support.UnavailableReason)
				require.False(t, f.AnalyticsSupport().Account)
				require.False(t, f.AnalyticsSupport().Content)
			})
		}
	})

	t.Run("googlebusiness ForAccount wrapper keeps external analytics unsupported", func(t *testing.T) {
		f := mockAccount(t, "googlebusiness")
		type externalAnalyticsFeatures interface {
			ExternalAnalyticsSupport() platform.NativePostSupport
			ListExternalAnalyticsPosts(context.Context, platform.NativePostRequest) (platform.NativePostPage, error)
		}
		wrapped, ok := f.ForAccount().(externalAnalyticsFeatures)
		require.True(t, ok)
		require.False(t, wrapped.ExternalAnalyticsSupport().Supported)
		_, err := wrapped.ListExternalAnalyticsPosts(t.Context(), platform.NativePostRequest{AccountID: "user"})
		require.ErrorIs(t, err, ErrForbidden)
		var nativeErr *platform.NativePostError
		require.ErrorAs(t, err, &nativeErr)
		require.Equal(t, platform.NativePostUnsupported, nativeErr.Status)
	})
}

func TestLinkedInExternalAnalyticsRequiresVerifiedPage(t *testing.T) {
	for _, tt := range []struct {
		name, metadata string
		want           bool
	}{
		{"matching organization", `{"organizationInfo":{"id":"1035","urn":"urn:li:organization:1035"}}`, true},
		{"numeric organization ID", `{"organizationInfo":{"id":1035,"urn":"urn:li:organization:1035"}}`, true},
		{"wrong organization", `{"organizationInfo":{"id":"2048","urn":"urn:li:organization:2048"}}`, false},
		{"conflicting identifiers", `{"organizationInfo":{"id":"1035","urn":"urn:li:organization:2048"}}`, false},
		{"member", `{"accountType":"personal","organizationInfo":{"id":"1035"}}`, false},
		{"no proof", `{}`, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			client := mock(t,
				exchange{request: "GET /v2/auth/verify", status: 200, body: strings.Replace(verified, `["analytics"]`, "[]", 1)},
				exchange{request: "GET /v2/accounts/dest?include=metadata", status: 200, body: `{"id":"dest","profileId":"profile","platform":"linkedin","platformUserId":"1035","username":"example","status":"connected","isEnabled":true,"isActive":true,"platformStatus":"active","metadata":` + tt.metadata + `}`},
				exchange{request: "GET /v2/accounts/dest/health", status: 200, body: `{"id":"dest","profileId":"profile","platform":"linkedin","status":"healthy","canPost":true,"tokenValid":true,"analyticsSupported":true,"canFetchAnalytics":true}`},
			)
			_, dests, err := client.ConnectedAccounts(t.Context(), "secret", Connection{Platform: "linkedin", ProfileID: "profile", Status: "connected", AccountIDs: []string{"dest"}})
			require.NoError(t, err)
			require.Len(t, dests, 1)
			d := dests[0]
			require.Equal(t, "1035", d.PlatformUserID)
			state := AccountState{ProfileID: d.ProfileID, FeatureAccess: d.Features}
			f := client.Features(d.Platform, d.ID, d.PlatformUserID, state, nil, nil)
			require.Equal(t, tt.want, f.ExternalAnalyticsSupport().Supported)
			require.True(t, f.AnalyticsSupport().Content)
			require.False(t, client.Features("linkedin", d.ID, "2048", state, nil, nil).ExternalAnalyticsSupport().Supported)
		})
	}
}

func TestExternalAnalyticsPinterestRequiresOwnedPins(t *testing.T) {
	f := mockAccount(t, "pinterest",
		exchange{request: "GET /v2/external-posts?accountId=dest&includeZernioPosts=true&limit=50&platform=pinterest&profileId=p1", status: 200, body: `{
			"data":[
				{"id":"ext1","accountId":"dest","profileId":"p1","platform":"pinterest","platformPostId":"101","publishedAt":"2026-12-10T00:00:00Z"},
				{"id":"ext2","accountId":"dest","profileId":"p1","platform":"pinterest","platformPostId":"102","publishedAt":"2026-12-10T00:00:00Z"},
				{"id":"ext3","accountId":"dest","profileId":"p1","platform":"pinterest","platformPostId":"103","publishedAt":"2026-12-10T00:00:00Z"}
			],"pagination":{"hasMore":true,"nextCursor":"older"}
		}`},
		exchange{request: "GET /v2/metrics/posts?metrics=engagement&postId=ext1%2Cext2%2Cext3", status: 200, body: `{
			"data":[
				{"externalPostId":"ext2","accountId":"dest","profileId":"p1","platform":"pinterest","platformPostId":"102","isOwner":false},
				{"externalPostId":"ext3","accountId":"dest","profileId":"p1","platform":"pinterest","platformPostId":"103","isOwner":null},
				{"externalPostId":"ext1","accountId":"dest","profileId":"p1","platform":"pinterest","platformPostId":"101","isOwner":true}
			]
		}`},
	)
	req := platform.NativePostRequest{AccountID: "user"}
	page, err := f.ListExternalAnalyticsPosts(t.Context(), req)
	require.NoError(t, err)
	require.Len(t, page.Items, 1)
	require.Equal(t, "101", page.Items[0].ProviderPostID)
	require.Equal(t, "older", page.NextCursor)
	estimator, ok := any(f).(platform.NativePostReadEstimator)
	require.True(t, ok)
	require.Equal(t, 2, estimator.NativePostReadCost(req))
}

func TestExternalAnalyticsFacebookDiscoveryPaginationAndMetrics(t *testing.T) {
	after := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	state := AccountState{ProfileID: "p1", FeatureAccess: FeatureAccess{Analytics: read}}
	f := mockAccountForUser(t, "facebook", "dest", "123456", state, nil,
		// Page 1: empty data after local cutoff with hasMore=true still advances cursor.
		exchange{
			request: "GET /v2/external-posts?accountId=dest&fromDate=2026-12-10&includeZernioPosts=true&limit=2&platform=facebook&profileId=p1",
			status:  200,
			body: `{
				"data": [
					{
						"id": "ext_too_old",
						"accountId": "dest",
						"profileId": "p1",
						"platform": "facebook",
						"platformPostId": "123456_100",
						"platformPostUrl": "https://www.facebook.com/123456/posts/100",
						"content": "Same UTC day but at or before PublishedAfter",
						"publishedAt": "2026-12-10T12:00:00Z"
					},
					{
						"id": "ext_no_time",
						"accountId": "dest",
						"profileId": "p1",
						"platform": "facebook",
						"platformPostId": "123456_101",
						"content": "Missing timestamp must be skipped, not defaulted to now",
						"publishedAt": null
					}
				],
				"pagination": {"hasMore": true, "nextCursor": "cursor_page_2"}
			}`,
		},
		// Page 2: valid external posts, duplicate post ID, sanitized URL, unsafe URL, contentNotRetained.
		exchange{
			request: "GET /v2/external-posts?accountId=dest&cursor=cursor_page_2&fromDate=2026-12-10&includeZernioPosts=true&limit=50&platform=facebook&profileId=p1",
			status:  200,
			body: `{
				"data": [
					{
						"id": "ext_1",
						"accountId": "dest",
						"profileId": "p1",
						"platform": "facebook",
						"platformPostId": " 123456_987654321 ",
						"platformPostUrl": "https://www.facebook.com/permalink.php?story_fbid=987654321&id=123456&utm_source=tracker#frag",
						"content": "Native Facebook launch update",
						"publishedAt": "2026-12-12T15:30:00+0000"
					},
					{
						"id": "ext_1_dup",
						"accountId": "dest",
						"profileId": "p1",
						"platform": "facebook",
						"platformPostId": "123456_987654321",
						"content": "Duplicate row on same page",
						"publishedAt": "2026-12-12T15:30:00Z"
					},
					{
						"id": "ext_2",
						"accountId": "dest",
						"profileId": "p1",
						"platform": "facebook",
						"platformPostId": "123456_987654322",
						"platformPostUrl": "https://evil.example/phish?x=1",
						"content": "Should be cleared when contentNotRetained is true",
						"contentNotRetained": true,
						"publishedAt": "2026-12-11T08:00:00Z"
					},
					{
						"id":"ext_collab","accountId":"dest","profileId":"p1","platform":"facebook",
						"platformPostId":"999999_123","publishedAt":"2026-12-11T07:00:00Z"
					}
				],
				"pagination": {"hasMore": false, "nextCursor": null}
			}`,
		},
		exchange{request: "GET /v2/metrics/posts?metrics=engagement&postId=ext_1%2Cext_2%2Cext_collab", status: 200, body: `{"data":[
			{"externalPostId":"ext_1","accountId":"dest","profileId":"p1","platform":"facebook","platformPostId":"123456_987654321","isOwner":true},
			{"externalPostId":"ext_2","accountId":"dest","profileId":"p1","platform":"facebook","platformPostId":"123456_987654322","isOwner":null},
			{"externalPostId":"ext_collab","accountId":"dest","profileId":"p1","platform":"facebook","platformPostId":"999999_123","isOwner":false}
		]}`},
		// Metrics fetch for the discovered external post without any ProviderReferences (postId is null).
		exchange{
			request: "GET /v2/metrics/posts?platformPostId=123456_987654321",
			status:  200,
			body: `{
				"data": [
					{
						"postId": null,
						"externalPostId": "ext_1",
						"accountId": "other",
						"profileId": "p1",
						"platform": "facebook",
						"platformPostId": "123456_987654321",
						"syncStatus": "synced",
						"metrics": {"likes": 9999}
					},
					{
						"postId": null,
						"externalPostId": "ext_1",
						"accountId": "dest",
						"profileId": "p1",
						"platform": "facebook",
						"platformPostId": "123456_987654321",
						"syncStatus": "synced",
						"metrics": {
							"impressions": 15420,
							"reach": 9200,
							"likes": 342,
							"comments": 28,
							"shares": 45,
							"clicks": 189,
							"views": 610,
							"engagementRate": 2.69
						}
					}
				]
			}`,
		},
	)

	page1, err := f.ListExternalAnalyticsPosts(t.Context(), platform.NativePostRequest{
		AccountID:      "123456",
		PublishedAfter: after,
		PageSize:       2,
	})
	require.NoError(t, err)
	require.Empty(t, page1.Items)
	require.Equal(t, "cursor_page_2", page1.NextCursor)
	require.Equal(t, platform.NativePostPartial, page1.Coverage)

	// PageSize > 50 clamps to NativePostMaxPageSize (50).
	page2, err := f.ListExternalAnalyticsPosts(t.Context(), platform.NativePostRequest{
		AccountID:      "123456",
		PublishedAfter: after,
		Cursor:         page1.NextCursor,
		PageSize:       200,
	})
	require.NoError(t, err)
	require.Empty(t, page2.NextCursor)
	require.Equal(t, platform.NativePostComplete, page2.Coverage)
	require.Len(t, page2.Items, 2)

	require.Equal(t, platform.NativePostItem{
		ProviderPostID: "123456_987654321",
		Text:           "Native Facebook launch update",
		ExternalURL:    "https://www.facebook.com/permalink.php?id=123456&story_fbid=987654321",
		PublishedAt:    time.Date(2026, 12, 12, 15, 30, 0, 0, time.UTC),
		Origin:         platform.ImportedPostOriginExternal,
	}, page2.Items[0])
	require.Equal(t, platform.NativePostItem{
		ProviderPostID: "123456_987654322",
		Text:           "",
		ExternalURL:    "",
		PublishedAt:    time.Date(2026, 12, 11, 8, 0, 0, 0, time.UTC),
		Origin:         platform.ImportedPostOriginExternal,
	}, page2.Items[1])

	// Feed normalized ProviderPostID directly into FetchContentAnalyticsMeasurements with no delivery reference.
	measurements, err := f.FetchContentAnalyticsMeasurements(t.Context(), "", platform.ContentAnalyticsRequest{
		AccountID:   "123456",
		ExternalIDs: []string{page2.Items[0].ProviderPostID},
	})
	require.NoError(t, err)
	values, meta, err := measurements.ValuesAndMetadata("zernio")
	require.NoError(t, err)
	require.Equal(t, platform.AnalyticsValues{
		platform.MetricImpressions: 15420,
		platform.MetricReach:       9200,
		platform.MetricLikes:       342,
		platform.MetricComments:    28,
		platform.MetricShares:      45,
		platform.MetricClicks:      189,
		platform.MetricViews:       610,
		"engagement_rate":          269,
	}, values)
	require.Equal(t, platform.AnalyticsMetricUnitCount, meta[platform.MetricLikes].Unit)
	require.Equal(t, platform.AnalyticsMetricAggregationLifetimeTotal, meta[platform.MetricLikes].Aggregation)
	require.Equal(t, "zernio", meta[platform.MetricLikes].Source)
}

func TestExternalAnalyticsOwnershipRequiresScopedEvidence(t *testing.T) {
	for _, tt := range []struct {
		name, body string
		status     int
		want       platform.NativePostStatus
	}{
		{"unconfirmed record", `{"data":[]}`, 200, platform.NativePostFailed},
		{"foreign profile", `{"data":[{"accountId":"dest","profileId":"p2","platform":"facebook","externalPostId":"one","platformPostId":"456_123","isOwner":true}]}`, 200, platform.NativePostFailed},
		{"no access", `{"error":{"code":"analytics_addon_required"}}`, 402, platform.NativePostPermissionRequired},
		{"deleted record", `{"data":[],"meta":{"missingIds":["one"]}}`, 200, platform.NativePostPartial},
		{"conflicting page ID", `{"data":[{"accountId":"dest","profileId":"p1","platform":"facebook","externalPostId":"one","platformPostId":"456_123","isOwner":true}]}`, 200, platform.NativePostPartial},
	} {
		t.Run(tt.name, func(t *testing.T) {
			state := AccountState{ProfileID: "p1", FeatureAccess: FeatureAccess{Analytics: read}}
			f := mockAccountForUser(t, "facebook", "dest", "123", state, nil,
				exchange{request: "GET /v2/external-posts?accountId=dest&includeZernioPosts=true&limit=50&platform=facebook&profileId=p1", status: 200, body: `{"data":[{"id":"one","accountId":"dest","profileId":"p1","platform":"facebook","platformPostId":"456_123","publishedAt":"2026-12-10T00:00:00Z"}],"pagination":{"hasMore":true,"nextCursor":"older"}}`},
				exchange{request: "GET /v2/metrics/posts?metrics=engagement&postId=one", status: tt.status, body: tt.body},
			)
			page, err := f.ListExternalAnalyticsPosts(t.Context(), platform.NativePostRequest{AccountID: "123"})
			if tt.want == platform.NativePostPartial {
				require.NoError(t, err)
				require.Empty(t, page.Items)
				require.Equal(t, "older", page.NextCursor)
				return
			}
			var nativeErr *platform.NativePostError
			require.ErrorAs(t, err, &nativeErr)
			require.Equal(t, tt.want, nativeErr.Status)
			require.Empty(t, page)
		})
	}
}

func TestExternalAnalyticsThreadsDiscoveryAndMetricsStates(t *testing.T) {
	f := mockAccount(t, "threads",
		exchange{
			request: "GET /v2/external-posts?accountId=dest&includeZernioPosts=true&limit=50&platform=threads&profileId=p1",
			status:  200,
			body: `{
				"data": [
					{
						"id": "ext_th_1",
						"accountId": "dest",
						"profileId": "p1",
						"platform": "threads",
						"platformPostId": "18042123456789012",
						"platformPostUrl": "https://www.threads.com/@founder/post/ABC123xyz?xmt=tracking",
						"content": "Shipping from Threads",
						"publishedAt": "2026-12-20T09:15:00Z"
					}
				],
				"pagination": {"hasMore": false}
			}`,
		},
		exchange{
			request: "GET /v2/metrics/posts?platformPostId=18042123456789012",
			status:  200,
			body: `{
				"data": [{
					"postId": null,
					"externalPostId": "ext_th_1",
					"accountId": "dest",
					"profileId": "p1",
					"platform": "threads",
					"platformPostId": "18042123456789012",
					"syncStatus": "synced",
					"metrics": {"likes": 164, "comments": 19, "shares": 12, "views": 8210, "reach": null, "saves": null, "clicks": null}
				}]
			}`,
		},
		exchange{
			request: "GET /v2/metrics/posts?platformPostId=18042123456789012",
			status:  200,
			body:    `{"data":[{"postId":null,"externalPostId":"ext_th_1","accountId":"dest","profileId":"p1","platform":"threads","platformPostId":"18042123456789012","syncStatus":"unavailable","metrics":{}}]}`,
		},
		exchange{
			request: "GET /v2/metrics/posts?platformPostId=18042123456789012",
			status:  402,
			body:    `{"error":{"code":"analytics_addon_required","type":"api_error","message":"private detail"}}`,
		},
	)

	// Default PageSize (0) requests limit=50 and omits fromDate when PublishedAfter is zero.
	page, err := f.ListExternalAnalyticsPosts(t.Context(), platform.NativePostRequest{AccountID: "user"})
	require.NoError(t, err)
	require.Equal(t, platform.NativePostComplete, page.Coverage)
	require.Len(t, page.Items, 1)
	require.Equal(t, platform.NativePostItem{
		ProviderPostID: "18042123456789012",
		Text:           "Shipping from Threads",
		ExternalURL:    "https://www.threads.com/@founder/post/ABC123xyz",
		PublishedAt:    time.Date(2026, 12, 20, 9, 15, 0, 0, time.UTC),
		Origin:         platform.ImportedPostOriginExternal,
	}, page.Items[0])

	req := platform.ContentAnalyticsRequest{
		AccountID:   "user",
		ExternalIDs: []string{page.Items[0].ProviderPostID},
	}
	measurements, err := f.FetchContentAnalyticsMeasurements(t.Context(), "", req)
	require.NoError(t, err)
	values, _, err := measurements.ValuesAndMetadata("zernio")
	require.NoError(t, err)
	require.Equal(t, platform.AnalyticsValues{
		platform.MetricLikes:    164,
		platform.MetricComments: 19,
		platform.MetricShares:   12,
		platform.MetricViews:    8210,
	}, values)

	_, err = f.FetchContentAnalyticsMeasurements(t.Context(), "", req)
	var analyticsErr *platform.AnalyticsError
	require.ErrorAs(t, err, &analyticsErr)
	require.Equal(t, platform.AnalyticsStatusUnsupported, analyticsErr.Status)
	require.Equal(t, "zernio_unavailable", analyticsErr.Code)

	_, err = f.FetchContentAnalyticsMeasurements(t.Context(), "", req)
	require.ErrorAs(t, err, &analyticsErr)
	require.Equal(t, platform.AnalyticsStatusPermissionRequired, analyticsErr.Status)
	require.Equal(t, "zernio_access", analyticsErr.Code)
}

func TestExternalAnalyticsLinkedInOrganizationDiscoveryAndMetrics(t *testing.T) {
	state := AccountState{ProfileID: "p1", FeatureAccess: FeatureAccess{Analytics: read}}
	f := mockAccountForUser(t, "linkedin", "dest", "urn:li:organization:42", state, nil,
		exchange{
			request: "GET /v2/external-posts?accountId=dest&includeZernioPosts=true&limit=50&platform=linkedin&profileId=p1",
			status:  200,
			body: `{
				"data": [{
					"id": "ext_li_1",
					"accountId": "dest",
					"profileId": "p1",
					"platform": "linkedin",
					"platformPostId": "urn:li:share:7200000000000000000",
					"platformPostUrl": "https://www.linkedin.com/feed/update/urn:li:share:7200000000000000000",
					"content": "Company update",
					"publishedAt": "2026-12-21T10:00:00Z"
				}],
				"pagination": {"hasMore": false}
			}`,
		},
		exchange{
			request: "GET /v2/metrics/posts?platformPostId=urn%3Ali%3Ashare%3A7200000000000000000",
			status:  200,
			body: `{
				"data": [{
					"postId": null,
					"externalPostId": "ext_li_1",
					"accountId": "dest",
					"profileId": "p1",
					"platform": "linkedin",
					"platformPostId": "urn:li:share:7200000000000000000",
					"syncStatus": "synced",
					"metrics": {"impressions": 4100, "likes": 85, "comments": 9, "shares": 4, "clicks": 60}
				}]
			}`,
		},
	)

	page, err := f.ListExternalAnalyticsPosts(t.Context(), platform.NativePostRequest{AccountID: "urn:li:organization:42"})
	require.NoError(t, err)
	require.Len(t, page.Items, 1)
	require.Equal(t, "urn:li:share:7200000000000000000", page.Items[0].ProviderPostID)

	measurements, err := f.FetchContentAnalyticsMeasurements(t.Context(), "", platform.ContentAnalyticsRequest{
		AccountID:   "urn:li:organization:42",
		ExternalIDs: []string{page.Items[0].ProviderPostID},
	})
	require.NoError(t, err)
	values, _, err := measurements.ValuesAndMetadata("zernio")
	require.NoError(t, err)
	require.Equal(t, platform.AnalyticsValues{
		platform.MetricImpressions: 4100,
		platform.MetricLikes:       85,
		platform.MetricComments:    9,
		platform.MetricShares:      4,
		platform.MetricClicks:      60,
	}, values)
}

func TestExternalAnalyticsIdentityMismatchAndGatesFailClosed(t *testing.T) {
	t.Run("preflight rejects mismatched account, X, member LinkedIn, and disabled analytics without HTTP calls", func(t *testing.T) {
		for _, tt := range []struct {
			name       string
			network    string
			user       string
			analytics  string
			reqAccount string
			wantStatus platform.NativePostStatus
		}{
			{"mismatched request account", "facebook", "page_1", read, "page_2", platform.NativePostPermissionRequired},
			{"empty request account", "facebook", "page_1", read, "", platform.NativePostPermissionRequired},
			{"x blocked", "x", "x_1", read, "x_1", platform.NativePostUnsupported},
			{"linkedin member blocked", "linkedin", "urn:li:person:1", read, "urn:li:person:1", platform.NativePostUnsupported},
			{"analytics disabled", "threads", "th_1", "", "th_1", platform.NativePostPermissionRequired},
		} {
			t.Run(tt.name, func(t *testing.T) {
				state := AccountState{ProfileID: "p1", FeatureAccess: FeatureAccess{Analytics: tt.analytics}}
				f := mockAccountForUser(t, tt.network, "dest", tt.user, state, nil)
				page, err := f.ListExternalAnalyticsPosts(t.Context(), platform.NativePostRequest{AccountID: tt.reqAccount})
				require.ErrorIs(t, err, ErrForbidden)
				require.Empty(t, page)
				var nativeErr *platform.NativePostError
				require.ErrorAs(t, err, &nativeErr)
				require.Equal(t, tt.wantStatus, nativeErr.Status)
			})
		}
	})

	t.Run("response identity mismatch, invalid post ID, or secret echo fails closed for the entire page", func(t *testing.T) {
		validRow := `{"id":"ext_ok","accountId":"dest","profileId":"p1","platform":"facebook","platformPostId":"123_1","content":"ok","publishedAt":"2026-12-20T10:00:00Z"}`
		for _, tt := range []struct {
			name     string
			badRow   string
			wantCode string
		}{
			{
				name:     "foreign accountId",
				badRow:   `{"id":"ext_bad","accountId":"other","profileId":"p1","platform":"facebook","platformPostId":"123_2","content":"x","publishedAt":"2026-12-20T10:00:00Z"}`,
				wantCode: "account_mismatch",
			},
			{
				name:     "foreign profileId",
				badRow:   `{"id":"ext_bad","accountId":"dest","profileId":"p2","platform":"facebook","platformPostId":"123_2","content":"x","publishedAt":"2026-12-20T10:00:00Z"}`,
				wantCode: "account_mismatch",
			},
			{
				name:     "null profileId",
				badRow:   `{"id":"ext_bad","accountId":"dest","profileId":null,"platform":"facebook","platformPostId":"123_2","content":"x","publishedAt":"2026-12-20T10:00:00Z"}`,
				wantCode: "account_mismatch",
			},
			{
				name:     "mismatched platform",
				badRow:   `{"id":"ext_bad","accountId":"dest","profileId":"p1","platform":"instagram","platformPostId":"123_2","content":"x","publishedAt":"2026-12-20T10:00:00Z"}`,
				wantCode: "account_mismatch",
			},
			{
				name:     "empty platformPostId",
				badRow:   `{"id":"ext_bad","accountId":"dest","profileId":"p1","platform":"facebook","platformPostId":"","content":"x","publishedAt":"2026-12-20T10:00:00Z"}`,
				wantCode: "invalid_post_id",
			},
			{
				name:     "comma-injected platformPostId",
				badRow:   `{"id":"ext_bad","accountId":"dest","profileId":"p1","platform":"facebook","platformPostId":"123_2,123_3","content":"x","publishedAt":"2026-12-20T10:00:00Z"}`,
				wantCode: "invalid_post_id",
			},
			{
				name:     "oversized platformPostId exceeding NormalizeNativePostItem limit",
				badRow:   `{"id":"ext_bad","accountId":"dest","profileId":"p1","platform":"facebook","platformPostId":"` + strings.Repeat("a", 501) + `","content":"x","publishedAt":"2026-12-20T10:00:00Z"}`,
				wantCode: "invalid_provider_response",
			},
			{
				name:     "secret echo in content",
				badRow:   `{"id":"ext_bad","accountId":"dest","profileId":"p1","platform":"facebook","platformPostId":"123_2","content":"s\u0065cret","publishedAt":"2026-12-20T10:00:00Z"}`,
				wantCode: "invalid_provider_response",
			},
		} {
			t.Run(tt.name, func(t *testing.T) {
				f := mockAccount(t, "facebook", exchange{
					request: "GET /v2/external-posts?accountId=dest&includeZernioPosts=true&limit=50&platform=facebook&profileId=p1",
					status:  200,
					body:    `{"data":[` + validRow + `,` + tt.badRow + `],"pagination":{"hasMore":false}}`,
				})
				page, err := f.ListExternalAnalyticsPosts(t.Context(), platform.NativePostRequest{AccountID: "user"})
				require.ErrorIs(t, err, errResponse)
				require.NotContains(t, err.Error(), "secret")
				require.Empty(t, page)
				var nativeErr *platform.NativePostError
				require.ErrorAs(t, err, &nativeErr)
				require.Equal(t, platform.NativePostFailed, nativeErr.Status)
				require.Equal(t, tt.wantCode, nativeErr.Code)
			})
		}
	})

	t.Run("content metrics rejects mismatched account and skips foreign rows", func(t *testing.T) {
		f := mockAccount(t, "facebook", exchange{
			request: "GET /v2/metrics/posts?platformPostId=123_1",
			status:  200,
			body: `{"data":[
				{"postId":null,"accountId":"other","profileId":"p1","platform":"facebook","platformPostId":"123_1","syncStatus":"synced","metrics":{"likes":100}},
				{"postId":null,"accountId":"dest","profileId":"p2","platform":"facebook","platformPostId":"123_1","syncStatus":"synced","metrics":{"likes":200}},
				{"postId":null,"accountId":"dest","profileId":"p1","platform":"threads","platformPostId":"123_1","syncStatus":"synced","metrics":{"likes":300}}
			]}`,
		})
		_, err := f.FetchContentAnalyticsMeasurements(t.Context(), "", platform.ContentAnalyticsRequest{
			AccountID:   "other_user",
			ExternalIDs: []string{"123_1"},
		})
		require.ErrorIs(t, err, ErrForbidden)

		_, err = f.FetchContentAnalyticsMeasurements(t.Context(), "", platform.ContentAnalyticsRequest{
			AccountID:   "user",
			ExternalIDs: []string{"123_1"},
		})
		var analyticsErr *platform.AnalyticsError
		require.ErrorAs(t, err, &analyticsErr)
		require.Equal(t, platform.AnalyticsStatusPending, analyticsErr.Status)
	})
}

func TestExternalAnalyticsPaginationAndErrorMapping(t *testing.T) {
	t.Run("request cursor validation rejects oversized or whitespace cursors before HTTP", func(t *testing.T) {
		f := mockAccount(t, "threads")
		for _, badCursor := range []string{strings.Repeat("c", 4097), "   "} {
			page, err := f.ListExternalAnalyticsPosts(t.Context(), platform.NativePostRequest{
				AccountID: "user",
				Cursor:    badCursor,
			})
			require.ErrorIs(t, err, errRequest)
			require.Empty(t, page)
			var nativeErr *platform.NativePostError
			require.ErrorAs(t, err, &nativeErr)
			require.Equal(t, platform.NativePostFailed, nativeErr.Status)
			require.Equal(t, "invalid_cursor", nativeErr.Code)
		}
	})

	t.Run("invalid response envelope or cursor fails closed", func(t *testing.T) {
		for _, tt := range []struct {
			name     string
			cursor   string
			body     string
			wantCode string
		}{
			{"missing data", "", `{"pagination":{"hasMore":false}}`, "invalid_provider_response"},
			{"missing pagination", "", `{"data":[]}`, "invalid_provider_response"},
			{"missing hasMore", "", `{"data":[],"pagination":{}}`, "invalid_provider_response"},
			{"hasMore with empty cursor", "", `{"data":[],"pagination":{"hasMore":true,"nextCursor":""}}`, "invalid_provider_cursor"},
			{"hasMore with whitespace cursor", "", `{"data":[],"pagination":{"hasMore":true,"nextCursor":"  "}}`, "invalid_provider_cursor"},
			{"hasMore repeating previous cursor", "c1", `{"data":[],"pagination":{"hasMore":true,"nextCursor":"c1"}}`, "invalid_provider_cursor"},
			{"hasMore false with non-empty cursor", "", `{"data":[],"pagination":{"hasMore":false,"nextCursor":"stray"}}`, "invalid_provider_cursor"},
		} {
			t.Run(tt.name, func(t *testing.T) {
				reqPath := "GET /v2/external-posts?accountId=dest&includeZernioPosts=true&limit=50&platform=threads&profileId=p1"
				if tt.cursor != "" {
					reqPath = "GET /v2/external-posts?accountId=dest&cursor=" + tt.cursor + "&includeZernioPosts=true&limit=50&platform=threads&profileId=p1"
				}
				f := mockAccount(t, "threads", exchange{request: reqPath, status: 200, body: tt.body})
				page, err := f.ListExternalAnalyticsPosts(t.Context(), platform.NativePostRequest{AccountID: "user", Cursor: tt.cursor})
				require.ErrorIs(t, err, errResponse)
				require.Empty(t, page)
				var nativeErr *platform.NativePostError
				require.ErrorAs(t, err, &nativeErr)
				require.Equal(t, platform.NativePostFailed, nativeErr.Status)
				require.Equal(t, tt.wantCode, nativeErr.Code)
			})
		}
	})

	t.Run("HTTP and transport failures classify into NativePostError without leaking messages", func(t *testing.T) {
		for _, tt := range []struct {
			name         string
			status       int
			body         string
			expectRevoke bool
			wantSentinel error
			wantStatus   platform.NativePostStatus
			wantCode     string
		}{
			{
				name:         "401 invalid credentials revokes key",
				status:       401,
				body:         `{"error":{"code":"invalid_credentials","type":"auth_error","message":"private secret detail"}}`,
				expectRevoke: true,
				wantSentinel: ErrUnauthorized,
				wantStatus:   platform.NativePostPermissionRequired,
				wantCode:     "zernio_access",
			},
			{
				name:         "401 reconnect required does not revoke key",
				status:       401,
				body:         `{"error":{"code":"reconnect_required","type":"api_error","message":"private detail"}}`,
				expectRevoke: false,
				wantSentinel: ErrForbidden,
				wantStatus:   platform.NativePostPermissionRequired,
				wantCode:     "reconnect_required",
			},
			{
				name:       "402 payment required",
				status:     402,
				body:       `{"error":{"code":"payment_required","type":"api_error","message":"private detail"}}`,
				wantStatus: platform.NativePostPermissionRequired,
				wantCode:   "payment_required",
			},
			{
				name:         "403 insufficient permissions",
				status:       403,
				body:         `{"error":{"code":"insufficient_permissions","type":"api_error","message":"private detail"}}`,
				wantSentinel: ErrForbidden,
				wantStatus:   platform.NativePostPermissionRequired,
				wantCode:     "insufficient_permissions",
			},
			{
				name:       "404 account not found",
				status:     404,
				body:       `{"error":{"code":"account_not_found","type":"api_error","message":"private detail"}}`,
				wantStatus: platform.NativePostFailed,
				wantCode:   "account_not_found",
			},
			{
				name:       "500 internal error",
				status:     500,
				body:       `{"error":{"code":"internal_error","type":"api_error","message":"private detail"}}`,
				wantStatus: platform.NativePostFailed,
				wantCode:   "internal_error",
			},
			{
				name:         "transport timeout",
				status:       0,
				wantSentinel: errRequest,
				wantStatus:   platform.NativePostFailed,
				wantCode:     "zernio_request_failed",
			},
		} {
			t.Run(tt.name, func(t *testing.T) {
				revoked := false
				state := AccountState{ProfileID: "p1", FeatureAccess: FeatureAccess{Analytics: read}}
				f := mockAccountForUser(t, "facebook", "dest", "user", state, func(context.Context, string) {
					revoked = true
				}, exchange{
					request: "GET /v2/external-posts?accountId=dest&includeZernioPosts=true&limit=50&platform=facebook&profileId=p1",
					status:  tt.status,
					body:    tt.body,
				})
				page, err := f.ListExternalAnalyticsPosts(t.Context(), platform.NativePostRequest{AccountID: "user"})
				require.Error(t, err)
				require.Empty(t, page)
				require.Equal(t, tt.expectRevoke, revoked)
				require.NotContains(t, err.Error(), "private")
				if tt.wantSentinel != nil {
					require.ErrorIs(t, err, tt.wantSentinel)
				}
				var nativeErr *platform.NativePostError
				require.ErrorAs(t, err, &nativeErr)
				require.Equal(t, tt.wantStatus, nativeErr.Status)
				require.Equal(t, tt.wantCode, nativeErr.Code)
			})
		}
	})

	t.Run("429 preserves Retry-After on NativePostError", func(t *testing.T) {
		c := New()
		c.policy.Resolver = resolver{}
		c.http.Transport = roundTrip(func(req *http.Request) (*http.Response, error) {
			require.Equal(t, "GET", req.Method)
			require.Equal(t, "/v2/external-posts?accountId=dest&includeZernioPosts=true&limit=50&platform=facebook&profileId=p1", req.URL.RequestURI())
			headers := http.Header{"Retry-After": {"120"}}
			return &http.Response{
				StatusCode: http.StatusTooManyRequests,
				Header:     headers,
				Body:       io.NopCloser(strings.NewReader(`{"error":{"code":"rate_limited","type":"api_error","message":"slow down"}}`)),
				Request:    req,
			}, nil
		})
		state := AccountState{ProfileID: "p1", FeatureAccess: FeatureAccess{Analytics: read}}
		f := c.Features("facebook", "dest", "user", state, func(context.Context) (string, error) { return "secret", nil }, func(context.Context, string) { t.Fatal("unexpected key revocation") })

		page, err := f.ListExternalAnalyticsPosts(t.Context(), platform.NativePostRequest{AccountID: "user"})
		require.Error(t, err)
		require.Empty(t, page)
		var nativeErr *platform.NativePostError
		require.ErrorAs(t, err, &nativeErr)
		require.Equal(t, platform.NativePostRateLimited, nativeErr.Status)
		require.Equal(t, "rate_limited", nativeErr.Code)
		require.Equal(t, 120*time.Second, nativeErr.RetryAfter)
	})
}
