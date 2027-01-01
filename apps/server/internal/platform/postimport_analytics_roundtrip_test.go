package platform

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// stripTrackingParams mirrors services/analytics.trackingURL query filtering
// so roundtrip tests prove production stored URLs still match native items.
func stripTrackingParams(t *testing.T, raw string) string {
	t.Helper()
	u, err := url.Parse(strings.TrimSpace(raw))
	require.NoError(t, err)
	values := u.Query()
	for name := range values {
		switch name {
		case "v", "id", "story_fbid", "fbid", "video_id", "post_id", "photo_id", "item_id":
		default:
			values.Del(name)
		}
	}
	u.RawQuery = values.Encode()
	u.Fragment = ""
	u.ForceQuery = false
	return u.String()
}

// TestDirectProvidersNativeReadURLMatchAndContentAnalytics verifies that every
// supported direct provider's NativePostReader output (ProviderPostID,
// ExternalURL, IdentityAliases) matches pasted user URLs safely via
// ExternalPostURLMatches AND flows cleanly into that provider's
// AnalyticsAdapter.FetchContentAnalytics with ExternalIDs=[]string{item.ProviderPostID}.
func TestDirectProvidersNativeReadURLMatchAndContentAnalytics(t *testing.T) {
	now := time.Date(2026, 10, 10, 12, 0, 0, 0, time.UTC)
	after := time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC)

	tests := []struct {
		name              string
		provider          string
		accountID         string
		instanceURL       string
		grantedScopes     []string
		pastedURL         string
		lookalikeURL      string
		newAdapter        func() Adapter
		handler           func(t *testing.T, r *http.Request) (*http.Response, error)
		wantID            string
		wantMetrics       AnalyticsValues
		wantAnalyticsCode string
		checkMeasurements bool
	}{
		{
			name:          "tiktok",
			provider:      "tiktok",
			accountID:     "open_id_1",
			grantedScopes: []string{"video.list"},
			pastedURL:     "https://m.tiktok.com/v/7412345678901234567.html?_r=1",
			lookalikeURL:  "https://tiktok.com.evil.test/@founder/video/7412345678901234567",
			newAdapter:    func() Adapter { return NewTikTokAdapter("cid", "sec", "") },
			handler: func(t *testing.T, r *http.Request) (*http.Response, error) {
				switch {
				case strings.Contains(r.URL.Path, "/v2/video/list/"):
					return jsonResponse(r, `{"data":{"videos":[{"id":"7412345678901234567","title":"Launch","video_description":"Shipped","create_time":1791028800,"share_url":"https://www.tiktok.com/@founder/video/7412345678901234567?utm_campaign=client_share"}],"cursor":0,"has_more":false},"error":{"code":"ok"}}`), nil
				case strings.Contains(r.URL.Path, "/v2/video/query/"):
					var req struct {
						Filters struct {
							VideoIDs []string `json:"video_ids"`
						} `json:"filters"`
					}
					require.NoError(t, json.NewDecoder(r.Body).Decode(&req))
					require.Equal(t, []string{"7412345678901234567"}, req.Filters.VideoIDs)
					return jsonResponse(r, `{"data":{"videos":[{"id":"7412345678901234567","like_count":18,"comment_count":4,"share_count":3,"view_count":420}]},"error":{"code":"ok"}}`), nil
				default:
					t.Fatalf("unexpected tiktok request %s", r.URL)
					return nil, nil
				}
			},
			wantID:      "7412345678901234567",
			wantMetrics: AnalyticsValues{MetricLikes: 18, MetricComments: 4, MetricShares: 3, MetricViews: 420},
		},
		{
			name:          "instagram facebook login",
			provider:      "instagram",
			accountID:     "17841400001",
			grantedScopes: []string{"instagram_basic", "instagram_manage_insights"},
			pastedURL:     "https://www.instagram.com/mybrand/reel/C9ReelCode/?igsh=abc",
			lookalikeURL:  "https://instagram.com.evil.test/p/C9ReelCode/",
			newAdapter:    func() Adapter { return NewInstagramAdapter("cid", "sec", "") },
			handler: func(t *testing.T, r *http.Request) (*http.Response, error) {
				switch {
				case strings.HasSuffix(r.URL.Path, "/17841400001/media"):
					return jsonResponse(r, `{"data":[{"id":"17895695668004550","caption":"Hello IG","timestamp":"2026-10-03T12:00:00+0000","permalink":"https://www.instagram.com/p/C9ReelCode/"}]}`), nil
				case strings.HasSuffix(r.URL.Path, "/17895695668004550"):
					return jsonResponse(r, `{"like_count":25,"comments_count":6}`), nil
				case strings.HasSuffix(r.URL.Path, "/17895695668004550/insights"):
					return jsonResponse(r, `{"data":[{"name":"views","values":[{"value":300}]},{"name":"reach","values":[{"value":210}]},{"name":"saved","values":[{"value":9}]},{"name":"shares","values":[{"value":5}]},{"name":"reposts","values":[{"value":2}]}]}`), nil
				default:
					t.Fatalf("unexpected instagram request %s", r.URL)
					return nil, nil
				}
			},
			wantID:      "17895695668004550",
			wantMetrics: AnalyticsValues{MetricLikes: 25, MetricComments: 6, MetricViews: 300, MetricReach: 210, MetricSaves: 9, MetricShares: 5, MetricReposts: 2},
		},
		{
			name:          "instagram direct login",
			provider:      "instagram",
			accountID:     "17841400002",
			grantedScopes: []string{"instagram_business_basic", "instagram_business_manage_insights"},
			pastedURL:     "https://instagram.com/reels/C9DirectCode?utm_source=ig_web_copy_link",
			lookalikeURL:  "https://l.instagram.com/?u=https%3A%2F%2Fwww.instagram.com%2Fp%2FC9DirectCode%2F",
			newAdapter:    func() Adapter { return NewInstagramLoginAdapter("cid", "sec", "") },
			handler: func(t *testing.T, r *http.Request) (*http.Response, error) {
				require.Equal(t, "graph.instagram.com", r.URL.Host)
				switch {
				case strings.HasSuffix(r.URL.Path, "/17841400002/media"):
					return jsonResponse(r, `{"data":[{"id":"17895695668004551","caption":"Direct IG","timestamp":"2026-10-03T12:00:00+0000","permalink":"https://www.instagram.com/reel/C9DirectCode/"}]}`), nil
				case strings.HasSuffix(r.URL.Path, "/17895695668004551"):
					return jsonResponse(r, `{"like_count":10,"comments_count":1}`), nil
				case strings.HasSuffix(r.URL.Path, "/17895695668004551/insights"):
					return jsonResponse(r, `{"data":[{"name":"views","values":[{"value":90}]},{"name":"reach","values":[{"value":70}]}]}`), nil
				default:
					t.Fatalf("unexpected instagram login request %s", r.URL)
					return nil, nil
				}
			},
			wantID:      "17895695668004551",
			wantMetrics: AnalyticsValues{MetricLikes: 10, MetricComments: 1, MetricViews: 90, MetricReach: 70},
		},
		{
			name:              "youtube",
			provider:          "youtube",
			accountID:         "UCchannel1",
			grantedScopes:     []string{"https://www.googleapis.com/auth/youtube.readonly", "https://www.googleapis.com/auth/yt-analytics.readonly"},
			pastedURL:         "https://youtu.be/dQw4w9WgXcQ?si=share123&t=12",
			lookalikeURL:      "https://youtube.com.evil.test/watch?v=dQw4w9WgXcQ",
			newAdapter:        func() Adapter { return NewYouTubeAdapter("cid", "sec", "") },
			checkMeasurements: true,
			handler: func(t *testing.T, r *http.Request) (*http.Response, error) {
				switch {
				case strings.HasSuffix(r.URL.Path, "/channels"):
					return jsonResponse(r, `{"items":[{"id":"UCchannel1","contentDetails":{"relatedPlaylists":{"uploads":"UUchannel1"}}}]}`), nil
				case strings.HasSuffix(r.URL.Path, "/playlistItems"):
					return jsonResponse(r, `{"items":[{"contentDetails":{"videoId":"dQw4w9WgXcQ"}}]}`), nil
				case strings.HasSuffix(r.URL.Path, "/videos") && r.URL.Query().Get("part") == "snippet,status":
					return jsonResponse(r, `{"items":[{"id":"dQw4w9WgXcQ","snippet":{"channelId":"UCchannel1","title":"Demo","description":"Desc","publishedAt":"2026-10-03T12:00:00Z"},"status":{"privacyStatus":"public","uploadStatus":"processed"}}]}`), nil
				case strings.HasSuffix(r.URL.Path, "/videos") && r.URL.Query().Get("part") == "statistics":
					require.Equal(t, "dQw4w9WgXcQ", r.URL.Query().Get("id"))
					return jsonResponse(r, `{"items":[{"statistics":{"viewCount":"500","likeCount":"42","commentCount":"7"}}]}`), nil
				case strings.HasSuffix(r.URL.Path, "/reports"):
					require.Equal(t, "video==dQw4w9WgXcQ", r.URL.Query().Get("filters"))
					return jsonResponse(r, `{"columnHeaders":[{"name":"views"},{"name":"likes"}],"rows":[[500,42]]}`), nil
				default:
					t.Fatalf("unexpected youtube request %s", r.URL)
					return nil, nil
				}
			},
			wantID:      "dQw4w9WgXcQ",
			wantMetrics: AnalyticsValues{MetricViews: 500, MetricLikes: 42, MetricComments: 7},
		},
		{
			name:          "threads",
			provider:      "threads",
			accountID:     "9001",
			grantedScopes: []string{"threads_basic", "threads_manage_insights"},
			pastedURL:     "https://www.threads.com/@founder/post/C9ThreadsId?xmt=AQG1",
			lookalikeURL:  "https://threads.com.evil.test/@founder/post/C9ThreadsId",
			newAdapter:    func() Adapter { return NewThreadsAdapter("cid", "sec", "") },
			handler: func(t *testing.T, r *http.Request) (*http.Response, error) {
				switch {
				case strings.HasSuffix(r.URL.Path, "/9001/threads"):
					return jsonResponse(r, `{"data":[{"id":"1800123456","owner":{"id":"9001"},"text":"Hello Threads","timestamp":"2026-10-03T12:00:00+0000","permalink":"https://www.threads.net/@founder/post/C9ThreadsId"}]}`), nil
				case strings.HasSuffix(r.URL.Path, "/1800123456/insights"):
					return jsonResponse(r, `{"data":[{"name":"views","values":[{"value":150}]},{"name":"likes","values":[{"value":14}]},{"name":"replies","values":[{"value":3}]},{"name":"reposts","values":[{"value":2}]},{"name":"quotes","values":[{"value":1}]},{"name":"shares","values":[{"value":4}]}]}`), nil
				default:
					t.Fatalf("unexpected threads request %s", r.URL)
					return nil, nil
				}
			},
			wantID:      "1800123456",
			wantMetrics: AnalyticsValues{MetricViews: 150, MetricLikes: 14, MetricComments: 3, MetricReposts: 2, MetricQuotes: 1, MetricShares: 4},
		},
		{
			name:          "facebook page post",
			provider:      "facebook",
			accountID:     "42001",
			grantedScopes: []string{"pages_read_engagement", "read_insights"},
			pastedURL:     "https://m.facebook.com/permalink.php?story_fbid=pfbid02FbPost&id=42001&fbclid=track",
			lookalikeURL:  "https://facebook.com.evil.test/42001/posts/987654",
			newAdapter:    func() Adapter { return NewFacebookAdapter("cid", "sec", "") },
			handler: func(t *testing.T, r *http.Request) (*http.Response, error) {
				switch {
				case strings.HasSuffix(r.URL.Path, "/42001/posts"):
					return jsonResponse(r, `{"data":[{"id":"42001_987654","message":"Hello FB","created_time":"2026-10-03T12:00:00+0000","from":{"id":"42001"},"permalink_url":"https://www.facebook.com/mybrand/posts/pfbid02FbPost","attachments":{"data":[{"target":{"id":"photo777"}}]}}]}`), nil
				case strings.HasSuffix(r.URL.Path, "/42001_987654"):
					return jsonResponse(r, `{"reactions":{"summary":{"total_count":19}},"comments":{"summary":{"total_count":5}},"shares":{"count":3}}`), nil
				case strings.HasSuffix(r.URL.Path, "/42001_987654/insights"):
					return jsonResponse(r, `{"data":[{"name":"post_media_view","values":[{"value":310}]},{"name":"post_total_media_view_unique","values":[{"value":240}]},{"name":"post_clicks","values":[{"value":12}]}]}`), nil
				default:
					t.Fatalf("unexpected facebook request %s", r.URL)
					return nil, nil
				}
			},
			wantID:      "42001_987654",
			wantMetrics: AnalyticsValues{MetricReactions: 19, MetricComments: 5, MetricShares: 3, MetricImpressions: 310, MetricReach: 240, MetricClicks: 12},
		},
		{
			name:          "linkedin organization share",
			provider:      "linkedin",
			accountID:     "urn:li:organization:2414183",
			grantedScopes: []string{"r_organization_social", "rw_organization_admin"},
			pastedURL:     "https://www.linkedin.com/posts/acme_launch-share-7123456789-AbCd?utm_source=share",
			lookalikeURL:  "https://evil.linkedin.com/feed/update/urn:li:share:7123456789",
			newAdapter:    func() Adapter { return NewLinkedInAdapter("cid", "sec", "", false, true) },
			handler: func(t *testing.T, r *http.Request) (*http.Response, error) {
				switch r.URL.Path {
				case "/rest/posts":
					return jsonResponse(r, `{"elements":[{"id":"urn:li:share:7123456789","author":"urn:li:organization:2414183","commentary":"Launched","publishedAt":1791028800000,"lifecycleState":"PUBLISHED","visibility":"PUBLIC","distribution":{"feedDistribution":"MAIN_FEED"}}],"paging":{"links":[]}}`), nil
				case "/rest/organizationalEntityShareStatistics":
					require.Equal(t, "urn:li:organization:2414183", r.URL.Query().Get("organizationalEntity"))
					require.Contains(t, r.URL.RawQuery, "shares=List(urn%3Ali%3Ashare%3A7123456789)")
					return jsonResponse(r, `{"elements":[{"totalShareStatistics":{"clickCount":11,"commentCount":4,"impressionCount":600,"likeCount":22,"shareCount":5,"uniqueImpressionsCount":450}}]}`), nil
				default:
					t.Fatalf("unexpected linkedin request %s", r.URL)
					return nil, nil
				}
			},
			wantID:      "urn:li:share:7123456789",
			wantMetrics: AnalyticsValues{MetricClicks: 11, MetricComments: 4, MetricImpressions: 600, MetricLikes: 22, MetricShares: 5, MetricReach: 450},
		},
		{
			name:          "linkedin organization ugcPost",
			provider:      "linkedin",
			accountID:     "urn:li:organization:2414183",
			grantedScopes: []string{"r_organization_social", "rw_organization_admin"},
			pastedURL:     "https://www.linkedin.com/posts/acme_video-ugcPost-7999888777-XyZ1?rcm=track",
			lookalikeURL:  "https://www.linkedin.com/posts/acme_video-activity-7999888777-XyZ1",
			newAdapter:    func() Adapter { return NewLinkedInAdapter("cid", "sec", "", false, true) },
			handler: func(t *testing.T, r *http.Request) (*http.Response, error) {
				switch r.URL.Path {
				case "/rest/posts":
					return jsonResponse(r, `{"elements":[{"id":"urn:li:ugcPost:7999888777","author":"urn:li:organization:2414183","commentary":"Video","publishedAt":1791028800000,"lifecycleState":"PUBLISHED","visibility":"PUBLIC","distribution":{"feedDistribution":"MAIN_FEED"}}],"paging":{"links":[]}}`), nil
				case "/rest/organizationalEntityShareStatistics":
					require.Contains(t, r.URL.RawQuery, "ugcPosts=List(urn%3Ali%3AugcPost%3A7999888777)")
					return jsonResponse(r, `{"elements":[{"totalShareStatistics":{"clickCount":3,"commentCount":1,"impressionCount":200,"likeCount":9,"shareCount":2,"uniqueImpressionsCount":160}}]}`), nil
				default:
					t.Fatalf("unexpected linkedin ugc request %s", r.URL)
					return nil, nil
				}
			},
			wantID:      "urn:li:ugcPost:7999888777",
			wantMetrics: AnalyticsValues{MetricClicks: 3, MetricComments: 1, MetricImpressions: 200, MetricLikes: 9, MetricShares: 2, MetricReach: 160},
		},
		{
			name:         "bluesky",
			provider:     "bluesky",
			accountID:    "did:plc:founder1",
			pastedURL:    "https://bsky.app/profile/did:plc:founder1/post/3k2post?utm_source=share",
			lookalikeURL: "https://bsky.app/profile/other.bsky.social/post/3k2post",
			newAdapter:   func() Adapter { return NewBlueskyAdapter("https://bsky.social") },
			handler: func(t *testing.T, r *http.Request) (*http.Response, error) {
				switch {
				case strings.HasSuffix(r.URL.Path, "/xrpc/app.bsky.feed.getAuthorFeed"):
					return jsonResponse(r, `{"feed":[{"post":{"uri":"at://did:plc:founder1/app.bsky.feed.post/3k2post","author":{"did":"did:plc:founder1","handle":"founder.bsky.social"},"record":{"text":"Hello bsky","createdAt":"2026-10-03T12:00:00Z"},"indexedAt":"2026-10-03T12:00:00Z"}}]}`), nil
				case strings.HasSuffix(r.URL.Path, "/xrpc/app.bsky.feed.getPosts"):
					require.Equal(t, "at://did:plc:founder1/app.bsky.feed.post/3k2post", r.URL.Query().Get("uris"))
					return jsonResponse(r, `{"posts":[{"likeCount":13,"repostCount":4,"quoteCount":2,"replyCount":1}]}`), nil
				default:
					t.Fatalf("unexpected bluesky request %s", r.URL)
					return nil, nil
				}
			},
			wantID:      "at://did:plc:founder1/app.bsky.feed.post/3k2post",
			wantMetrics: AnalyticsValues{MetricLikes: 13, MetricReposts: 4, MetricQuotes: 2, MetricComments: 1},
		},
		{
			name:         "mastodon without redundant request instanceURL",
			provider:     "mastodon",
			accountID:    "42",
			instanceURL:  "", // proves fallback to adapter's bound instanceURL
			pastedURL:    "https://mastodon.example/users/founder/statuses/109876?utm_source=share",
			lookalikeURL: "https://mastodon.example.evil.test/@founder/109876",
			newAdapter:   func() Adapter { return NewMastodonAdapter("cid", "sec", "", "https://mastodon.example") },
			handler: func(t *testing.T, r *http.Request) (*http.Response, error) {
				require.Equal(t, "mastodon.example", r.URL.Host)
				switch r.URL.Path {
				case "/api/v1/accounts/42/statuses":
					return jsonResponse(r, `[{"id":"109876","visibility":"public","created_at":"2026-10-03T12:00:00Z","content":"<p>Hello Masto</p>","url":"https://mastodon.example/@founder/109876","account":{"id":"42"}}]`), nil
				case "/api/v1/statuses/109876":
					return jsonResponse(r, `{"favourites_count":8,"reblogs_count":3,"replies_count":2}`), nil
				default:
					t.Fatalf("unexpected mastodon request %s", r.URL)
					return nil, nil
				}
			},
			wantID:      "109876",
			wantMetrics: AnalyticsValues{MetricLikes: 8, MetricReposts: 3, MetricComments: 2},
		},
		{
			name:         "pixelfed",
			provider:     "pixelfed",
			accountID:    "42",
			instanceURL:  "https://pixelfed.example",
			pastedURL:    "https://pixelfed.example/i/web/post/554433?utm_source=copy",
			lookalikeURL: "https://other.pixelfed.example/p/founder/554433",
			newAdapter:   func() Adapter { return NewPixelfedAdapter("cid", "sec", "", "https://pixelfed.example") },
			handler: func(t *testing.T, r *http.Request) (*http.Response, error) {
				switch r.URL.Path {
				case "/api/v1/accounts/42/statuses":
					return jsonResponse(r, `[{"id":"554433","visibility":"public","created_at":"2026-10-03T12:00:00Z","content":"<p>Photo</p>","url":"https://pixelfed.example/p/founder/554433","account":{"id":"42"}}]`), nil
				case "/api/v1/statuses/554433":
					return jsonResponse(r, `{"favourites_count":15,"reblogs_count":2,"replies_count":4}`), nil
				default:
					t.Fatalf("unexpected pixelfed request %s", r.URL)
					return nil, nil
				}
			},
			wantID:      "554433",
			wantMetrics: AnalyticsValues{MetricLikes: 15, MetricReposts: 2, MetricComments: 4},
		},
		{
			name:         "peertube with shortUUID alias and uuid analytics",
			provider:     "peertube",
			accountID:    "42",
			instanceURL:  "https://video.example",
			pastedURL:    "https://video.example/w/sHoRt99?start=10s",
			lookalikeURL: "https://video.example.evil.test/w/sHoRt99",
			newAdapter:   func() Adapter { return NewPeerTubeAdapter("https://video.example") },
			handler: func(t *testing.T, r *http.Request) (*http.Response, error) {
				switch r.URL.Path {
				case "/api/v1/video-channels/42/videos":
					return jsonResponse(r, `{"total":1,"data":[{"id":7,"uuid":"9c9de5e8-0a1e-484a-b099-e80766180a6d","shortUUID":"sHoRt99","name":"Demo","description":"Video desc","publishedAt":"2026-10-03T12:00:00Z","url":"https://video.example/videos/watch/9c9de5e8-0a1e-484a-b099-e80766180a6d","channel":{"id":42},"privacy":{"id":1}}]}`), nil
				case "/api/v1/videos/9c9de5e8-0a1e-484a-b099-e80766180a6d":
					return jsonResponse(r, `{"id":7,"uuid":"9c9de5e8-0a1e-484a-b099-e80766180a6d","shortUUID":"sHoRt99","views":88,"likes":9,"dislikes":1}`), nil
				default:
					t.Fatalf("unexpected peertube request %s", r.URL)
					return nil, nil
				}
			},
			wantID:      "9c9de5e8-0a1e-484a-b099-e80766180a6d",
			wantMetrics: AnalyticsValues{MetricViews: 88, MetricLikes: 9},
		},
		{
			name:         "lemmy",
			provider:     "lemmy",
			accountID:    "42",
			instanceURL:  "https://lemmy.example",
			pastedURL:    "https://lemmy.example/post/77?scrollToComments=true",
			lookalikeURL: "https://lemmy.example/post/77/999",
			newAdapter:   func() Adapter { return NewLemmyAdapter("https://lemmy.example") },
			handler: func(t *testing.T, r *http.Request) (*http.Response, error) {
				switch r.URL.Path {
				case "/api/v3/user":
					return jsonResponse(r, `{"posts":[{"post":{"id":77,"creator_id":42,"name":"Launch","body":"Details","published":"2026-10-03T12:00:00","ap_id":"https://lemmy.example/post/77"},"creator":{"id":42}}]}`), nil
				case "/api/v3/post":
					require.Equal(t, "77", r.URL.Query().Get("id"))
					return jsonResponse(r, `{"post_view":{"post":{"id":77},"counts":{"upvotes":31,"comments":6}}}`), nil
				default:
					t.Fatalf("unexpected lemmy request %s", r.URL)
					return nil, nil
				}
			},
			wantID:      "77",
			wantMetrics: AnalyticsValues{MetricLikes: 31, MetricComments: 6},
		},
		{
			name:         "piefed",
			provider:     "piefed",
			accountID:    "42",
			instanceURL:  "https://piefed.example",
			pastedURL:    "https://piefed.example/post/88/?utm_source=share",
			lookalikeURL: "https://other.piefed.example/post/88",
			newAdapter:   func() Adapter { return NewPieFedAdapter("https://piefed.example") },
			handler: func(t *testing.T, r *http.Request) (*http.Response, error) {
				switch r.URL.Path {
				case "/api/alpha/user":
					return jsonResponse(r, `{"posts":[{"post":{"id":88,"user_id":42,"title":"Update","body":"Notes","published":"2026-10-03T12:00:00Z","ap_id":"https://piefed.example/post/88"},"creator":{"id":42}}]}`), nil
				case "/api/alpha/post":
					require.Equal(t, "88", r.URL.Query().Get("id"))
					return jsonResponse(r, `{"post_view":{"post":{"id":88},"counts":{"upvotes":14,"comments":3}}}`), nil
				default:
					t.Fatalf("unexpected piefed request %s", r.URL)
					return nil, nil
				}
			},
			wantID:      "88",
			wantMetrics: AnalyticsValues{MetricLikes: 14, MetricComments: 3},
		},
		{
			name:              "pinterest",
			provider:          "pinterest",
			accountID:         "pin-user",
			grantedScopes:     []string{"pins:read", "boards:read", "user_accounts:read"},
			pastedURL:         "https://pinterest.co.uk/pin/my-pin--993607355001234567/?invite_code=abc",
			lookalikeURL:      "https://evil.pinterest.com/pin/993607355001234567/",
			newAdapter:        func() Adapter { return NewPinterestAdapter("cid", "sec", "https://app.test/cb") },
			checkMeasurements: true,
			handler: func(t *testing.T, r *http.Request) (*http.Response, error) {
				switch r.URL.Path {
				case "/v5/pins":
					return jsonResponse(r, `{"items":[{"id":"993607355001234567","title":"Idea","description":"Pin body","created_at":"2026-10-03T12:00:00","is_owner":true}]}`), nil
				case "/v5/pins/993607355001234567/analytics":
					return jsonResponse(r, `{"all":{"summary_metrics":{"IMPRESSION":200,"ENGAGEMENT":20,"SAVE":10,"PIN_CLICK":6,"OUTBOUND_CLICK":4}}}`), nil
				default:
					t.Fatalf("unexpected pinterest request %s", r.URL)
					return nil, nil
				}
			},
			wantID:      "993607355001234567",
			wantMetrics: AnalyticsValues{MetricImpressions: 200, MetricEngagements: 20, MetricSaves: 10, MetricPinClicks: 6, MetricOutboundClicks: 4, MetricClickRate: 300},
		},
		{
			name:              "googlebusiness local post has no per-post insights",
			provider:          "googlebusiness",
			accountID:         "accounts/1/locations/42",
			grantedScopes:     []string{"https://www.googleapis.com/auth/business.manage"},
			pastedURL:         "https://local.google.com/place?lpsid=987654&id=123456&use=posts&utm_source=gmb&hl=en",
			lookalikeURL:      "https://local.google.com/place?id=123456&use=posts&lpsid=000000",
			newAdapter:        func() Adapter { return NewGoogleBusinessAdapter("cid", "sec", "") },
			wantID:            "accounts/1/locations/42/localPosts/post42",
			wantAnalyticsCode: "no_local_post_insights",
			handler: func(t *testing.T, r *http.Request) (*http.Response, error) {
				require.True(t, strings.HasSuffix(r.URL.Path, "/v4/accounts/1/locations/42/localPosts"))
				return jsonResponse(r, `{"localPosts":[{"name":"accounts/1/locations/42/localPosts/post42","summary":"Open today","state":"LIVE","createTime":"2026-10-03T12:00:00Z","searchUrl":"https://local.google.com/place?id=123456&use=posts&lpsid=987654"}]}`), nil
			},
		},
	}

	originalClient := httpClient
	t.Cleanup(func() { httpClient = originalClient })

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
				return tc.handler(t, r)
			})}

			adapter := tc.newAdapter()
			reader, ok := adapter.(NativePostReader)
			require.True(t, ok, "%s must implement NativePostReader", tc.provider)
			analytics, ok := adapter.(AnalyticsAdapter)
			require.True(t, ok, "%s must implement AnalyticsAdapter", tc.provider)

			page, err := reader.ListNativePosts(context.Background(), "token", NativePostRequest{
				AccountID:      tc.accountID,
				InstanceURL:    tc.instanceURL,
				PublishedAfter: after,
				PageSize:       10,
			})
			require.NoError(t, err)
			require.Len(t, page.Items, 1)

			item := page.Items[0]
			require.Equal(t, tc.wantID, item.ProviderPostID)
			require.Equal(t, ImportedPostOriginExternal, item.Origin)

			// Safe URL matching on the exact item returned by the native reader,
			// both as pasted and after production tracking-query stripping.
			require.True(t, ExternalPostURLMatches(tc.provider, tc.pastedURL, item), "expected pasted URL %q to match", tc.pastedURL)
			if tc.provider != "googlebusiness" {
				stripped := stripTrackingParams(t, tc.pastedURL)
				require.True(t, ExternalPostURLMatches(tc.provider, stripped, item), "expected stripped URL %q to match", stripped)
			}
			require.False(t, ExternalPostURLMatches(tc.provider, tc.lookalikeURL, item), "expected lookalike/wrong URL %q to be rejected", tc.lookalikeURL)

			req := ContentAnalyticsRequest{
				AccountID:            tc.accountID,
				ExternalIDs:          []string{item.ProviderPostID},
				PublishedAt:          item.PublishedAt,
				ReportingPeriodStart: item.PublishedAt,
				ReportingPeriodEnd:   now,
				GrantedScopes:        tc.grantedScopes,
			}
			got, err := analytics.FetchContentAnalytics(context.Background(), "token", req)
			if tc.wantAnalyticsCode != "" {
				var analyticsErr *AnalyticsError
				require.ErrorAs(t, err, &analyticsErr)
				require.Equal(t, AnalyticsStatusUnsupported, analyticsErr.Status)
				require.Equal(t, tc.wantAnalyticsCode, analyticsErr.Code)
				require.False(t, analytics.AnalyticsSupport().Content)
				return
			}
			require.NoError(t, err)
			require.Equal(t, tc.wantMetrics, got)

			if tc.checkMeasurements {
				semantic, ok := adapter.(SemanticAnalyticsAdapter)
				require.True(t, ok)
				measurements, err := semantic.FetchContentAnalyticsMeasurements(context.Background(), "token", req)
				require.NoError(t, err)
				require.NotEmpty(t, measurements)
			}
		})
	}
}

func TestNativePostReaderGuardsAndUnsupportedNetworks(t *testing.T) {
	t.Parallel()

	// X has no native reader under any circumstance.
	reader, ok := NewNativePostReader("x", "")
	require.False(t, ok)
	require.Nil(t, reader)
	support := NativePostSupportFor("x")
	require.False(t, support.Supported)
	require.Contains(t, support.UnavailableReason, "read-cost")

	for _, unsupported := range []string{"telegram", "discord", "slack", "snapchat", "devnull"} {
		r, exists := NewNativePostReader(unsupported, "")
		require.False(t, exists, "%s should not expose a native reader", unsupported)
		require.Nil(t, r)
		require.False(t, NativePostSupportFor(unsupported).Supported)
	}

	// LinkedIn member reads return member_reads_disabled when disabled,
	// while organization reads return organization_reads_disabled.
	liNoOrg := NewLinkedInAdapter("cid", "sec", "", false, false)
	_, err := liNoOrg.ListNativePosts(context.Background(), "token", NativePostRequest{AccountID: "urn:li:organization:42"})
	var nativeErr *NativePostError
	require.ErrorAs(t, err, &nativeErr)
	require.Equal(t, NativePostUnsupported, nativeErr.Status)
	require.Equal(t, "organization_reads_disabled", nativeErr.Code)

	_, err = liNoOrg.ListNativePosts(context.Background(), "token", NativePostRequest{AccountID: "urn:li:person:42"})
	require.ErrorAs(t, err, &nativeErr)
	require.Equal(t, NativePostUnsupported, nativeErr.Status)
	require.Equal(t, "member_reads_disabled", nativeErr.Code)

	// TikTok without Display API refuses native reads.
	ttNoDisplay := NewTikTokAdapterWithCapabilities("cid", "sec", "", TikTokDefaultScopeCapabilities().WithoutDisplayAPI())
	require.False(t, ttNoDisplay.NativePostSupport().Supported)
	_, err = ttNoDisplay.ListNativePosts(context.Background(), "token", NativePostRequest{AccountID: "open_id"})
	require.ErrorAs(t, err, &nativeErr)
	require.Equal(t, NativePostUnsupported, nativeErr.Status)
	require.Equal(t, "display_api_disabled", nativeErr.Code)
}

func TestPeerTubeAndCommunityReadersFallbackExternalURLAndRejectMismatchedCreator(t *testing.T) {
	originalClient := httpClient
	t.Cleanup(func() { httpClient = originalClient })

	t.Run("peertube builds ExternalURL fallback from shortUUID when url is omitted", func(t *testing.T) {
		httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			return &http.Response{
				StatusCode: http.StatusOK,
				Header:     make(http.Header),
				Body:       io.NopCloser(strings.NewReader(`{"total":1,"data":[{"id":1,"uuid":"9c9de5e8-0a1e-484a-b099-e80766180a6d","shortUUID":"abc123Short","name":"Clip","publishedAt":"2026-10-03T12:00:00Z","channel":{"id":42},"privacy":{"id":1}}]}`)),
				Request:    r,
			}, nil
		})}
		page, err := NewPeerTubeAdapter("https://video.example").ListNativePosts(context.Background(), "token", NativePostRequest{AccountID: "42"})
		require.NoError(t, err)
		require.Len(t, page.Items, 1)
		require.EqualValues(t, "https://video.example/w/abc123Short", page.Items[0].ExternalURL)
		require.Equal(t, []string{"abc123Short"}, page.Items[0].IdentityAliases)
		require.True(t, ExternalPostURLMatches("peertube", "https://video.example/videos/watch/9c9de5e8-0a1e-484a-b099-e80766180a6d", page.Items[0]))
		require.True(t, ExternalPostURLMatches("peertube", "https://video.example/w/abc123Short", page.Items[0]))
	})

	t.Run("lemmy rejects mismatched post.creator_id and falls back ExternalURL when ap_id is empty", func(t *testing.T) {
		httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			return jsonResponse(r, `{"posts":[
				{"post":{"id":10,"creator_id":99,"name":"Spoofed","published":"2026-10-03T12:00:00"},"creator":{"id":42}},
				{"post":{"id":11,"creator_id":42,"name":"Mine","published":"2026-10-03T12:00:00"},"creator":{"id":42}}
			]}`), nil
		})}
		page, err := NewLemmyAdapter("https://lemmy.example").ListNativePosts(context.Background(), "token", NativePostRequest{AccountID: "42"})
		require.NoError(t, err)
		require.Len(t, page.Items, 1)
		require.Equal(t, "11", page.Items[0].ProviderPostID)
		require.EqualValues(t, "https://lemmy.example/post/11", page.Items[0].ExternalURL)
		require.True(t, ExternalPostURLMatches("lemmy", "https://lemmy.example/post/11", page.Items[0]))
	})
}

func TestNativeDiscoveryClosesOwnershipScopeHostAndMalformedResults(t *testing.T) {
	originalClient := httpClient
	t.Cleanup(func() { httpClient = originalClient })

	t.Run("ownership and bad link hosts closed across direct readers", func(t *testing.T) {
		cases := []struct {
			name        string
			provider    string
			accountID   string
			instanceURL string
			newAdapter  func() Adapter
			handler     func(r *http.Request) (*http.Response, error)
			wantIDs     []string
			checkItem   func(t *testing.T, item NativePostItem)
		}{
			{
				name:       "youtube rejects foreign channel private and unprocessed videos",
				provider:   "youtube",
				accountID:  "UCowner",
				newAdapter: func() Adapter { return NewYouTubeAdapter("cid", "sec", "") },
				handler: func(r *http.Request) (*http.Response, error) {
					switch {
					case strings.HasSuffix(r.URL.Path, "/channels"):
						return jsonResponse(r, `{"items":[{"id":"UCother","contentDetails":{"relatedPlaylists":{"uploads":"UUother"}}},{"id":"UCowner","contentDetails":{"relatedPlaylists":{"uploads":"UUowner"}}}]}`), nil
					case strings.HasSuffix(r.URL.Path, "/playlistItems"):
						return jsonResponse(r, `{"items":[{"contentDetails":{"videoId":"vidForeign"}},{"contentDetails":{"videoId":"vidPrivate"}},{"contentDetails":{"videoId":"vidPending"}},{"contentDetails":{"videoId":"vidGood"}}]}`), nil
					default:
						return jsonResponse(r, `{"items":[
							{"id":"vidForeign","snippet":{"channelId":"UCother","publishedAt":"2026-10-03T12:00:00Z"},"status":{"privacyStatus":"public","uploadStatus":"processed"}},
							{"id":"vidPrivate","snippet":{"channelId":"UCowner","publishedAt":"2026-10-03T12:00:00Z"},"status":{"privacyStatus":"private","uploadStatus":"processed"}},
							{"id":"vidPending","snippet":{"channelId":"UCowner","publishedAt":"2026-10-03T12:00:00Z"},"status":{"privacyStatus":"public","uploadStatus":"uploaded"}},
							{"id":"vidGood","snippet":{"channelId":"UCowner","title":"Good","publishedAt":"2026-10-03T12:00:00Z"},"status":{"privacyStatus":"public","uploadStatus":"processed"}}
						]}`), nil
					}
				},
				wantIDs: []string{"vidGood"},
			},
			{
				name:       "facebook rejects missing from foreign from compound page mismatch and strips bad host permalink",
				provider:   "facebook",
				accountID:  "42001",
				newAdapter: func() Adapter { return NewFacebookAdapter("cid", "sec", "") },
				handler: func(r *http.Request) (*http.Response, error) {
					return jsonResponse(r, `{"data":[
						{"id":"42001_no_from","message":"no from","created_time":"2026-10-03T12:00:00+0000"},
						{"id":"42001_wrong_from","message":"wrong from","created_time":"2026-10-03T12:00:00+0000","from":{"id":"99999"}},
						{"id":"99999_spoofed_prefix","message":"wrong prefix","created_time":"2026-10-03T12:00:00+0000","from":{"id":"42001"}},
						{"id":"42001_bad_url","message":"good post bad link","created_time":"2026-10-03T12:00:00+0000","from":{"id":"42001"},"permalink_url":"https://evil.test/42001/posts/bad_url"}
					]}`), nil
				},
				wantIDs: []string{"42001_bad_url"},
				checkItem: func(t *testing.T, item NativePostItem) {
					require.Empty(t, item.ExternalURL)
					require.False(t, ExternalPostURLMatches("facebook", "https://evil.test/42001/posts/bad_url", item))
					require.True(t, ExternalPostURLMatches("facebook", "https://www.facebook.com/42001/posts/bad_url", item))
				},
			},
			{
				name:       "threads rejects foreign owner replies reposts and strips bad host permalink",
				provider:   "threads",
				accountID:  "9001",
				newAdapter: func() Adapter { return NewThreadsAdapter("cid", "sec", "") },
				handler: func(r *http.Request) (*http.Response, error) {
					return jsonResponse(r, `{"data":[
						{"id":"t_foreign","owner":{"id":"9999"},"text":"foreign","timestamp":"2026-10-03T12:00:00+0000","permalink":"https://www.threads.net/@other/post/foreign"},
						{"id":"t_reply","owner":{"id":"9001"},"is_reply":true,"text":"reply","timestamp":"2026-10-03T12:00:00+0000"},
						{"id":"t_repost","owner":{"id":"9001"},"reposted_post":{"id":"orig"},"text":"repost","timestamp":"2026-10-03T12:00:00+0000"},
						{"id":"t_bad_host","owner":{"id":"9001"},"text":"bad host","timestamp":"2026-10-03T12:00:00+0000","permalink":"https://threads.net.evil.test/@founder/post/abc"}
					]}`), nil
				},
				wantIDs: []string{"t_bad_host"},
				checkItem: func(t *testing.T, item NativePostItem) {
					require.Empty(t, item.ExternalURL)
					require.False(t, ExternalPostURLMatches("threads", "https://threads.net.evil.test/@founder/post/abc", item))
				},
			},
			{
				name:       "tiktok strips bad host share_url without poisoning aliases",
				provider:   "tiktok",
				accountID:  "open_1",
				newAdapter: func() Adapter { return NewTikTokAdapter("cid", "sec", "") },
				handler: func(r *http.Request) (*http.Response, error) {
					return jsonResponse(r, `{"data":{"videos":[{"id":"7412345678901234567","title":"Ship","create_time":1791028800,"share_url":"https://tiktok.com.evil.test/@founder/video/7412345678901234567"}],"cursor":0,"has_more":false},"error":{"code":"ok"}}`), nil
				},
				wantIDs: []string{"7412345678901234567"},
				checkItem: func(t *testing.T, item NativePostItem) {
					require.Empty(t, item.ExternalURL)
					require.Empty(t, item.IdentityAliases)
					require.False(t, ExternalPostURLMatches("tiktok", "https://tiktok.com.evil.test/@founder/video/7412345678901234567", item))
					require.True(t, ExternalPostURLMatches("tiktok", "https://www.tiktok.com/@founder/video/7412345678901234567", item))
				},
			},
			{
				name:       "pinterest rejects non-owner repin and malformed pin id",
				provider:   "pinterest",
				accountID:  "pin-user",
				newAdapter: func() Adapter { return NewPinterestAdapter("cid", "sec", "") },
				handler: func(r *http.Request) (*http.Response, error) {
					return jsonResponse(r, `{"items":[
						{"id":"111","is_owner":false,"created_at":"2026-10-03T12:00:00"},
						{"id":"222","is_owner":true,"parent_pin_id":"orig","created_at":"2026-10-03T12:00:00"},
						{"id":"../evil","is_owner":true,"created_at":"2026-10-03T12:00:00"},
						{"id":"993607355001234567","is_owner":true,"description":"ok","created_at":"2026-10-03T12:00:00"}
					]}`), nil
				},
				wantIDs: []string{"993607355001234567"},
			},
			{
				name:       "linkedin rejects wrong author reshare draft non-public and invalid URN",
				provider:   "linkedin",
				accountID:  "urn:li:organization:42",
				newAdapter: func() Adapter { return NewLinkedInAdapter("cid", "sec", "", false, true) },
				handler: func(r *http.Request) (*http.Response, error) {
					return jsonResponse(r, `{"elements":[
						{"id":"not-a-urn","author":"urn:li:organization:42","publishedAt":1791028800000,"lifecycleState":"PUBLISHED","visibility":"PUBLIC"},
						{"id":"urn:li:share:1","author":"urn:li:organization:99","publishedAt":1791028800000,"lifecycleState":"PUBLISHED","visibility":"PUBLIC"},
						{"id":"urn:li:share:2","author":"urn:li:organization:42","publishedAt":1791028800000,"lifecycleState":"PUBLISHED","visibility":"PUBLIC","reshareContext":{"parent":"urn:li:share:0"}},
						{"id":"urn:li:share:3","author":"urn:li:organization:42","publishedAt":1791028800000,"lifecycleState":"DRAFT","visibility":"PUBLIC"},
						{"id":"urn:li:share:4","author":"urn:li:organization:42","publishedAt":1791028800000,"lifecycleState":"PUBLISHED","visibility":"CONNECTIONS"},
						{"id":"urn:li:share:5","author":"urn:li:organization:42","commentary":"valid","publishedAt":1791028800000,"lifecycleState":"PUBLISHED","visibility":"PUBLIC","distribution":{"feedDistribution":"MAIN_FEED"}}
					]}`), nil
				},
				wantIDs: []string{"urn:li:share:5"},
			},
			{
				name:       "bluesky rejects mismatched URI DID foreign author reposts replies and accepts explicit null reason/reply",
				provider:   "bluesky",
				accountID:  "did:plc:owner1",
				newAdapter: func() Adapter { return NewBlueskyAdapter("https://bsky.social") },
				handler: func(r *http.Request) (*http.Response, error) {
					return jsonResponse(r, `{"feed":[
						{"post":{"uri":"at://did:plc:other/app.bsky.feed.post/bad1","author":{"did":"did:plc:owner1","handle":"owner.bsky.social"},"record":{"text":"spoof uri","createdAt":"2026-10-03T12:00:00Z"}}},
						{"post":{"uri":"at://did:plc:owner1/app.bsky.feed.repost/bad2","author":{"did":"did:plc:owner1","handle":"owner.bsky.social"},"record":{"text":"not post","createdAt":"2026-10-03T12:00:00Z"}}},
						{"post":{"uri":"at://did:plc:owner1/app.bsky.feed.post/bad3","author":{"did":"did:plc:other","handle":"other.bsky.social"},"record":{"text":"foreign","createdAt":"2026-10-03T12:00:00Z"}}},
						{"post":{"uri":"at://did:plc:owner1/app.bsky.feed.post/bad4","author":{"did":"did:plc:owner1","handle":"owner.bsky.social"},"record":{"text":"repost","createdAt":"2026-10-03T12:00:00Z"}},"reason":{"$type":"app.bsky.feed.defs#reasonRepost"}},
						{"post":{"uri":"at://did:plc:owner1/app.bsky.feed.post/good1","author":{"did":"did:plc:owner1","handle":"owner.bsky.social"},"record":{"text":"ok","createdAt":"2026-10-03T12:00:00Z"}},"reason":null,"reply":null}
					]}`), nil
				},
				wantIDs: []string{"at://did:plc:owner1/app.bsky.feed.post/good1"},
			},
			{
				name:        "mastodon rejects foreign account reblog reply foreign URL host and builds safe fallback when URL omitted",
				provider:    "mastodon",
				accountID:   "42",
				instanceURL: "https://mastodon.example",
				newAdapter:  func() Adapter { return NewMastodonAdapter("cid", "sec", "", "https://mastodon.example") },
				handler: func(r *http.Request) (*http.Response, error) {
					return jsonResponse(r, `[
						{"id":"1","visibility":"public","created_at":"2026-10-03T12:00:00Z","content":"<p>foreign</p>","url":"https://mastodon.example/@other/1","account":{"id":"99","username":"other"}},
						{"id":"2","visibility":"public","created_at":"2026-10-03T12:00:00Z","content":"<p>boost</p>","url":"https://mastodon.example/@founder/2","reblog":{"id":"1"},"account":{"id":"42","username":"founder"}},
						{"id":"3","visibility":"public","created_at":"2026-10-03T12:00:00Z","content":"<p>reply</p>","url":"https://mastodon.example/@founder/3","in_reply_to_id":"1","account":{"id":"42","username":"founder"}},
						{"id":"4","visibility":"public","created_at":"2026-10-03T12:00:00Z","content":"<p>evil host</p>","url":"https://evil.test/@founder/4","account":{"id":"42","username":"founder"}},
						{"id":"6","created_at":"2026-10-03T12:00:00Z","visibility":"private","content":"hidden","account":{"id":"42","username":"founder"}},
						{"id":"7","created_at":"2026-10-03T12:00:00Z","visibility":"direct","content":"hidden","account":{"id":"42","username":"founder"}},
						{"id":"8","created_at":"2026-10-03T12:00:00Z","visibility":"unlisted","content":"hidden","account":{"id":"42","username":"founder"}},
						{"id":"9","created_at":"2026-10-03T12:00:00Z","content":"hidden","account":{"id":"42","username":"founder"}},
						{"id":"5","visibility":"public","created_at":"2026-10-03T12:00:00Z","content":"<p>fallback</p>","account":{"id":"42","username":"founder"}}
					]`), nil
				},
				wantIDs: []string{"5"},
				checkItem: func(t *testing.T, item NativePostItem) {
					require.EqualValues(t, "https://mastodon.example/@founder/5", item.ExternalURL)
					require.True(t, ExternalPostURLMatches("mastodon", "https://mastodon.example/users/founder/statuses/5", item))
				},
			},
			{
				name:        "pixelfed rejects foreign URL host and builds pixelfed fallback URL when omitted",
				provider:    "pixelfed",
				accountID:   "42",
				instanceURL: "https://pixelfed.example",
				newAdapter:  func() Adapter { return NewPixelfedAdapter("cid", "sec", "", "https://pixelfed.example") },
				handler: func(r *http.Request) (*http.Response, error) {
					return jsonResponse(r, `[
						{"id":"10","visibility":"public","created_at":"2026-10-03T12:00:00Z","content":"<p>bad</p>","url":"https://evil.test/p/founder/10","account":{"id":"42","username":"founder"}},
						{"id":"11","visibility":"public","created_at":"2026-10-03T12:00:00Z","content":"<p>good</p>","account":{"id":"42","username":"founder"}}
					]`), nil
				},
				wantIDs: []string{"11"},
				checkItem: func(t *testing.T, item NativePostItem) {
					require.EqualValues(t, "https://pixelfed.example/p/founder/11", item.ExternalURL)
					require.True(t, ExternalPostURLMatches("pixelfed", "https://pixelfed.example/@founder/11", item))
					require.True(t, ExternalPostURLMatches("pixelfed", "https://pixelfed.example/i/web/post/11", item))
				},
			},
			{
				name:        "peertube rejects remote same-name channel non-public video foreign URL host and bad UUID",
				provider:    "peertube",
				accountID:   "founder_channel",
				instanceURL: "https://video.example",
				newAdapter:  func() Adapter { return NewPeerTubeAdapter("https://video.example") },
				handler: func(r *http.Request) (*http.Response, error) {
					return jsonResponse(r, `{"total":4,"data":[
						{"id":1,"uuid":"uuid-remote","name":"Remote","publishedAt":"2026-10-03T12:00:00Z","url":"https://video.example/w/rem","channel":{"id":99,"name":"founder_channel","host":"remote.example"},"privacy":{"id":1}},
						{"id":2,"uuid":"uuid-private","name":"Private","publishedAt":"2026-10-03T12:00:00Z","url":"https://video.example/w/priv","channel":{"id":42,"name":"founder_channel","host":"video.example"},"privacy":{"id":3}},
						{"id":3,"uuid":"uuid-bad-host","name":"BadHost","publishedAt":"2026-10-03T12:00:00Z","url":"https://evil.test/w/bad","channel":{"id":42,"name":"founder_channel","host":"video.example"},"privacy":{"id":1}},
						{"id":4,"uuid":"9c9de5e8-0a1e-484a-b099-e80766180a6d","shortUUID":"goodShort","name":"Good","publishedAt":"2026-10-03T12:00:00Z","url":"https://video.example/videos/watch/9c9de5e8-0a1e-484a-b099-e80766180a6d","channel":{"id":42,"name":"founder_channel","host":"video.example"},"privacy":{"id":1}}
					]}`), nil
				},
				wantIDs: []string{"9c9de5e8-0a1e-484a-b099-e80766180a6d"},
			},
			{
				name:        "lemmy and piefed reject zero IDs deleted posts and replace hostile ap_id host with local instance URL",
				provider:    "piefed",
				accountID:   "42",
				instanceURL: "https://piefed.example",
				newAdapter:  func() Adapter { return NewPieFedAdapter("https://piefed.example") },
				handler: func(r *http.Request) (*http.Response, error) {
					return jsonResponse(r, `{"posts":[
						{"post":{"id":0,"user_id":42,"title":"Zero","published":"2026-10-03T12:00:00Z"},"creator":{"id":42}},
						{"post":{"id":1,"user_id":99,"title":"WrongUser","published":"2026-10-03T12:00:00Z"},"creator":{"id":42}},
						{"post":{"id":2,"user_id":42,"title":"Deleted","deleted":true,"published":"2026-10-03T12:00:00Z"},"creator":{"id":42}},
						{"post":{"id":88,"user_id":42,"title":"Good","published":"2026-10-03T12:00:00Z","ap_id":"https://evil.test/post/88"},"creator":{"id":42}}
					]}`), nil
				},
				wantIDs: []string{"88"},
				checkItem: func(t *testing.T, item NativePostItem) {
					require.EqualValues(t, "https://piefed.example/post/88", item.ExternalURL)
					require.False(t, ExternalPostURLMatches("piefed", "https://evil.test/post/88", item))
					require.True(t, ExternalPostURLMatches("piefed", "https://piefed.example/post/88", item))
				},
			},
		}

		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				httpClient = &http.Client{Transport: roundTripFunc(tc.handler)}
				reader := tc.newAdapter().(NativePostReader)
				page, err := reader.ListNativePosts(context.Background(), "token", NativePostRequest{
					AccountID:      tc.accountID,
					InstanceURL:    tc.instanceURL,
					PublishedAfter: time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC),
					PageSize:       10,
				})
				require.NoError(t, err)
				gotIDs := make([]string, 0, len(page.Items))
				for _, item := range page.Items {
					gotIDs = append(gotIDs, item.ProviderPostID)
				}
				require.Equal(t, tc.wantIDs, gotIDs)
				if tc.checkItem != nil && len(page.Items) == 1 {
					tc.checkItem(t, page.Items[0])
				}
			})
		}
	})

	t.Run("missing scopes and unauthorized responses map to permission_required", func(t *testing.T) {
		// Scope declarations for every OAuth direct provider.
		require.Equal(t, []string{"https://www.googleapis.com/auth/youtube.readonly"}, NewYouTubeAdapter("", "", "").NativePostSupport().RequiredScopes)
		require.Empty(t, NewYouTubeAdapter("", "", "").ResolveAccountNativePostSupport(NativePostAccountContext{GrantedScopes: "https://www.googleapis.com/auth/youtube.force-ssl"}).RequiredScopes)
		require.Equal(t, []string{"video.list"}, NewTikTokAdapter("", "", "").NativePostSupport().RequiredScopes)
		require.Equal(t, []string{"threads_basic"}, NewThreadsAdapter("", "", "").NativePostSupport().RequiredScopes)
		require.Equal(t, []string{"instagram_basic"}, NewInstagramAdapter("", "", "").NativePostSupport().RequiredScopes)
		require.Equal(t, []string{"instagram_business_basic"}, NewInstagramLoginAdapter("", "", "").NativePostSupport().RequiredScopes)
		require.Equal(t, []string{"pages_read_engagement"}, NewFacebookAdapter("", "", "").NativePostSupport().RequiredScopes)
		require.Equal(t, []string{"pins:read", "boards:read"}, NewPinterestAdapter("", "", "").NativePostSupport().RequiredScopes)
		require.Equal(t, []string{"r_organization_social"}, NewLinkedInAdapter("", "", "", false, true).ResolveAccountNativePostSupport(NativePostAccountContext{AccountID: "urn:li:organization:42"}).RequiredScopes)
		liWithMember := NewLinkedInAdapter("", "", "", false, false)
		liWithMember.enableMemberReads = true
		require.Equal(t, []string{"r_member_social"}, liWithMember.ResolveAccountNativePostSupport(NativePostAccountContext{AccountID: "urn:li:person:42"}).RequiredScopes)

		// TikTok scope_not_authorized in 200 payload maps to permission_required.
		httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			return jsonResponse(r, `{"data":{},"error":{"code":"scope_not_authorized"}}`), nil
		})}
		_, err := NewTikTokAdapter("cid", "sec", "").ListNativePosts(context.Background(), "token", NativePostRequest{AccountID: "open_1"})
		var nativeErr *NativePostError
		require.ErrorAs(t, err, &nativeErr)
		require.Equal(t, NativePostPermissionRequired, nativeErr.Status)
		require.Equal(t, "scope_not_authorized", nativeErr.Code)

		// YouTube missing/foreign channel maps to permission_required.
		httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			return jsonResponse(r, `{"items":[{"id":"UCother","contentDetails":{"relatedPlaylists":{"uploads":"UUother"}}}]}`), nil
		})}
		_, err = NewYouTubeAdapter("cid", "sec", "").ListNativePosts(context.Background(), "token", NativePostRequest{AccountID: "UCowner"})
		require.ErrorAs(t, err, &nativeErr)
		require.Equal(t, NativePostPermissionRequired, nativeErr.Status)
		require.Equal(t, "channel_unavailable", nativeErr.Code)

		// HTTP 403 maps to permission_required across direct readers.
		httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			resp := jsonResponse(r, `{"error":"forbidden"}`)
			resp.StatusCode = http.StatusForbidden
			return resp, nil
		})}
		for _, tc := range []struct {
			name   string
			reader NativePostReader
			req    NativePostRequest
		}{
			{"pinterest", NewPinterestAdapter("", "", ""), NativePostRequest{AccountID: "pin-user"}},
			{"instagram", NewInstagramAdapter("", "", ""), NativePostRequest{AccountID: "17841400001"}},
			{"linkedin", NewLinkedInAdapter("", "", "", false, true), NativePostRequest{AccountID: "urn:li:organization:42"}},
			{"mastodon", NewMastodonAdapter("", "", "", "https://mastodon.example"), NativePostRequest{AccountID: "42"}},
			{"peertube", NewPeerTubeAdapter("https://video.example"), NativePostRequest{AccountID: "42"}},
			{"lemmy", NewLemmyAdapter("https://lemmy.example"), NativePostRequest{AccountID: "42"}},
		} {
			t.Run("403_"+tc.name, func(t *testing.T) {
				_, callErr := tc.reader.ListNativePosts(context.Background(), "token", tc.req)
				require.ErrorAs(t, callErr, &nativeErr)
				require.Equal(t, NativePostPermissionRequired, nativeErr.Status)
			})
		}
	})

	t.Run("malformed API responses and bad cursors fail closed", func(t *testing.T) {
		badCursorCases := []struct {
			name     string
			reader   NativePostReader
			req      NativePostRequest
			body     string
			wantCode string
		}{
			{
				name:     "meta malformed JSON",
				reader:   NewInstagramAdapter("", "", ""),
				req:      NativePostRequest{AccountID: "42"},
				body:     `{not-json`,
				wantCode: "",
			},
			{
				name:     "meta null data",
				reader:   NewThreadsAdapter("", "", ""),
				req:      NativePostRequest{AccountID: "42"},
				body:     `{"data":null}`,
				wantCode: "empty_provider_response",
			},
			{
				name:     "meta paging next without after cursor",
				reader:   NewFacebookAdapter("", "", ""),
				req:      NativePostRequest{AccountID: "42"},
				body:     `{"data":[],"paging":{"next":"https://graph.facebook.com/next"}}`,
				wantCode: "missing_provider_cursor",
			},
			{
				name:     "meta looping cursor",
				reader:   NewInstagramAdapter("", "", ""),
				req:      NativePostRequest{AccountID: "42", Cursor: "same"},
				body:     `{"data":[],"paging":{"cursors":{"after":"same"},"next":"https://graph.facebook.com/next"}}`,
				wantCode: "invalid_provider_cursor",
			},
			{
				name:     "tiktok has_more with zero cursor",
				reader:   NewTikTokAdapter("", "", ""),
				req:      NativePostRequest{AccountID: "open_1"},
				body:     `{"data":{"videos":[],"cursor":0,"has_more":true},"error":{"code":"ok"}}`,
				wantCode: "invalid_provider_cursor",
			},
			{
				name:     "tiktok negative input cursor",
				reader:   NewTikTokAdapter("", "", ""),
				req:      NativePostRequest{AccountID: "open_1", Cursor: "-5"},
				body:     `{}`,
				wantCode: "invalid_cursor",
			},
			{
				name: "linkedin missing elements", reader: NewLinkedInAdapter("", "", "", false, true), req: NativePostRequest{AccountID: "urn:li:organization:42"}, body: `{}`, wantCode: "empty_provider_response"},
			{name: "peertube missing page total", reader: NewPeerTubeAdapter("https://video.example"), req: NativePostRequest{AccountID: "42"}, body: `{"data":[]}`, wantCode: "empty_provider_response"},
			{name: "peertube missing items", reader: NewPeerTubeAdapter("https://video.example"), req: NativePostRequest{AccountID: "42"}, body: `{"total":15}`, wantCode: "empty_provider_response"},
			{name: "mastodon null body", reader: NewMastodonAdapter("", "", "", "https://mastodon.example"), req: NativePostRequest{AccountID: "42"}, body: `null`, wantCode: "empty_provider_response"},
			{name: "bluesky missing feed", reader: NewBlueskyAdapter("https://bsky.social"), req: NativePostRequest{AccountID: "did:plc:owner1"}, body: `{}`, wantCode: "empty_provider_response"},
			{name: "bluesky empty feed with stuck cursor", reader: NewBlueskyAdapter("https://bsky.social"), req: NativePostRequest{AccountID: "did:plc:owner1", Cursor: "cur"}, body: `{"feed":[],"cursor":"cur"}`, wantCode: "invalid_provider_cursor"},
			{name: "linkedin hostile next link host",
				reader:   NewLinkedInAdapter("", "", "", false, true),
				req:      NativePostRequest{AccountID: "urn:li:organization:42"},
				body:     `{"elements":[],"paging":{"links":[{"rel":"next","href":"https://evil.test/rest/posts?start=50"}]}}`,
				wantCode: "invalid_provider_cursor",
			},
			{
				name:     "linkedin non-advancing start cursor",
				reader:   NewLinkedInAdapter("", "", "", false, true),
				req:      NativePostRequest{AccountID: "urn:li:organization:42", Cursor: "50"},
				body:     `{"elements":[],"paging":{"links":[{"rel":"next","href":"https://api.linkedin.com/rest/posts?start=50"}]}}`,
				wantCode: "invalid_provider_cursor",
			},
			{
				name:     "linkedin malformed JSON",
				reader:   NewLinkedInAdapter("", "", "", false, true),
				req:      NativePostRequest{AccountID: "urn:li:organization:42"},
				body:     `not-json`,
				wantCode: "invalid_provider_response",
			},
			{
				name:     "youtube malformed input cursor",
				reader:   NewYouTubeAdapter("", "", ""),
				req:      NativePostRequest{AccountID: "UCowner", Cursor: "not-valid-base64!!!"},
				body:     `{}`,
				wantCode: "invalid_cursor",
			},
			{
				name:     "pinterest looping bookmark",
				reader:   NewPinterestAdapter("", "", ""),
				req:      NativePostRequest{AccountID: "pin-user", Cursor: "bm-1"},
				body:     `{"items":[],"bookmark":"bm-1"}`,
				wantCode: "invalid_provider_cursor",
			},
			{
				name:     "bluesky looping cursor on non-empty feed",
				reader:   NewBlueskyAdapter("https://bsky.social"),
				req:      NativePostRequest{AccountID: "did:plc:owner1", Cursor: "cur-1"},
				body:     `{"cursor":"cur-1","feed":[{"post":{"uri":"at://did:plc:owner1/app.bsky.feed.post/1","author":{"did":"did:plc:owner1"},"record":{"text":"hi","createdAt":"2026-10-03T12:00:00Z"}}}]}`,
				wantCode: "invalid_provider_cursor",
			},
			{
				name:     "bluesky malformed JSON",
				reader:   NewBlueskyAdapter("https://bsky.social"),
				req:      NativePostRequest{AccountID: "did:plc:owner1"},
				body:     `{bad`,
				wantCode: "decode_response",
			},
			{
				name:     "mastodon looping max_id cursor on full page",
				reader:   NewMastodonAdapter("", "", "", "https://mastodon.example"),
				req:      NativePostRequest{AccountID: "42", Cursor: "100", PageSize: 1},
				body:     `[{"id":"100","visibility":"public","created_at":"2026-10-03T12:00:00Z","content":"<p>hi</p>","url":"https://mastodon.example/@founder/100","account":{"id":"42"}}]`,
				wantCode: "invalid_provider_cursor",
			},
			{
				name:     "mastodon non-https instance rejected",
				reader:   NewMastodonAdapter("", "", "", "http://mastodon.example"),
				req:      NativePostRequest{AccountID: "42"},
				body:     `[]`,
				wantCode: "invalid_instance",
			},
			{
				name:     "peertube non-https instance rejected",
				reader:   NewPeerTubeAdapter("http://video.example"),
				req:      NativePostRequest{AccountID: "42"},
				body:     `{}`,
				wantCode: "invalid_instance",
			},
			{
				name:     "peertube bad input offset",
				reader:   NewPeerTubeAdapter("https://video.example"),
				req:      NativePostRequest{AccountID: "42", Cursor: "not-a-number"},
				body:     `{}`,
				wantCode: "invalid_cursor",
			},
			{
				name:     "lemmy bad input page cursor",
				reader:   NewLemmyAdapter("https://lemmy.example"),
				req:      NativePostRequest{AccountID: "42", Cursor: "-1"},
				body:     `{}`,
				wantCode: "invalid_cursor",
			},
			{
				name:     "piefed non-https instance rejected",
				reader:   NewPieFedAdapter("http://piefed.example"),
				req:      NativePostRequest{AccountID: "42"},
				body:     `{}`,
				wantCode: "invalid_instance",
			},
		}

		for _, tc := range badCursorCases {
			t.Run(tc.name, func(t *testing.T) {
				httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
					return jsonResponse(r, tc.body), nil
				})}
				_, err := tc.reader.ListNativePosts(context.Background(), "token", tc.req)
				require.Error(t, err)
				var nativeErr *NativePostError
				require.ErrorAs(t, err, &nativeErr)
				require.Equal(t, NativePostFailed, nativeErr.Status)
				if tc.wantCode != "" {
					require.Equal(t, tc.wantCode, nativeErr.Code)
				}
			})
		}
	})
}

func TestMastodonFullFilteredPageContinuesAtProviderLimit(t *testing.T) {
	rows := make([]string, 0, 40)
	for i := range 40 {
		rows = append(rows, fmt.Sprintf(`{"id":"%d","visibility":"private","account":{"id":"42"},"created_at":"2026-10-03T12:00:00Z"}`, 100-i))
	}
	ReplaceHTTPClientForTest(t, &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		require.Equal(t, "40", r.URL.Query().Get("limit"))
		return jsonResponse(r, "["+strings.Join(rows, ",")+"]"), nil
	})})
	page, err := NewMastodonAdapter("", "", "", "https://mastodon.example").ListNativePosts(t.Context(), "token", NativePostRequest{AccountID: "42", PageSize: 50})
	require.NoError(t, err)
	require.Empty(t, page.Items)
	require.Equal(t, "61", page.NextCursor)
	require.Equal(t, NativePostPartial, page.Coverage)
}

func TestBlueskyContinuesThroughEmptyFilteredPage(t *testing.T) {
	ReplaceHTTPClientForTest(t, &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		return jsonResponse(r, `{"feed":[],"cursor":"more"}`), nil
	})})
	page, err := NewBlueskyAdapter("https://bsky.social").ListNativePosts(t.Context(), "token", NativePostRequest{AccountID: "did:plc:owner1", Cursor: "start"})
	require.NoError(t, err)
	require.Equal(t, NativePostPartial, page.Coverage)
	require.Equal(t, "more", page.NextCursor)
}
