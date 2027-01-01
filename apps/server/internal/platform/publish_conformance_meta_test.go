package platform_test

import (
	"fmt"
	"net/http"
	"strings"

	"github.com/openpost/backend/internal/platform"
)

const (
	photoURL = "https://media.example/launch.jpg"
	videoURL = "https://media.example/launch.mp4"
)

func metaPost(profile string, items ...platform.MediaItem) platform.PublishRequest {
	request := platform.PublishRequest{Content: "Launch update", Profile: profile, Media: items}
	for _, item := range items {
		address := photoURL
		if item.MimeType == "video/mp4" {
			address = videoURL
		}
		request.PlatformMediaIDs = append(request.PlatformMediaIDs, address)
	}
	return request
}

func metaScenarios() []publishScenario {
	scenarios := facebookScenarios()
	scenarios = append(scenarios, instagramScenarios("instagram:oauth", "graph.facebook.com")...)
	scenarios = append(scenarios, instagramScenarios("instagram:instagram_login", "graph.instagram.com")...)
	return append(scenarios, threadsScenarios()...)
}

func facebookScenarios() []publishScenario {
	const (
		page    = "graph.facebook.com/page-1/"
		post    = "100_200000001"
		video   = "300000001"
		rupload = "rupload.facebook.com/video-upload/300000001"
	)
	post1 := ok(`{"id":"` + post + `"}`)
	simple := func(format, edge string, request platform.PublishRequest) publishScenario {
		return publishScenario{
			registration: "facebook:oauth", format: format, token: "token", account: "page-1", request: request, id: post,
			irreversible: at("POST", page+edge), accepted: post1, noID: ok(`{}`), respond: noOtherRequests,
		}
	}
	unpublished := routes(map[string]reply{"POST " + page + "photos": ok(`{"id":"400000001"}`)})
	album := simple("photos", "feed", metaPost("carousel", jpegItem, jpegItem))
	album.respond = unpublished
	photoStory := simple("photo story", "photo_stories", metaPost("story", jpegItem))
	photoStory.accepted, photoStory.respond = ok(`{"success":true,"post_id":"`+post+`"}`), unpublished
	plainVideo := simple("video", "videos", metaPost("long_video", mp4Item))
	comment := publishScenario{
		registration: "facebook:oauth", format: "reply", token: "token", account: "page-1", request: replyTo("100_199999999"), id: post,
		irreversible: at("POST", "graph.facebook.com/100_199999999/comments"), accepted: post1, noID: ok(`{}`), respond: noOtherRequests,
	}

	// Reels and video stories start an upload, send the file, and go live only
	// with the finish request.
	phased := func(format, edge, profile, id string) publishScenario {
		finish := func(call fakeCall) bool {
			return at("POST", page+edge)(call) && form(call, "upload_phase") == "finish"
		}
		return publishScenario{
			registration: "facebook:oauth", format: format, token: "token", account: "page-1", request: metaPost(profile, mp4Item), id: id,
			irreversible: finish, accepted: ok(`{"success":true,"post_id":"` + post + `"}`), noID: ok(`{"success":true}`),
			unknownWhenLimited: true,
			respond: func(call fakeCall, live bool) (reply, bool) {
				switch {
				case at("POST", page+edge)(call) && form(call, "upload_phase") == "start":
					return ok(`{"video_id":"` + video + `","upload_url":"https://` + rupload + `"}`), true
				case at("POST", rupload)(call):
					return ok(`{"success":true}`), true
				case at("GET", "graph.facebook.com/"+video)(call) && live:
					return ok(`{"id":"` + video + `","status":{"video_status":"ready","uploading_phase":{"status":"complete"},"processing_phase":{"status":"complete"},"publishing_phase":{"status":"complete","publish_status":"published"}}}`), true
				case at("GET", "graph.facebook.com/"+video)(call):
					return ok(`{"id":"` + video + `","status":{"video_status":"processing","uploading_phase":{"status":"complete"},"processing_phase":{"status":"not_started"},"publishing_phase":{"status":"not_started"}}}`), true
				}
				return reply{}, false
			},
			later: []laterStep{{name: "status lookup", match: at("GET", "graph.facebook.com/"+video)}},
		}
	}
	return []publishScenario{
		simple("text", "feed", textPost()), simple("photo", "photos", metaPost("image_post", jpegItem)), album, plainVideo, photoStory, comment,
		phased("reel", "video_reels", "short_video", video), phased("video story", "video_stories", "story", post),
	}
}

func instagramScenarios(registration, host string) []publishScenario {
	const live = "17900000000000001"
	account := host + "/ig-1/"
	scenario := func(format, mediaType string, request platform.PublishRequest) publishScenario {
		containers := 0
		container := func(call fakeCall) bool {
			return call.method == http.MethodGet && strings.HasPrefix(apiVersion.ReplaceAllString(call.path, "/"), "/container-")
		}
		recent := at("GET", account+"media")
		s := publishScenario{
			registration: registration, format: format, token: "token", account: "ig-1", request: request, id: live,
			irreversible: at("POST", account+"media_publish"), accepted: ok(`{"id":"` + live + `"}`), noID: ok(`{}`),
			unknownWhenLimited: true,
			respond: func(call fakeCall, posted bool) (reply, bool) {
				switch {
				case at("POST", account+"media")(call):
					containers++
					return ok(fmt.Sprintf(`{"id":"container-%d"}`, containers)), true
				case container(call) && call.host == host && posted:
					return ok(`{"status_code":"PUBLISHED"}`), true
				case container(call) && call.host == host:
					return ok(`{"status_code":"FINISHED"}`), true
				case recent(call) && posted && format != "story":
					return ok(fmt.Sprintf(`{"data":[{"id":%q,"media_type":%q,"caption":"Launch update","timestamp":%q}]}`, live, mediaType, graphTime())), true
				case recent(call):
					return ok(`{"data":[]}`), true
				}
				return reply{}, false
			},
			later: []laterStep{{name: "container lookup", match: container, afterLostAnswer: true}},
		}
		if format == "story" {
			// The account lists no Stories, and a container that still reads
			// FINISHED after the cooldown was not published.
			s.provesAbsent = container
			s.later[0].idNeverKnown = true
		}
		return s
	}
	comment := publishScenario{
		registration: registration, format: "reply", token: "token", account: "ig-1", request: replyTo("17800000000000001"), id: live,
		irreversible: at("POST", host+"/17800000000000001/replies"), accepted: ok(`{"id":"` + live + `"}`), noID: ok(`{}`), respond: noOtherRequests,
	}
	return []publishScenario{
		scenario("image", "IMAGE", metaPost("image_post", jpegItem)),
		scenario("carousel", "CAROUSEL_ALBUM", metaPost("carousel", jpegItem, jpegItem)),
		scenario("reel", "VIDEO", metaPost("short_video", mp4Item)),
		scenario("story", "IMAGE", metaPost("story", jpegItem)),
		comment,
	}
}

func threadsScenarios() []publishScenario {
	const (
		live    = "18000000000000001"
		parent  = "17700000000000001"
		account = "graph.threads.net/user-1/"
	)
	scenario := func(format, mediaType string, request platform.PublishRequest) publishScenario {
		containers := 0
		container := func(call fakeCall) bool {
			return call.method == http.MethodGet && strings.HasPrefix(apiVersion.ReplaceAllString(call.path, "/"), "/5000000")
		}
		list := "threads"
		if request.ReplyToID != "" {
			list = "replies"
		}
		return publishScenario{
			registration: "threads:oauth", format: format, token: "token", account: "user-1", request: request, id: live,
			irreversible: at("POST", account+"threads_publish"), accepted: ok(`{"id":"` + live + `"}`), noID: ok(`{}`),
			unknownWhenLimited: true,
			respond: func(call fakeCall, posted bool) (reply, bool) {
				switch {
				case at("POST", account+"threads")(call):
					containers++
					return ok(fmt.Sprintf(`{"id":"5000000%d"}`, containers)), true
				case container(call) && call.host == "graph.threads.net" && posted:
					return ok(`{"status":"PUBLISHED"}`), true
				case container(call) && call.host == "graph.threads.net":
					return ok(`{"status":"FINISHED"}`), true
				case at("GET", account+list)(call) && posted:
					return ok(fmt.Sprintf(`{"data":[{"id":%q,"text":"Launch update","media_type":%q,"timestamp":%q,"replied_to":{"id":%q}}]}`, live, mediaType, graphTime(), request.ReplyToID)), true
				case at("GET", account+list)(call):
					return ok(`{"data":[]}`), true
				}
				return reply{}, false
			},
			later: []laterStep{{name: "container lookup", match: container, afterLostAnswer: true}},
		}
	}
	return []publishScenario{
		scenario("text", "TEXT_POST", textPost()), scenario("reply", "TEXT_POST", replyTo(parent)),
		scenario("image", "IMAGE", metaPost("image_post", jpegItem)), scenario("video", "VIDEO", metaPost("video", mp4Item)),
		scenario("carousel", "CAROUSEL_ALBUM", metaPost("carousel", jpegItem, jpegItem)),
	}
}
