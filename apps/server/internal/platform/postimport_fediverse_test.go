package platform

import (
	"net/http"
	"net/url"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestCommunityAuthoredPostHistory(t *testing.T) {
	const instance = "https://home.example"
	for _, tt := range []struct {
		name   string
		reader NativePostReader
		path   string
		posts  string
	}{
		{"Lemmy", NewLemmyAdapter(instance), "/api/v3/user", `[
			{"post":{"id":12,"creator_id":6,"name":"Update","published":"2026-10-12T10:00:00Z"},"creator":{"id":6}},
			{"post":{"id":11,"creator_id":9,"name":"Foreign","published":"2026-10-11T10:00:00Z"},"creator":{"id":9}}
		]`},
		{"PieFed", NewPieFedAdapter(instance), "/api/alpha/user", `[
			{"post":{"id":12,"user_id":6,"title":"Update","published":"2026-10-12T10:00:00Z"},"creator":{"id":6}},
			{"post":{"id":11,"user_id":9,"title":"Foreign","published":"2026-10-11T10:00:00Z"},"creator":{"id":9}}
		]`},
	} {
		t.Run(tt.name, func(t *testing.T) {
			original := httpClient
			t.Cleanup(func() { httpClient = original })
			var queries []url.Values
			httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
				require.Equal(t, "Bearer jwt", r.Header.Get("Authorization"))
				require.Equal(t, instance+tt.path, r.URL.Scheme+"://"+r.URL.Host+r.URL.Path)
				queries = append(queries, r.URL.Query())
				if len(queries) == 1 {
					return jsonResponse(r, `{"person_view":{"person":{"id":6}},"posts":`+tt.posts+`,"comments":[{"comment":{"id":42}}]}`), nil
				}
				return jsonResponse(r, `{"person_view":{"person":{"id":9}},"posts":[]}`), nil
			})}
			input := NativePostRequest{AccountID: "6", PageSize: 2}
			page, err := tt.reader.ListNativePosts(t.Context(), "jwt", input)
			require.NoError(t, err)
			require.Len(t, page.Items, 1)
			require.Equal(t, "12", page.Items[0].ProviderPostID)
			require.Equal(t, NativePostPartial, page.Coverage)
			require.Equal(t, "2", page.NextCursor)
			input.Cursor = page.NextCursor
			_, err = tt.reader.ListNativePosts(t.Context(), "jwt", input)
			require.Len(t, queries, 2)
			for i, page := range []string{"1", "2"} {
				want := url.Values{"person_id": {"6"}, "page": {page}, "limit": {"2"}, "sort": {"New"}, "saved_only": {"false"}}
				if tt.name == "PieFed" {
					want.Set("include_content", "true")
				}
				require.Equal(t, want, queries[i])
			}
			var failure *NativePostError
			require.ErrorAs(t, err, &failure, "wrong account must not mark history complete")
			require.Equal(t, NativePostFailed, failure.Status)
		})
	}
}

func TestPieFedHistoryHandlesInstancePageLimit(t *testing.T) {
	original := httpClient
	t.Cleanup(func() { httpClient = original })
	var pages []string
	httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		page := r.URL.Query().Get("page")
		pages = append(pages, page)
		switch page {
		case "1":
			return jsonResponse(r, `{"posts":[{"post":{"id":12,"user_id":6,"published":"2026-10-12T10:00:00Z"},"creator":{"id":6}}]}`), nil
		case "2":
			return jsonResponse(r, `{"posts":[{"post":{"id":10,"user_id":6,"published":"2026-10-11T10:00:00Z"},"creator":{"id":6}}]}`), nil
		default:
			return jsonResponse(r, `{"posts":[]}`), nil
		}
	})}
	reader := NewPieFedAdapter("https://home.example")
	input := NativePostRequest{AccountID: "6", PageSize: 50}
	for _, id := range []string{"12", "10"} {
		page, err := reader.ListNativePosts(t.Context(), "jwt", input)
		require.NoError(t, err)
		require.Len(t, page.Items, 1)
		require.Equal(t, id, page.Items[0].ProviderPostID)
		require.Equal(t, NativePostPartial, page.Coverage)
		input.Cursor = page.NextCursor
	}
	last, err := reader.ListNativePosts(t.Context(), "jwt", input)
	require.NoError(t, err)
	require.Equal(t, []string{"1", "2", "3"}, pages)
	require.Equal(t, NativePostComplete, last.Coverage)
	require.Empty(t, last.NextCursor)
}

func TestLemmyHistoryMissingPostsIsNotComplete(t *testing.T) {
	original := httpClient
	t.Cleanup(func() { httpClient = original })
	httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		return jsonResponse(r, `{"person_view":{"person":{"id":6}},"posts":null}`), nil
	})}
	_, err := NewLemmyAdapter("https://home.example").ListNativePosts(t.Context(), "jwt", NativePostRequest{AccountID: "6"})
	var failure *NativePostError
	require.ErrorAs(t, err, &failure)
	require.Equal(t, "empty_provider_response", failure.Code)
}
