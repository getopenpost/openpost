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
	require.NoError(t, validate("tiktok", req, files, 1), "landscape is advisory")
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

func TestTikTokPhotoCarouselPublish(t *testing.T) {
	limits := exchange{
		request: "GET /v2/accounts/dest/publishing-limits?mediaType=photo",
		status:  200,
		body:    `{"platform":"tiktok","canPostMore":true,"privacyLevels":[{"value":"PUBLIC_TO_EVERYONE"}],"postingLimits":{"maxVideoDurationSec":0}}`,
	}
	steps := []exchange{
		limits,
		{request: "POST /v2/media/uploads", status: 201, body: `{"id":"u0","uploadUrl":"https://storage.example/u0","url":"https://media.example/p0"}`, check: func(r *http.Request) {
			require.Equal(t, "upload-pw_photo-0", r.Header.Get("Idempotency-Key"))
		}},
		{request: "PUT https://storage.example/u0", status: 200, check: func(r *http.Request) {
			require.Equal(t, "image/jpeg", r.Header.Get("Content-Type"))
		}},
		{request: "POST /v2/media/uploads/u0/complete", status: 200, body: `{"id":"u0","status":"completed","url":"https://media.example/confirmed-0"}`},
		{request: "POST /v2/media/uploads", status: 201, body: `{"id":"u1","uploadUrl":"https://storage.example/u1","url":"https://media.example/p1"}`, check: func(r *http.Request) {
			require.Equal(t, "upload-pw_photo-1", r.Header.Get("Idempotency-Key"))
		}},
		{request: "PUT https://storage.example/u1", status: 200, check: func(r *http.Request) {
			require.Equal(t, "image/webp", r.Header.Get("Content-Type"))
		}},
		{request: "POST /v2/media/uploads/u1/complete", status: 200, body: `{"id":"u1","status":"completed","url":"https://media.example/confirmed-1"}`},
		{request: "POST /v2/posts", status: 201, body: `{"id":"42","platforms":[]}`, check: func(r *http.Request) {
			var body map[string]any
			require.NoError(t, json.NewDecoder(r.Body).Decode(&body))
			require.Equal(t, "Orchard gallery", body["title"])
			require.Equal(t, "Fresh harvest photos", body["content"])
			require.Equal(t, []any{
				map[string]any{"type": "image", "url": "https://media.example/confirmed-0", "altText": "First"},
				map[string]any{"type": "image", "url": "https://media.example/confirmed-1"},
			}, body["mediaItems"])
			platforms := body["platforms"].([]any)
			require.Len(t, platforms, 1)
			opts := platforms[0].(map[string]any)["platformOptions"].(map[string]any)
			require.Equal(t, map[string]any{
				"privacyLevel":            "PUBLIC_TO_EVERYONE",
				"contentPreviewConfirmed": true,
				"expressConsentGiven":     true,
				"allowComment":            true,
				"brandPartnerPromote":     false,
				"isBrandOrganicPost":      false,
				"photoCoverIndex":         float64(1),
				"autoAddMusic":            true,
				"description":             "Fresh harvest photos",
			}, opts)
		}},
	}
	req := &platform.PublishRequest{
		Profile: "carousel", OutputProfile: "tiktok.photo", Content: "Fresh harvest photos",
		MediaAltTexts:  []string{"First", ""},
		IdempotencyKey: "pw_photo",
		Settings: map[string]any{
			"privacy_level": "PUBLIC_TO_EVERYONE", "comment": true,
			"photo_title": "Orchard gallery", "cover_index": 1, "auto_add_music": true,
			"content_preview_confirmed": true, "express_consent_given": true,
		},
	}
	media := []platform.UploadMediaRequest{
		{Reader: strings.NewReader("jpeg"), MimeType: "image/jpeg", Size: 4, Width: 1080, Height: 1350},
		{Reader: strings.NewReader("webp"), MimeType: "image/webp", Size: 4, Width: 1080, Height: 1350},
	}
	result, err := mock(t, steps...).Publisher("secret", "tiktok", "dest", nil).(platform.DirectMediaPublisher).PublishWithMedia(t.Context(), "", "", req, media)
	require.NoError(t, err)
	require.Equal(t, platform.PublishSubmissionPending, result.SubmissionState)
}

func TestFormatPlatformOptionsAndDocumentKinds(t *testing.T) {
	for _, tt := range []struct {
		name, network, profile, output, mime, wantKind string
		settings                                       map[string]any
		wantOptions                                    map[string]any
	}{
		{"instagram story", "instagram", "story", "instagram.story", "image/jpeg", "image", nil, map[string]any{"contentType": "story"}},
		{"instagram reel", "instagram", "short_video", "instagram.reel", "video/mp4", "video", nil, nil},
		{"facebook story", "facebook", "story", "facebook.story", "image/png", "image", nil, map[string]any{"contentType": "story"}},
		{"facebook reel", "facebook", "short_video", "facebook.reel", "video/mp4", "video", nil, map[string]any{"contentType": "reel"}},
		{"facebook video", "facebook", "long_video", "facebook.video", "video/mp4", "video", nil, nil},
		{"linkedin document", "linkedin", "carousel", "linkedin.document", "application/pdf", "document", map[string]any{"document_title": "Deck"}, map[string]any{"documentTitle": "Deck"}},
		{"x gif", "x", "image_post", "x.post", "image/gif", "gif", nil, nil},
		{"pinterest video", "pinterest", "short_video", "pinterest.video", "video/mp4", "video", map[string]any{"board_id": "123"}, map[string]any{"boardId": "123", "isAiGenerated": false}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			upload := uploadSteps(t)
			upload[0].check = nil
			upload[1].check = func(r *http.Request) { require.Equal(t, tt.mime, r.Header.Get("Content-Type")) }
			upload = append(upload, exchange{request: "POST /v2/posts", status: 201, body: `{"id":"42","platforms":[]}`, check: func(r *http.Request) {
				var body struct {
					Platforms []struct {
						PlatformOptions map[string]any
					}
					MediaItems []struct{ Type string }
				}
				require.NoError(t, json.NewDecoder(r.Body).Decode(&body))
				require.Len(t, body.MediaItems, 1)
				require.Equal(t, tt.wantKind, body.MediaItems[0].Type)
				require.Equal(t, tt.wantOptions, body.Platforms[0].PlatformOptions)
			}})
			req := &platform.PublishRequest{
				Content: "Caption", Profile: tt.profile, OutputProfile: tt.output,
				Settings: tt.settings, IdempotencyKey: "pw_operation",
			}
			media := []platform.UploadMediaRequest{{
				Reader: strings.NewReader("data"), MimeType: tt.mime, Size: 4,
				Width: 1080, Height: 1920, DurationMS: 10000,
			}}
			result, err := mock(t, upload...).Publisher("secret", tt.network, "dest", nil).(platform.DirectMediaPublisher).PublishWithMedia(t.Context(), "", "", req, media)
			require.NoError(t, err)
			require.Equal(t, platform.PublishSubmissionPending, result.SubmissionState)
		})
	}
}
