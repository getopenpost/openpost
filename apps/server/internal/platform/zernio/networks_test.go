package zernio

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/platform"
	"github.com/stretchr/testify/require"
)

func TestDiscoverMixedNetworks(t *testing.T) {
	c := mock(t,
		exchange{request: "GET /v2/auth/verify", status: 200, body: verified},
		exchange{request: "GET /v2/accounts?limit=100", status: 200, body: `{"pagination":{"hasMore":false},"data":[
		{"id":"social","profileId":"p","platformUserId":"did:plc:abc","username":"sky","platform":"bluesky","status":"connected","isEnabled":true,"isActive":true,"platformStatus":"active"},
		{"id":"tweet","profileId":"p","platformUserId":"123","username":"birds","platform":"twitter","status":"connected","isEnabled":true,"isActive":true,"platformStatus":"active"},
		{"id":"room","profileId":"p","platformUserId":"123","username":"team","platform":"unavailable","status":"connected","isEnabled":true,"isActive":true,"platformStatus":"active"}]}`},
		exchange{request: "GET /v2/accounts/social/health", status: 200, body: `{"id":"social","profileId":"p","platform":"bluesky","status":"healthy","canPost":true,"tokenValid":true}`},
		exchange{request: "GET /v2/accounts/tweet/health", status: 200, body: `{"id":"tweet","profileId":"p","platform":"twitter","status":"healthy","canPost":true,"tokenValid":true}`},
	)
	_, accounts, err := c.Discover(t.Context(), "secret")
	require.NoError(t, err)
	require.Equal(t, []Destination{
		{ID: "social", ProfileID: "p", PlatformUserID: "did:plc:abc", Username: "sky", Platform: "bluesky", Features: FeatureAccess{Comments: write, Messages: write}},
		{ID: "tweet", ProfileID: "p", PlatformUserID: "123", Username: "birds", Platform: "x", Features: FeatureAccess{Comments: write, Messages: write}},
	}, accounts)
}

func TestTextDestinations(t *testing.T) {
	for _, tt := range []struct{ network, wire, content, postID, link string }{
		{"x", "twitter", "Hello", "123", "https://x.com/sky/status/123"},
		{"bluesky", "bluesky", "Hello", "at://did:plc:abc/app.bsky.feed.post/123", "https://bsky.app/profile/sky/post/123"},
		{"linkedin", "linkedin", "Hello", "urn:li:share:123", "https://www.linkedin.com/feed/update/urn:li:share:123/"},
		{"threads", "threads", "Hello", "123", "https://www.threads.com/@sky/post/123"},
		{"facebook", "facebook", "Hello", "123_012", "https://www.facebook.com/permalink.php?story_fbid=123"},
		{"googlebusiness", "googlebusiness", "Hello", "locations/456/localPosts/123", "https://maps.google.com/posts/123"},
		{"telegram", "telegram", "1 &lt; 2 &amp; 3", "123", "https://t.me/sky/123"},
		{"discord", "discord", "@\u200beveryone <@\u200b123>", "123", "https://discord.com/channels/1/2/123"},
	} {
		t.Run(tt.network, func(t *testing.T) {
			c := mock(t, exchange{request: "POST /v2/posts", status: 201, body: fmt.Sprintf(`{"id":"z","platforms":[{"platform":"%s","accountId":"dest","status":"published","platformPostId":"%s","platformPostUrl":"%s"}]}`, tt.wire, tt.postID, tt.link), check: func(r *http.Request) {
				var body map[string]any
				require.NoError(t, json.NewDecoder(r.Body).Decode(&body))
				require.Equal(t, map[string]any{"content": tt.content, "publishNow": true, "platforms": []any{map[string]any{"platform": tt.wire, "accountId": "dest"}}}, body)
			}})
			capability, ok := capabilities.Find(tt.network, "short_text")
			require.True(t, ok)
			req := &platform.PublishRequest{Profile: "short_text", OutputProfile: capability.OutputProfile, Content: "Hello", IdempotencyKey: "post-1"}
			switch tt.network {
			case "telegram":
				req.Content = "1 < 2 & 3"
			case "discord":
				req.Content = "@everyone <@123>"
			}
			result, err := c.Publisher("secret", tt.network, "dest", nil).Publish(t.Context(), "", "", req)
			require.NoError(t, err)
			require.Equal(t, platform.PublishSubmissionAccepted, result.SubmissionState)
			require.Equal(t, tt.postID, result.ExternalID)
			require.Equal(t, tt.link, result.ExternalURL)
		})
	}
}

func TestNetworkOptionsAndUploads(t *testing.T) {
	for _, tt := range []struct {
		network, profile, mime string
		settings, options      map[string]any
	}{
		{"youtube", "long_video", "video/mp4", map[string]any{"privacy": "unlisted", "self_declared_made_for_kids": true}, map[string]any{"title": "Test", "visibility": "unlisted", "madeForKids": true, "containsSyntheticMedia": false, "notifySubscribers": true}},
		{"snapchat", "image_post", "image/jpeg", nil, map[string]any{"contentType": "saved_story"}},
		{"snapchat", "short_video", "video/mp4", nil, map[string]any{"contentType": "spotlight"}},
		{"pinterest", "image_post", "image/jpeg", map[string]any{"board_id": "123", "pin_title": "Title"}, map[string]any{"boardId": "123", "title": "Title", "isAiGenerated": false}},
		{"tiktok", "short_video", "video/mp4", map[string]any{"privacy_level": "SELF_ONLY", "content_preview_confirmed": true, "express_consent_given": true}, map[string]any{"privacyLevel": "SELF_ONLY", "contentPreviewConfirmed": true, "expressConsentGiven": true, "allowComment": false, "allowDuet": false, "allowStitch": false, "videoMadeWithAi": false, "brandPartnerPromote": false, "isBrandOrganicPost": false}},
	} {
		t.Run(tt.network, func(t *testing.T) {
			var steps []exchange
			if tt.network == "tiktok" {
				steps = append(steps, exchange{request: "GET /v2/accounts/dest/publishing-limits?mediaType=video", status: 200, body: `{"platform":"tiktok","canPostMore":true,"privacyLevels":[{"value":"SELF_ONLY"}],"postingLimits":{"maxVideoDurationSec":60}}`})
			}
			upload := uploadSteps(t)
			upload[0].check = nil
			upload[1].check = func(r *http.Request) { require.Equal(t, tt.mime, r.Header.Get("Content-Type")) }
			steps = append(steps, upload...)
			steps = append(steps, exchange{request: "POST /v2/posts", status: 201, body: `{"id":"42","platforms":[]}`, check: func(r *http.Request) {
				var body struct {
					Platforms []struct {
						Platform, AccountID string
						PlatformOptions     map[string]any
					}
					MediaItems []struct{ Type string }
				}
				require.NoError(t, json.NewDecoder(r.Body).Decode(&body))
				require.Len(t, body.Platforms, 1)
				require.Equal(t, tt.network, body.Platforms[0].Platform)
				require.Equal(t, tt.options, body.Platforms[0].PlatformOptions)
				require.Equal(t, strings.Split(tt.mime, "/")[0], body.MediaItems[0].Type)
			}})
			c := mock(t, steps...)
			capability, ok := capabilities.Find(tt.network, tt.profile)
			require.True(t, ok)
			req := &platform.PublishRequest{Content: "A caption", Profile: tt.profile, OutputProfile: capability.OutputProfile, Settings: tt.settings, Title: "Test", IdempotencyKey: "pw_operation"}
			media := []platform.UploadMediaRequest{{Reader: strings.NewReader("data"), MimeType: tt.mime, Size: 4, Width: 1080, Height: 1920, DurationMS: 10000}}
			result, err := c.Publisher("secret", tt.network, "dest", nil).(platform.DirectMediaPublisher).PublishWithMedia(t.Context(), "", "", req, media)
			require.NoError(t, err)
			require.Equal(t, platform.PublishSubmissionPending, result.SubmissionState)
		})
	}
}

func TestYouTubeEffectiveMetadata(t *testing.T) {
	p := &publisher{network: "youtube", destination: "dest"}
	req := &platform.PublishRequest{Title: "Original", Content: "Body", Settings: map[string]any{"title": "Override", "description": "Details", "privacy": "unlisted"}}
	for _, tc := range []struct{ description, want string }{{"", "Details"}, {"Explicit", "Explicit"}} {
		req.Description = tc.description
		body, err := p.postBody(t.Context(), req, nil)
		require.NoError(t, err)
		require.Equal(t, tc.want, body["content"])
		options := body["platforms"].([]map[string]any)[0]["platformOptions"].(map[string]any)
		require.Equal(t, "Override", options["title"])
	}
}

func TestVideoDispatchBounds(t *testing.T) {
	c, ok := capabilities.Find("tiktok", "short_video")
	require.True(t, ok)
	req := &platform.PublishRequest{Profile: c.Profile, OutputProfile: c.OutputProfile, Content: "Orchard", Settings: map[string]any{"privacy_level": "SELF_ONLY", "content_preview_confirmed": true, "express_consent_given": true}, IdempotencyKey: "pw_operation"}
	files := []platform.UploadMediaRequest{{Reader: strings.NewReader("data"), MimeType: "video/mp4", Size: 100 << 20, Width: 1920, Height: 1080, DurationMS: 15000}}
	require.NoError(t, validate("tiktok", req, files), "landscape is advisory")
	files[0].Size++
	_, err := mock(t).Publisher("secret", "tiktok", "dest", nil).(platform.DirectMediaPublisher).PublishWithMedia(t.Context(), "", "", req, files)
	require.ErrorIs(t, err, errUnsupported)
}

func TestSlackConnectionEscapesChannelMentions(t *testing.T) {
	c := mock(t, exchange{request: "POST /v2/posts", status: 201, body: `{"id":"message","platforms":[{"platform":"slack","accountId":"dest","status":"published","platformPostId":"1720000000.123456","platformPostUrl":"https://demo.slack.com/archives/C0123456789/p1720000000123456"}]}`, check: func(r *http.Request) {
		var body map[string]any
		require.NoError(t, json.NewDecoder(r.Body).Decode(&body))
		require.Equal(t, "&lt;!channel&gt; Hello", body["content"])
	}})
	capability, ok := capabilities.Find("slack", "short_text")
	require.True(t, ok)
	result, err := c.Publisher("secret", "slack", "dest", nil).Publish(t.Context(), "", "", &platform.PublishRequest{Content: "<!channel> Hello", OutputProfile: capability.OutputProfile, Profile: "short_text", IdempotencyKey: "pw_operation"})
	require.NoError(t, err)
	require.Equal(t, "1720000000.123456", result.ExternalID)
	require.NotEmpty(t, result.ExternalURL)
}
