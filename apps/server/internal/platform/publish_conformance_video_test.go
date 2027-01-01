package platform_test

import (
	"bytes"
	"image"
	"image/jpeg"
	"strings"

	"github.com/openpost/backend/internal/platform"
)

func videoAndBusinessScenarios() []publishScenario {
	scenarios := append(pinterestScenarios(), tiktokScenarios()...)
	scenarios = append(scenarios, googleBusinessScenarios()...)
	return append(scenarios, snapchatScenario(), youtubeScenario(), peertubeScenario())
}

func pinterestScenarios() []publishScenario {
	const pin = "813000000000000001"
	scenario := func(format string, request platform.PublishRequest) publishScenario {
		request.Settings = map[string]any{"board_id": "900000001"}
		return publishScenario{
			registration: "pinterest:oauth", format: format, token: "token", account: "openpost", request: request, id: pin,
			irreversible: at("POST", "api.pinterest.com/pins"),
			accepted:     reply{status: 201, body: `{"id":"` + pin + `","board_id":"900000001"}`}, noID: reply{status: 201, body: `{}`},
			respond: routes(map[string]reply{
				"GET api.pinterest.com/user_account":     ok(`{"username":"openpost","account_type":"BUSINESS"}`),
				"GET api.pinterest.com/boards/900000001": ok(`{"id":"900000001","name":"Launches","owner":{"username":"openpost"}}`),
				"GET api.pinterest.com/pins/" + pin:      ok(`{"id":"` + pin + `"}`),
			}),
		}
	}
	video := metaPost("short_video", mp4Item)
	video.PlatformMediaIDs = []string{"700000001"}
	videoPin := scenario("video", video)
	videoPin.request.Settings["cover_media_id"] = photoURL
	videoPin.later = []laterStep{{name: "pin lookup", match: at("GET", "api.pinterest.com/pins/"+pin)}}
	return []publishScenario{
		scenario("image", metaPost("image_post", jpegItem)), scenario("carousel", metaPost("carousel", jpegItem, jpegItem)), videoPin,
	}
}

func tiktokScenarios() []publishScenario {
	const (
		api       = "open.tiktokapis.com/post/publish/"
		publishID = "v_pub_url~v2.7400000000000000001"
	)
	scenario := func(format, endpoint, method string, request platform.PublishRequest) publishScenario {
		request.Settings = map[string]any{"content_posting_method": method, "privacy_level": "SELF_ONLY"}
		return publishScenario{
			registration: "tiktok:oauth", format: format, token: "token", account: "open-id-1", request: request, id: publishID,
			irreversible: tiktokAt(api + endpoint),
			accepted:     ok(`{"data":{"publish_id":"` + publishID + `"},"error":{"code":"ok","message":""}}`),
			noID:         ok(`{"data":{},"error":{"code":"ok","message":""}}`),
			respond: func(call fakeCall, _ bool) (reply, bool) {
				switch {
				case tiktokAt(api + "creator_info/query/")(call):
					return ok(`{"data":{"creator_nickname":"OpenPost","privacy_level_options":["PUBLIC_TO_EVERYONE","SELF_ONLY"],"max_video_post_duration_sec":600},"error":{"code":"ok"}}`), true
				case tiktokAt(api + "status/fetch/")(call):
					return ok(`{"data":{"status":"PUBLISH_COMPLETE","publicaly_available_post_id":[7300000000000000001]},"error":{"code":"ok"}}`), true //nolint:misspell // TikTok spells the field this way.
				}
				return reply{}, false
			},
			later: []laterStep{{name: "status lookup", match: tiktokAt(api + "status/fetch/")}},
		}
	}
	return []publishScenario{
		scenario("video", "video/init/", "DIRECT_POST", metaPost("short_video", mp4Item)),
		scenario("inbox video", "inbox/video/init/", "UPLOAD", metaPost("short_video", mp4Item)),
		scenario("photos", "content/init/", "DIRECT_POST", metaPost("carousel", jpegItem, jpegItem)),
	}
}

func tiktokAt(address string) func(fakeCall) bool { return at("POST", address) }

func googleBusinessScenarios() []publishScenario {
	const (
		location = "accounts/123/locations/456"
		post     = location + "/localPosts/789000001"
		lookup   = "mybusiness.googleapis.com/" + post
	)
	scenario := func(format string, request platform.PublishRequest) publishScenario {
		return publishScenario{
			registration: "googlebusiness:oauth", format: format, token: "token", account: location, request: request, id: post,
			irreversible: at("POST", "mybusiness.googleapis.com/"+location+"/localPosts"),
			accepted:     ok(`{"name":"` + post + `","state":"PROCESSING"}`), noID: ok(`{}`),
			respond: routes(map[string]reply{
				"GET mybusinessaccountmanagement.googleapis.com/accounts":                 ok(`{"accounts":[{"name":"accounts/123"}]}`),
				"GET mybusinessbusinessinformation.googleapis.com/accounts/123/locations": ok(`{"locations":[{"name":"locations/456","title":"Store","metadata":{"hasVoiceOfMerchant":true}}]}`),
				"GET " + lookup: ok(`{"name":"` + post + `","state":"LIVE","searchUrl":"https://local.google.com/place?id=1"}`),
			}),
			later: []laterStep{{name: "post lookup", match: at("GET", lookup)}},
		}
	}
	return []publishScenario{scenario("text", textPost()), scenario("image", metaPost("image_post", jpegItem))}
}

func snapchatScenario() publishScenario {
	var photo bytes.Buffer
	if err := jpeg.Encode(&photo, image.NewGray(image.Rect(0, 0, 90, 160)), nil); err != nil {
		panic(err)
	}
	api := "businessapi.snapchat.com"
	success := ok(`{"request_status":"SUCCESS"}`)
	snapEdge := strings.TrimPrefix(snapPath, "/v1")
	return publishScenario{
		registration: "snapchat:oauth", format: "story", token: "token", account: snapProfile, id: snapReceipt,
		request:      platform.PublishRequest{Profile: "story", OutputProfile: "snapchat.story"},
		media:        file("image/jpeg", "story.jpg", photo.Bytes()),
		irreversible: at("POST", api+snapEdge+"/stories"),
		accepted:     ok(`{"request_status":"SUCCESS","request_id":"` + snapReceipt + `"}`), noID: success,
		respond: routes(map[string]reply{
			"POST " + api + snapEdge + "/media": ok(`{"request_status":"SUCCESS","media_id":"` + snapMedia + `","add_path":"` + snapUpload + `","finalize_path":"` + snapUpload + `"}`),
			"POST " + api + snapUpload:          success,
		}),
	}
}

func youtubeScenario() publishScenario {
	const video = "dQw4w9WgXcQ"
	request := metaPost("long_video", mp4Item)
	request.Title, request.PlatformMediaIDs = "Launch", []string{video}
	lookup := at("GET", "www.googleapis.com/youtube/v3/videos")
	return publishScenario{
		registration: "youtube:oauth", format: "video", token: "token", account: "channel-1", request: request, id: video, uploadedBefore: true,
		respond: routes(map[string]reply{
			"GET www.googleapis.com/youtube/v3/videos": ok(`{"items":[{"id":"` + video + `","status":{"uploadStatus":"processed","privacyStatus":"public"},"processingDetails":{"processingStatus":"succeeded"}}]}`),
		}),
		later: []laterStep{{name: "status lookup", match: lookup}},
	}
}

func peertubeScenario() publishScenario {
	const video = "9c9de5e8-0a1e-484a-b099-e80766180a6d"
	request := metaPost("long_video", mp4Item)
	request.Title, request.PlatformMediaIDs = "Launch", []string{video}
	request.Settings = map[string]any{"channel_id": "7"}
	return publishScenario{
		registration: "peertube:app_password", format: "video", token: "token", account: "1", request: request, id: video, uploadedBefore: true,
		respond: routes(map[string]reply{
			"GET social.example/api/v1/videos/" + video: ok(`{"id":1,"uuid":"` + video + `","shortUUID":"kkGMgK9ZtnKfYAgnEtQxbv","name":"Launch","state":{"id":1,"label":"Published"}}`),
		}),
		later: []laterStep{{name: "status lookup", match: at("GET", "social.example/api/v1/videos/"+video)}},
	}
}
