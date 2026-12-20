package commands

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestProviderListPreservesWorkspaceModes(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/workspaces":
			_, _ = w.Write([]byte(`[{"id":"ws-1","name":"Production"}]`))
		case "/api/v1/accounts/providers":
			if got := r.URL.Query().Get("workspace_id"); got != "ws-1" {
				t.Errorf("workspace_id = %q, want ws-1", got)
			}
			_, _ = w.Write([]byte(`[{"platform":"instagram","connection_modes":["instagram","facebook"],"configured_connection_modes":["facebook"],"connection_readiness":{"facebook":{"connectable":true}},"zernio_available":true}]`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	out, err := executeRootCaptureStdout(t, "--instance", srv.URL, "--token", "op_cli_test", "--workspace", "Production", "provider", "list", "--json")
	if err != nil {
		t.Fatal(err)
	}
	var rows []struct {
		Modes      []string                              `json:"connection_modes"`
		Configured []string                              `json:"configured_connection_modes"`
		Readiness  map[string]struct{ Connectable bool } `json:"connection_readiness"`
		Managed    bool                                  `json:"zernio_available"`
	}
	if err := json.Unmarshal([]byte(out), &rows); err != nil || len(rows) != 1 || len(rows[0].Modes) != 2 || len(rows[0].Configured) != 1 || !rows[0].Readiness["facebook"].Connectable || !rows[0].Managed {
		t.Fatalf("missing connection modes in provider list: %s (%v)", out, err)
	}
}

func TestProviderReadinessUsesActiveWorkspace(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/workspaces":
			_, _ = w.Write([]byte(`[{"id":"ws-1","name":"Production"}]`))
		case "/api/v1/provider-readiness":
			if got := r.URL.Query().Get("workspace_id"); got != "ws-1" {
				t.Fatalf("workspace_id = %q, want ws-1", got)
			}
			_, _ = w.Write([]byte(`{"providers":[{"provider":"threads","state":"needs_configuration","configured_app_state":"missing","connected_accounts":0,"blocking_issues":["missing_configuration"]}]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	out, err := executeRootCaptureStdout(
		t,
		"--instance", srv.URL,
		"--token", "op_cli_test",
		"--workspace", "Production",
		"provider", "readiness",
	)
	if err != nil {
		t.Fatalf("provider readiness returned error: %v", err)
	}
	for _, value := range []string{"threads", "needs_configuration", "missing_configuration", "Configure provider credentials for threads"} {
		if !strings.Contains(out, value) {
			t.Fatalf("output %q missing %q", out, value)
		}
	}
}

func TestReadinessDecisionsIncludeAccountAccess(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/workspaces":
			_, _ = w.Write([]byte(`[{"id":"w","name":"Production"}]`))
		case "/api/v1/provider-readiness":
			_, _ = w.Write([]byte(`{"providers":[{"provider":"x","accounts":[{"social_account_id":"a","analytics":{"discoverable":true,"observable":true,"analytics_ready":true}}]}]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	out, err := executeRootCaptureStdout(t, "--instance", srv.URL, "--token", "op_cli_test", "--workspace", "w", "--json", "provider", "readiness")
	if err != nil {
		t.Fatal(err)
	}
	var result []struct {
		Accounts []struct {
			Analytics map[string]any `json:"analytics"`
		} `json:"accounts"`
	}
	if err := json.Unmarshal([]byte(out), &result); err != nil {
		t.Fatal(err)
	}
	if len(result) != 1 || len(result[0].Accounts) != 1 {
		t.Fatalf("missing account %s", out)
	}
	for _, key := range []string{"discoverable", "observable", "analytics_ready"} {
		if result[0].Accounts[0].Analytics[key] != true {
			t.Errorf("missing %s: %s", key, out)
		}
	}
}

func TestProviderCapabilitiesJSONKeepsProfilesAndSettings(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/capabilities" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"profiles":[{"key":"short_video","name":"Short video","description":"Short-form video."}],"capabilities":[{"provider":"tiktok","profile":"short_video","output_profile":"tiktok_video","intents":["short_video"],"media_shapes":["video"],"label":"TikTok video","native_scheduling":false,"openpost_queued":true,"requires_app_review":true,"requires_public_media":true,"content":{"body":{"required":true,"max_length":99}},"notices":[{"key":"policy","placement":"publish","text":"Read the rules"}],"media":{"max_pixels":2000000,"allowed_video_codecs":["h264"],"min_count":1,"max_count":1,"allowed_mimes":["video/mp4"],"requires_public_url":true,"requires_https_fetchable":true},"settings":[{"key":"privacy_level","label":"Privacy","scope":"destination"}],"capability_revision":"2026-07"}]}`))
	}))
	defer srv.Close()

	out, err := executeRootCaptureStdout(t, "--instance", srv.URL, "--token", "op_cli_test", "--json", "provider", "capabilities", "--provider", "tiktok")
	if err != nil {
		t.Fatalf("provider capabilities returned error: %v", err)
	}
	var got map[string]any
	if err := json.Unmarshal([]byte(out), &got); err != nil {
		t.Fatalf("decode output: %v", err)
	}
	if len(got["profiles"].([]any)) != 1 {
		t.Fatalf("profiles = %#v", got["profiles"])
	}
	entries := got["capabilities"].([]any)
	if len(entries) != 1 {
		t.Fatalf("capabilities = %v", entries)
	}
	capability := entries[0].(map[string]any)
	media := capability["media"].(map[string]any)
	wantContent := map[string]any{"body": map[string]any{"required": true, "max_length": float64(99)}}
	wantNotices := []any{map[string]any{"key": "policy", "placement": "publish", "text": "Read the rules"}}
	if !reflect.DeepEqual(capability["content"], wantContent) || !reflect.DeepEqual(capability["notices"], wantNotices) ||
		media["max_pixels"] != float64(2000000) || !reflect.DeepEqual(media["allowed_video_codecs"], []any{"h264"}) {
		t.Errorf("lost publishing constraints or notices: %#v", capability)
	}
	if capability["provider"] != "tiktok" || len(capability["settings"].([]any)) != 1 {
		t.Fatalf("capability = %#v", capability)
	}
}

func TestPublishingDetails(t *testing.T) {
	const issue = `{"severity":"error","code":"too_long","message":"Title too long","fallback_message":"Use a shorter title","parameters":{"limit":60,"position":1},"provider":"youtube","profile":"long_video","output_profile":"youtube_video","segment_id":"s","scope":"media_item","scope_id":"a","media_id":"m","field":"title"}`
	const validation = `{"valid":false,"issues":[` + issue + `]}`
	const request = `{"account_ids":["a"],"creation_preset":"video","segments":[{"id":"s","content":"Hello","media":[{"media_id":"m"}]}],"account_settings":{"a":{"privacy_status":"private"}}}`
	const resolved = `{"accounts":[{"account_id":"a","compatible":false,"issues":[` + issue + `],"available_formats":[{"output_profile":"youtube_video"}],"dynamic_options":{"youtube_playlists":[{"value":"12","label":"A & B"}]}}]}`
	file := filepath.Join(t.TempDir(), "post.json")
	if err := os.WriteFile(file, []byte(request), 0600); err != nil {
		t.Fatal(err)
	}
	const options = `{"options":[{"value":"12","label":"A & B"}],"next_cursor":"next+"}`
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/workspaces":
			_, _ = w.Write([]byte(`[{"id":"w","name":"Production"}]`))
		case "/api/v1/accounts":
			if r.URL.Query().Get("workspace_id") != "w" {
				t.Errorf("missing workspace: %s", r.URL)
			}
			_, _ = w.Write([]byte(`[{"id":"a","slug":"main","platform":"youtube","is_active":true}]`))
		case "/api/v1/accounts/a/publishing-options/youtube_playlists":
			if r.Method != "GET" || r.URL.RawQuery != "context=video&cursor=a%2Bb&limit=3&locale=pt-PT&region=PT&search=A+%26+B" {
				t.Errorf("unexpected option request %s %s", r.Method, r.URL)
			}
			_, _ = w.Write([]byte(options))
		case "/api/v1/capabilities/resolve":
			var body, expected any
			if err := json.Unmarshal([]byte(request), &expected); err != nil {
				t.Error(err)
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
			}
			if r.Method != "POST" || !reflect.DeepEqual(body, expected) {
				t.Errorf("unexpected resolve request %s %v", r.Method, body)
			}
			_, _ = w.Write([]byte(resolved))
		case "/api/v1/publications/p/validate":
			if r.Method != "POST" {
				t.Errorf("unexpected validate method %s", r.Method)
			}
			_, _ = w.Write([]byte(validation))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	t.Run("validation guidance", func(t *testing.T) {
		out, err := executeRootCaptureStdout(t, "--instance", srv.URL, "--token", "op_cli_test", "post", "validate", "p")
		if err != nil || !strings.Contains(out, "Use a shorter title") || !strings.Contains(out, "youtube") {
			t.Fatalf("expected the server's fallback and provider, got %q (%v)", out, err)
		}
	})
	t.Run("outside workspace", func(t *testing.T) {
		otherFile := filepath.Join(t.TempDir(), "other.json")
		if err := os.WriteFile(otherFile, []byte(`{"account_ids":["other"],"segments":[{"id":"s","content":"Hello"}]}`), 0600); err != nil {
			t.Fatal(err)
		}
		_, err := executeRootCaptureStdout(t, "--instance", srv.URL, "--token", "op_cli_test", "--workspace", "w", "provider", "resolve", "--file", otherFile)
		if err == nil || !strings.Contains(err.Error(), "not in the active workspace") {
			t.Fatalf("expected workspace mismatch, got %v", err)
		}
	})
	for _, tc := range []struct {
		name, want string
		args       []string
	}{
		{"resolve", resolved, []string{"provider", "resolve", "--file", file}},
		{"validation", validation, []string{"post", "validate", "p"}},
		{"options", options, []string{"account", "publishing-options", "main", "youtube_playlists", "--search", "A & B", "--locale", "pt-PT", "--region", "PT", "--cursor", "a+b", "--context", "video", "--limit", "3"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			out, err := executeRootCaptureStdout(t, append([]string{"--instance", srv.URL, "--token", "op_cli_test", "--workspace", "Production", "--json"}, tc.args...)...)
			if err != nil {
				t.Fatal(err)
			}
			var want, got any
			if err := json.Unmarshal([]byte(tc.want), &want); err != nil {
				t.Fatal(err)
			}
			if err := json.Unmarshal([]byte(out), &got); err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(got, want) {
				t.Errorf("got %s, want %s", out, tc.want)
			}
		})
	}
}
