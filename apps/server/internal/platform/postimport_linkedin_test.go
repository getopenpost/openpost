package platform

import (
	"net/http"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestLinkedInAnalyticsTracksTheMembersRepostsWithoutImportingTheOriginal(t *testing.T) {
	entities := map[string]bool{}
	ReplaceHTTPClientForTest(t, &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.URL.Path == "/rest/memberCreatorPostAnalytics" {
			entities[r.URL.Query().Get("entity")] = true
			return jsonResponse(r, `{"elements":[{"count":3}]}`), nil
		}
		require.Equal(t, "/rest/posts", r.URL.Path)
		require.Equal(t, "urn:li:person:me", r.URL.Query().Get("author"))
		return jsonResponse(r, `{"elements":[
			{"id":"urn:li:share:21","author":"urn:li:person:me","commentary":"My take","publishedAt":1791028800000,"lifecycleState":"PUBLISHED","visibility":"PUBLIC","reshareContext":{"parent":"urn:li:share:11","root":"urn:li:share:10"}},
			{"id":"urn:li:ugcPost:22","author":"urn:li:person:me","publishedAt":1791028800000,"lifecycleState":"PUBLISHED","visibility":"PUBLIC","content":{"reshareContext":{"parent":"urn:li:share:11"}}},
			{"id":"urn:li:share:11","author":"urn:li:person:other","publishedAt":1791028800000,"lifecycleState":"PUBLISHED","visibility":"PUBLIC","reshareContext":{"parent":"urn:li:share:10"}},
			{"id":"urn:li:share:23","author":"urn:li:person:me","publishedAt":1791028800000,"lifecycleState":"PUBLISHED","visibility":"PUBLIC","reshareContext":{"parent":"urn:li:share:23"}},
			{"id":"urn:li:share:24","author":"urn:li:person:me","publishedAt":1791028800000,"lifecycleState":"PUBLISHED","visibility":"PUBLIC","reshareContext":{"parent":"urn:li:share:11","root":"urn:li:share:24"}},
			{"id":"urn:li:activity:25","author":"urn:li:person:me","publishedAt":1791028800000,"lifecycleState":"PUBLISHED","visibility":"PUBLIC","reshareContext":{"parent":"urn:li:share:11"}},
			{"id":"urn:li:share:26","author":"urn:li:person:me","publishedAt":1791028800000,"lifecycleState":"PUBLISHED","visibility":"CONNECTIONS","reshareContext":{"parent":"urn:li:share:11"}}
		]}`), nil
	})})
	adapter := communityManagementAdapter(t)
	adapter.enableMemberReads = true
	req := NativePostRequest{AccountID: "urn:li:person:me"}
	library, err := adapter.ListNativePosts(t.Context(), "token", req)
	require.NoError(t, err)
	require.Empty(t, library.Items)

	req.IncludeReposts = true
	page, err := adapter.ListNativePosts(t.Context(), "token", req)
	require.NoError(t, err)
	require.Len(t, page.Items, 2)
	require.Equal(t, "My take", page.Items[0].Text)
	require.EqualValues(t, "https://www.linkedin.com/feed/update/urn:li:share:21", page.Items[0].ExternalURL)
	require.Empty(t, page.Items[1].Text)
	for _, item := range page.Items {
		require.Empty(t, item.IdentityAliases)
		_, err := adapter.FetchContentAnalytics(t.Context(), "token", ContentAnalyticsRequest{
			AccountID: req.AccountID, ExternalIDs: []string{item.ProviderPostID},
		})
		require.NoError(t, err)
	}
	require.Equal(t, map[string]bool{"(share:urn:li:share:21)": true, "(ugc:urn:li:ugcPost:22)": true}, entities)
}
