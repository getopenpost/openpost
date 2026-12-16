package commands

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/openpost/cli/internal/api"
)

func TestContentProfileFlagsDoNotShadowCLIProfile(t *testing.T) {
	root := NewRoot("test")
	for _, path := range [][]string{
		{"post", "create"},
		{"post", "update"},
		{"post", "list"},
		{"provider", "capabilities"},
	} {
		cmd, _, err := root.Find(path)
		if err != nil {
			t.Fatalf("find %v: %v", path, err)
		}
		if cmd.Flag("profile") == nil {
			t.Fatalf("%v does not inherit the CLI --profile flag", path)
		}
		if cmd.Flag("content-profile") == nil {
			t.Fatalf("%v does not expose --content-profile", path)
		}
	}
}

func TestPostCommentsCommandHidesUnsupportedActions(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/renditions/rend_1/comments" {
			t.Fatalf("path = %s, want /api/v1/renditions/rend_1/comments", r.URL.Path)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"comments":[
			{"id":"comment_1","rendition_id":"rend_1","provider_comment_id":"provider_1","author_name":"Rita","text":"Nice launch","hidden":false,"can_reply":true,"can_hide":false,"can_delete":false}
		]}`))
	}))
	defer srv.Close()

	out, err := executeRootCaptureStdout(t, "--instance", srv.URL, "--token", "op_cli_test", "post", "comments", "rend_1")

	if err != nil {
		t.Fatalf("post comments returned error: %v", err)
	}
	if !strings.Contains(out, "Nice launch") || !strings.Contains(out, "reply") {
		t.Fatalf("output %q missing comment text or supported action", out)
	}
	if strings.Contains(out, "hide") || strings.Contains(out, "delete") {
		t.Fatalf("output %q should not include unsupported actions", out)
	}
}

func TestPostScheduleCommandUpdatesAndEnqueues(t *testing.T) {
	scheduleAt := time.Now().UTC().Add(24 * time.Hour).Truncate(time.Second).Format(time.RFC3339)
	var updateBody map[string]any
	var scheduled bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/workspaces":
			_, _ = w.Write([]byte(`[{"id":"ws-1","name":"Production","created_at":"2026-01-01T00:00:00Z"}]`))
		case "/api/v1/workspaces/ws-1/settings":
			_, _ = w.Write([]byte(`{"timezone":"Europe/Lisbon","week_start":1,"media_cleanup_days":30,"random_delay_minutes":0,"slot_start_hour":9,"slot_end_hour":17,"slot_interval_minutes":30}`))
		case "/api/v1/publications/pub_1":
			switch r.Method {
			case http.MethodGet:
				_, _ = w.Write([]byte(`{"id":"pub_1","workspace_id":"ws-1","created_by":"u-1","title":"Draft","content_profile":"short_video","source_text":"Demo","status":"draft","revision":4,"created_at":"2026-07-06T09:00:00Z","renditions":[]}`))
			case http.MethodPut:
				if err := json.NewDecoder(r.Body).Decode(&updateBody); err != nil {
					t.Fatalf("decode update body: %v", err)
				}
				_, _ = fmt.Fprintf(w, `{"id":"pub_1","workspace_id":"ws-1","created_by":"u-1","title":"Draft","content_profile":"short_video","source_text":"Demo","status":"draft","revision":5,"scheduled_at":%q,"created_at":"2026-07-06T09:00:00Z","renditions":[]}`, scheduleAt)
			default:
				t.Fatalf("publication method = %s, want GET or PUT", r.Method)
			}
		case "/api/v1/publications/pub_1/schedule":
			if r.Method != http.MethodPost {
				t.Fatalf("publication schedule method = %s, want POST", r.Method)
			}
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Fatalf("decode schedule body: %v", err)
			}
			if body["expected_revision"] != float64(5) {
				t.Fatalf("schedule body = %#v, want expected_revision 5", body)
			}
			scheduled = true
			_, _ = w.Write([]byte(`{"message":"publication scheduled","job_id":"job_1"}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	for _, asJSON := range []bool{false, true} {
		scheduled = false
		updateBody = nil
		out, err := executeRootCaptureStdout(
			t,
			"--instance", srv.URL,
			"--token", "op_cli_test",
			"--workspace", "Production",
			fmt.Sprintf("--json=%t", asJSON),
			"post", "schedule", "pub_1",
			"--at", scheduleAt,
		)

		if err != nil {
			t.Fatalf("post schedule returned error: %v", err)
		}
		if updateBody["scheduled_at"] != scheduleAt {
			t.Fatalf("scheduled_at body = %#v", updateBody)
		}
		if updateBody["expected_revision"] != float64(4) {
			t.Fatalf("expected_revision body = %#v", updateBody)
		}
		if !scheduled {
			t.Fatalf("schedule endpoint was not called")
		}
		if !asJSON {
			if !strings.Contains(out, "publication scheduled") || !strings.Contains(out, "job_1") {
				t.Fatalf("output %q missing schedule result", out)
			}
			continue
		}
		var receipt map[string]any
		if err := json.Unmarshal([]byte(out), &receipt); err != nil {
			t.Fatalf("decode schedule receipt: %v", err)
		}
		if receipt["message"] != "publication scheduled" || receipt["job_id"] != "job_1" {
			t.Fatalf("output %q missing schedule result", out)
		}
	}
}

func TestPostCreateMapsFormatsToDestinationPayloads(t *testing.T) {
	const linkURL = "https://example.com/launch"
	for _, tc := range []struct {
		name, profile, accounts string
		flags                   []string
		want                    []api.RenditionInput
	}{
		{
			name: "link share", profile: "link_share", accounts: "facebook,bluesky",
			flags: []string{"--url", linkURL, "--title", "Launch", "--description", "Release notes"},
			want: []api.RenditionInput{
				{SocialAccountID: "acc_fb", Profile: "link_share", Body: "Release notes", Title: "Launch", Description: "Release notes",
					Settings: map[string]any{"url": linkURL}},
				{SocialAccountID: "acc_bsky", Profile: "link_share", Body: "Release notes", Title: "Launch", Description: "Release notes",
					Settings: map[string]any{"link_url": linkURL, "link_title": "Launch", "link_description": "Release notes"}},
			},
		},
		{
			name: "short video", profile: "short_video", accounts: "youtube,acc_tt",
			flags: []string{"--video-title", "Walkthrough", "--video-description", "Full demo.", "--caption", "Social caption", "--media", "med_video"},
			want: []api.RenditionInput{
				{SocialAccountID: "acc_yt", Profile: "short_video", Body: "Full demo.", Title: "Walkthrough", Description: "Full demo.",
					Settings: map[string]any{"privacy": "private", "title": "Walkthrough", "description": "Full demo."},
					Media:    []api.PublicationMediaInput{{MediaID: "med_video", Role: "attachment"}}},
				{SocialAccountID: "acc_tt", Profile: "short_video", Body: "Social caption",
					Settings: map[string]any{"content_posting_method": "DIRECT_POST", "privacy_level": "SELF_ONLY"},
					Media:    []api.PublicationMediaInput{{MediaID: "med_video", Role: "attachment"}}},
			},
		},
		{
			name: "Zernio TikTok leaves audience to the author", profile: "short_video", accounts: "acc_ztt",
			flags: []string{"--media", "med_video"},
			want: []api.RenditionInput{
				{SocialAccountID: "acc_ztt", Profile: "short_video", Body: "",
					Media: []api.PublicationMediaInput{{MediaID: "med_video", Role: "attachment"}}},
			},
		},
		{
			name: "Zernio TikTok explicit audience", profile: "carousel", accounts: "acc_ztt",
			flags: []string{"--tiktok-privacy", "FOLLOWER_OF_CREATOR", "--media", "med_photo"},
			want: []api.RenditionInput{
				{SocialAccountID: "acc_ztt", Profile: "carousel", Body: "",
					Settings: map[string]any{"privacy_level": "FOLLOWER_OF_CREATOR"},
					Media:    []api.PublicationMediaInput{{MediaID: "med_photo", Role: "attachment"}}},
			},
		},
		{
			name: "unlisted long video", profile: "long_video", accounts: "youtube",
			flags: []string{"--title", "Internal draft", "--video-title", "Launch walkthrough", "--video-description", "Full product demo.", "--privacy", "unlisted", "--media", "med_video"},
			want: []api.RenditionInput{
				{SocialAccountID: "acc_yt", Profile: "long_video", Body: "Full product demo.", Title: "Launch walkthrough", Description: "Full product demo.",
					Settings: map[string]any{"privacy": "unlisted", "title": "Launch walkthrough", "description": "Full product demo."},
					Media:    []api.PublicationMediaInput{{MediaID: "med_video", Role: "attachment"}}},
			},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var accountLists atomic.Int32
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				switch r.Method + " " + r.URL.Path {
				case "GET /api/v1/workspaces":
					_, _ = w.Write([]byte(`[{"id":"ws-1","name":"Production"}]`))
				case "GET /api/v1/workspaces/ws-1/settings":
					_, _ = w.Write([]byte(`{"timezone":"UTC"}`))
				case "GET /api/v1/accounts":
					if accountLists.Add(1) > 1 {
						http.Error(w, "account catalog unavailable after initial selection", http.StatusServiceUnavailable)
						return
					}
					_, _ = w.Write([]byte(`[
						{"id":"acc_fb","platform":"facebook","is_active":true},
						{"id":"acc_bsky","platform":"bluesky","is_active":true},
						{"id":"acc_yt","platform":"youtube","is_active":true},
						{"id":"acc_tt","platform":"tiktok","is_active":true},
						{"id":"acc_ztt","platform":"tiktok","publishing_backend":"zernio","is_active":true}
					]`))
				case "GET /api/v1/media":
					_, _ = w.Write([]byte(`{"media":[]}`))
				case "POST /api/v1/publications":
					var got struct {
						Renditions []api.RenditionInput `json:"renditions"`
					}
					if err := json.NewDecoder(r.Body).Decode(&got); err != nil {
						t.Errorf("decode create body: %v", err)
						w.WriteHeader(http.StatusBadRequest)
						return
					}
					if !reflect.DeepEqual(got.Renditions, tc.want) {
						t.Errorf("renditions = %+v, want %+v", got.Renditions, tc.want)
					}
					_, _ = w.Write([]byte(`{"id":"pub_1"}`))
				default:
					http.NotFound(w, r)
				}
			}))
			defer srv.Close()

			args := []string{"--instance", srv.URL, "--token", "op_cli_test", "--workspace", "Production",
				"post", "create", "--content-profile", tc.profile, "--accounts", tc.accounts}
			out, err := executeRootCaptureStdout(t, append(args, tc.flags...)...)
			if err != nil || !strings.Contains(out, "pub_1") {
				t.Fatalf("post create output = %q, err = %v", out, err)
			}
		})
	}
}

func TestDirectPostActionsUseCurrentRevision(t *testing.T) {
	for _, action := range []string{"cancel", "publish-now"} {
		t.Run(action, func(t *testing.T) {
			const postPath = "/api/v1/publications/pub_1"
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				switch r.Method + " " + r.URL.Path {
				case "GET " + postPath:
					_, _ = w.Write([]byte(`{"id":"pub_1","revision":19}`))
				case "POST " + postPath + "/" + action:
					var got struct {
						ExpectedRevision int `json:"expected_revision"`
					}
					if err := json.NewDecoder(r.Body).Decode(&got); err != nil || got.ExpectedRevision != 19 {
						t.Errorf("mutation revision = %d, want 19 (decode error: %v)", got.ExpectedRevision, err)
						w.WriteHeader(http.StatusConflict)
						return
					}
					_, _ = w.Write([]byte(`{"message":"accepted","job_id":"job_1","revision":20}`))
				default:
					http.NotFound(w, r)
				}
			}))
			defer srv.Close()

			out, err := executeRootCaptureStdout(t, "--instance", srv.URL, "--token", "op_cli_test", "--json", "post", action, "pub_1")
			if err != nil {
				t.Fatalf("post %s: %v", action, err)
			}
			var got struct {
				Message  string `json:"message"`
				JobID    string `json:"job_id"`
				Revision int    `json:"revision"`
			}
			if err := json.Unmarshal([]byte(out), &got); err != nil || got.Message != "accepted" || got.JobID != "job_1" || got.Revision != 20 {
				t.Fatalf("post %s receipt = %s (decode error: %v)", action, out, err)
			}
		})
	}
}

func TestPostStoryRenditionsOnlyWriteAcceptedSettings(t *testing.T) {
	renditions := buildPublicationRenditions(
		"story",
		"Story caption",
		postFormatFlags{},
		[]api.SocialAccount{
			{ID: "acc_instagram", Platform: "instagram"},
			{ID: "acc_facebook", Platform: "facebook"},
		},
		[]string{"acc_instagram", "acc_facebook"},
		nil,
	)

	if len(renditions) != 2 {
		t.Fatalf("renditions = %+v", renditions)
	}
	for _, rendition := range renditions {
		if rendition.Profile != "story" {
			t.Fatalf("rendition profile = %q, want story", rendition.Profile)
		}
		if _, exists := rendition.Settings["post_type"]; exists {
			t.Fatalf("%s story settings must not carry post_type: %+v", rendition.SocialAccountID, rendition.Settings)
		}
	}
}
