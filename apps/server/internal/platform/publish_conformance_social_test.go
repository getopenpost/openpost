package platform_test

import (
	"bytes"
	"crypto/ed25519"
	"encoding/json"
	"encoding/pem"
	"image"
	"image/png"
	"net/http"
	"strings"

	"github.com/openpost/backend/internal/platform"
	"golang.org/x/crypto/ssh"
)

const videoFixture = "video-body"

var (
	jpegItem = platform.MediaItem{ID: "media-1", MimeType: "image/jpeg", Width: 1080, Height: 1080, Size: 1000}
	mp4Item  = platform.MediaItem{ID: "media-1", MimeType: "video/mp4", Width: 1080, Height: 1920, Size: int64(len(videoFixture)), DurationMS: 15_000}
)

func image1(id string) platform.PublishRequest {
	return platform.PublishRequest{Content: "Launch update", Profile: "image_post", PlatformMediaIDs: []string{id}, Media: []platform.MediaItem{jpegItem}}
}

func video1(id string) platform.PublishRequest {
	return platform.PublishRequest{Content: "Launch update", Profile: "short_video", PlatformMediaIDs: []string{id}, Media: []platform.MediaItem{mp4Item}}
}

func textPost() platform.PublishRequest {
	return platform.PublishRequest{Content: "Launch update", Profile: "short_text"}
}

func replyTo(id string) platform.PublishRequest {
	return platform.PublishRequest{Content: "Launch update", Profile: "short_text", ReplyToID: id}
}

func pngFile() []byte {
	var data bytes.Buffer
	if err := png.Encode(&data, image.NewGray(image.Rect(0, 0, 8, 8))); err != nil {
		panic(err)
	}
	return data.Bytes()
}

func microblogScenarios() []publishScenario {
	var scenarios []publishScenario
	formats := func(base publishScenario, requests map[string]platform.PublishRequest) {
		for _, format := range []string{"text", "image", "video", "reply"} {
			if request, ok := requests[format]; ok {
				scenario := base
				scenario.format, scenario.request = format, request
				scenarios = append(scenarios, scenario)
			}
		}
	}

	formats(publishScenario{
		registration: "x:oauth", token: "token", account: "1000", id: "1900000000000000001",
		irreversible: at("POST", "api.twitter.com/2/tweets"),
		accepted:     reply{status: http.StatusCreated, body: `{"data":{"id":"1900000000000000001","text":"Launch update"}}`},
		noID:         ok(`{"data":{}}`), respond: noOtherRequests,
	}, map[string]platform.PublishRequest{
		"text": textPost(), "image": image1("1800000000000000001"), "video": video1("1800000000000000003"), "reply": replyTo("1800000000000000002"),
	})

	status := `{"id":"113000000000000001","url":"https://social.example/@openpost/113000000000000001"}`
	formats(publishScenario{
		registration: "mastodon:oauth_oob", token: "token", account: "42", id: "113000000000000001",
		irreversible: at("POST", "social.example/api/v1/statuses"),
		accepted:     ok(status), noID: ok(`{}`), respond: noOtherRequests,
		key: func(call fakeCall) string { return call.header.Get("Idempotency-Key") },
	}, map[string]platform.PublishRequest{
		"text": textPost(), "image": image1("7"), "video": video1("8"), "reply": replyTo("112000000000000001"),
	})
	formats(publishScenario{
		registration: "pixelfed:oauth_oob", token: "token", account: "42", id: "113000000000000001",
		irreversible: at("POST", "social.example/api/v1/statuses"),
		accepted:     ok(status), noID: ok(`{}`), respond: noOtherRequests,
	}, map[string]platform.PublishRequest{"image": image1("7"), "video": video1("8"), "reply": replyTo("112000000000000001")})

	const (
		record = "at://did:plc:openpost/app.bsky.feed.post/3kpost"
		blob   = `{"$type":"blob","ref":{"$link":"bafkblob"},"mimeType":"image/jpeg","size":1000}`
	)
	gated := textPost()
	gated.Settings = map[string]any{"thread_gate": "nobody"}
	reply0, err := json.Marshal(map[string]string{"uri": "at://did:plc:openpost/app.bsky.feed.post/3kparent", "cid": "bafyparent"})
	if err != nil {
		panic(err)
	}
	formats(publishScenario{
		registration: "bluesky:app_password", token: "token", account: blueskyDID, id: record,
		irreversible: at("POST", "bsky.social"+blueskyCreate),
		accepted:     ok(`{"uri":"` + record + `","cid":"bafypost"}`), noID: ok(`{}`),
		respond: func(call fakeCall, live bool) (reply, bool) {
			switch {
			case at("POST", "bsky.social"+blueskyPut)(call):
				return ok(`{"uri":"at://did:plc:openpost/app.bsky.feed.threadgate/3kpost","cid":"bafygate"}`), true
			case at("GET", "bsky.social"+blueskyGet)(call) && live:
				return ok(`{"uri":"` + record + `","cid":"bafypost","value":{}}`), true
			case at("GET", "bsky.social"+blueskyGet)(call):
				return reply{status: http.StatusBadRequest, body: `{"error":"RecordNotFound","message":"Could not locate record"}`}, true
			}
			return reply{}, false
		},
		key: func(call fakeCall) string {
			var payload struct {
				RKey string `json:"rkey"`
			}
			if json.Unmarshal([]byte(call.body), &payload) != nil {
				return ""
			}
			return payload.RKey
		},
		later: []laterStep{{name: "lookup", match: at("GET", "bsky.social"+blueskyGet), afterLostAnswer: true}},
	}, map[string]platform.PublishRequest{"text": textPost(), "image": image1(blob), "video": video1(strings.Replace(blob, "image/jpeg", "video/mp4", 1)), "reply": replyTo(string(reply0))})
	gate := scenarios[len(scenarios)-1]
	gate.format, gate.request = "text with thread gate", gated
	gate.later = []laterStep{{name: "thread gate", match: at("POST", "bsky.social"+blueskyPut)}}
	scenarios = append(scenarios, gate)

	formats(publishScenario{
		registration: "linkedin:oauth", token: "token", account: "member-1", id: "urn:li:share:7000000000000000001",
		irreversible: at("POST", "api.linkedin.com/rest/posts"),
		accepted:     reply{status: http.StatusCreated, header: http.Header{"X-Restli-Id": {"urn:li:share:7000000000000000001"}}},
		noID:         reply{status: http.StatusCreated}, respond: noOtherRequests,
	}, map[string]platform.PublishRequest{"text": textPost(), "image": image1("urn:li:image:C4E10AQFoyyAjHPMQuQ"), "video": video1("urn:li:video:C5F10AQGKQg_6y2a4sQ")})
	const comment = "urn:li:comment:(urn:li:activity:7000000000000000002,7000000000000000003)"
	formats(publishScenario{
		registration: "linkedin:oauth", token: "token", account: "member-1", id: comment,
		irreversible: at("POST", "api.linkedin.com/rest/socialActions/urn:li:share:7000000000000000002/comments"),
		accepted:     reply{status: http.StatusCreated, body: `{"commentUrn":"` + comment + `"}`},
		noID:         reply{status: http.StatusCreated, body: `{}`}, respond: noOtherRequests,
	}, map[string]platform.PublishRequest{"reply": replyTo("urn:li:share:7000000000000000002")})

	const commit = "https://dev-null.sh/@openpost/commits/01a14c0f"
	devNull := publishScenario{
		registration: "devnull:ssh_signature", token: devNullCredential(), account: "openpost", id: commit,
		irreversible: at("POST", "dev-null.sh/api/cli/commits"),
		accepted:     ok("Committed: " + commit + "\n"), noID: ok("Committed\n"), respond: noOtherRequests,
	}
	formats(devNull, map[string]platform.PublishRequest{"text": textPost(), "reply": replyTo("https://dev-null.sh/@openpost/commits/01a14c00")})
	devNull.media = file("image/png", "launch.png", pngFile())
	formats(devNull, map[string]platform.PublishRequest{"image": {Content: "Launch update", Profile: "image_post", Media: []platform.MediaItem{{ID: "media-1", MimeType: "image/png"}}}})
	return scenarios
}

func devNullCredential() string {
	key := ed25519.NewKeyFromSeed(bytes.Repeat([]byte{7}, ed25519.SeedSize))
	block, err := ssh.MarshalPrivateKey(key, "")
	if err != nil {
		panic(err)
	}
	return "openpost\n" + string(pem.EncodeToMemory(block))
}

func communityScenarios() []publishScenario {
	const (
		community = `{"id":7,"name":"makers","title":"Makers","actor_id":"https://social.example/c/makers"}`
		posted    = `{"post_view":{"post":{"id":9000001,"ap_id":"https://social.example/post/9000001"}}}`
	)
	settings := map[string]any{"community": "!makers@social.example"}
	text := platform.PublishRequest{Title: "Launch", Content: "Launch update", Profile: "short_text", Settings: settings}
	picture := image1("https://social.example/pictrs/image/launch.jpg")
	picture.Title, picture.Settings = "Launch", settings
	scenarios := make([]publishScenario, 0, 4)
	for registration, api := range map[string]string{"lemmy:app_password": "/api/v3", "piefed:app_password": "/api/alpha"} {
		for format, request := range map[string]platform.PublishRequest{"text": text, "image": picture} {
			scenarios = append(scenarios, publishScenario{
				registration: registration, format: format, token: "token", account: "1", request: request, id: "9000001",
				irreversible: at("POST", "social.example"+api+"/post"),
				accepted:     ok(posted), noID: ok(`{}`),
				respond: routes(map[string]reply{
					"GET social.example" + api + "/resolve_object": ok(`{"community":{"community":` + community + `}}`),
				}),
			})
		}
	}
	return scenarios
}

const telegramChat = "-100123"

func chatScenarios() []publishScenario {
	picture := file("image/png", "launch.png", pngFile())
	withPicture := platform.PublishRequest{Content: "Launch update", Profile: "image_post", Media: []platform.MediaItem{{ID: "media-1", MimeType: "image/png"}}}

	const message = "1100000000000000001"
	webhook := publishScenario{
		registration: "discord:webhook", format: "text", token: "https://discord.com/api/webhooks/100/hook-token", account: "100",
		request: textPost(), id: message,
		irreversible: at("POST", "discord.com/api/webhooks/100/hook-token"),
		accepted:     ok(`{"id":"` + message + `","channel_id":"200"}`), noID: ok(`{}`), respond: noOtherRequests,
	}
	webhookImage := webhook
	webhookImage.format, webhookImage.request, webhookImage.media = "image", withPicture, picture
	webhookReply := webhook
	webhookReply.format, webhookReply.request, webhookReply.standalone = "reply", replyTo("1100000000000000000"), true

	settings := map[string]any{"channel_id": "200"}
	bot := webhook
	bot.registration, bot.token, bot.request.Settings = "discord:bot", "", settings
	bot.irreversible = at("POST", "discord.com/api/v10/channels/200/messages")
	bot.respond = routes(map[string]reply{
		// 35840 is view channel, send messages and attach files.
		"GET discord.com/api/v10/guilds/100":                       ok(`{"id":"100","roles":[{"id":"100","permissions":"35840"}]}`),
		"GET discord.com/api/v10/users/@me":                        ok(`{"id":"300"}`),
		"GET discord.com/api/v10/guilds/100/members/300":           ok(`{"user":{"id":"300"}}`),
		"GET discord.com/api/v10/guilds/100/channels":              ok(`[{"id":"200","guild_id":"100","name":"general","type":0}]`),
		"GET discord.com/api/v10/channels/200/messages/" + message: ok(`{"id":"` + message + `","channel_id":"200"}`),
	})
	botImage := bot
	botImage.format, botImage.request, botImage.media = "image", withPicture, picture
	botImage.request.Settings = settings
	botReply := bot
	botReply.format, botReply.request = "reply", replyTo("1100000000000000000")
	botReply.request.Settings = settings
	botPart := botReply
	botPart.format, botPart.request.ContinuesPost, botPart.standalone = "next part", true, true

	slack := publishScenario{
		registration: "slack:bot", format: "text", token: "xoxb-token", account: "C0123456789", request: textPost(), id: "1700000000.000100",
		irreversible: at("POST", "slack.com/api/chat.postMessage"),
		accepted:     ok(`{"ok":true,"channel":"C0123456789","ts":"1700000000.000100"}`), noID: ok(`{"ok":true}`),
		respond: routes(map[string]reply{
			"GET slack.com/api/chat.getPermalink": ok(`{"ok":true,"channel":"C0123456789","permalink":"https://openpost.slack.com/archives/C0123456789/p1700000000000100"}`),
		}),
		later: []laterStep{{name: "permalink", match: at("GET", "slack.com/api/chat.getPermalink")}},
	}

	telegramMethod := func(method string) func(fakeCall) bool {
		return at("POST", "api.telegram.org/bottoken/"+method)
	}
	lookups := routes(map[string]reply{
		"POST api.telegram.org/bottoken/getMe":         ok(`{"ok":true,"result":{"id":7}}`),
		"POST api.telegram.org/bottoken/getChat":       ok(`{"ok":true,"result":{"id":-100123,"type":"channel"}}`),
		"POST api.telegram.org/bottoken/getChatMember": ok(`{"ok":true,"result":{"status":"administrator","can_post_messages":true}}`),
		// The long text that follows a photo.
		"POST api.telegram.org/bottoken/sendMessage": ok(`{"ok":true,"result":{"message_id":4200002,"chat":{"id":-100123}}}`),
	})
	sent := ok(`{"ok":true,"result":{"message_id":4200001,"chat":{"id":-100123}}}`)
	telegramText := publishScenario{
		registration: "telegram:bot", format: "text", account: telegramChat, request: textPost(), id: "4200001",
		irreversible: telegramMethod("sendMessage"), accepted: sent, noID: ok(`{"ok":true,"result":{}}`), respond: lookups,
	}
	telegramText.request.Settings = map[string]any{"chat_id": telegramChat}
	telegramImage := telegramText
	telegramImage.format, telegramImage.request, telegramImage.media = "image", withPicture, picture
	telegramImage.request.Settings = telegramText.request.Settings
	telegramImage.irreversible = telegramMethod("sendPhoto")
	telegramLong := telegramImage
	telegramLong.format = "image with long text"
	telegramLong.request.Content = strings.Repeat("a", 1025)
	telegramLong.later = []laterStep{{name: "text after the photo", match: telegramMethod("sendMessage"), separateWrite: true}}
	telegramVideo := telegramImage
	telegramVideo.format, telegramVideo.irreversible = "video", telegramMethod("sendVideo")
	telegramVideo.media = file("video/mp4", "launch.mp4", []byte(videoFixture))
	telegramVideo.request.Media = []platform.MediaItem{mp4Item}

	return []publishScenario{webhook, webhookImage, webhookReply, bot, botImage, botReply, botPart, slack, telegramText, telegramImage, telegramLong, telegramVideo}
}
