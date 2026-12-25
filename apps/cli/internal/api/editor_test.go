package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestCallEditorRelayPollsJoinedJobStatus(t *testing.T) {
	oldInterval := EditorPollInterval
	EditorPollInterval = 0
	t.Cleanup(func() { EditorPollInterval = oldInterval })

	var calls []string
	var pollArgs map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/mcp" {
			http.NotFound(w, r)
			return
		}
		if got := r.Header.Get("Authorization"); got != "Bearer op_cli_tok" {
			t.Errorf("Authorization = %q, want Bearer op_cli_tok", got)
		}
		if got := r.Header.Get("MCP-Protocol-Version"); got != "2025-06-18" {
			t.Errorf("MCP-Protocol-Version = %q, want 2025-06-18", got)
		}
		var req struct {
			ID     any `json:"id"`
			Method string
			Params struct {
				Name      string         `json:"name"`
				Arguments map[string]any `json:"arguments"`
			} `json:"params"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Fatalf("decode MCP request: %v", err)
		}
		calls = append(calls, req.Params.Name)
		w.Header().Set("Content-Type", "application/json")
		switch req.Params.Name {
		case MCPToolVideoEdit:
			_ = json.NewEncoder(w).Encode(map[string]any{
				"jsonrpc": "2.0",
				"id":      req.ID,
				"result": map[string]any{
					"structuredContent": map[string]any{
						"request": map[string]any{
							"id":     "req-42",
							"status": "leased",
						},
					},
				},
			})
		case MCPToolEditorJobStatus:
			pollArgs = req.Params.Arguments
			_ = json.NewEncoder(w).Encode(map[string]any{
				"jsonrpc": "2.0",
				"id":      req.ID,
				"result": map[string]any{
					"structuredContent": map[string]any{
						"request": map[string]any{
							"id":     "req-42",
							"status": "completed",
							"result": map[string]any{"status": "committed", "after_revision": "rev-2"},
						},
					},
				},
			})
		default:
			t.Fatalf("unexpected MCP tool %q", req.Params.Name)
		}
	}))
	defer srv.Close()

	client := New(srv.URL, "op_cli_tok")
	relay, err := client.CallEditorRelay(context.Background(), MCPToolVideoEdit, map[string]any{
		"workspace_id": "ws-1",
		"actions":      []map[string]any{{"kind": "clip.speed", "args": map[string]any{"rate": 1.5}}},
	})
	if err != nil {
		t.Fatalf("CallEditorRelay error: %v", err)
	}
	if len(calls) != 2 || calls[0] != MCPToolVideoEdit || calls[1] != MCPToolEditorJobStatus {
		t.Fatalf("tool calls = %v, want [video_edit editor_job_status]", calls)
	}
	if pollArgs["request_id"] != "req-42" || pollArgs["workspace_id"] != "ws-1" {
		t.Fatalf("poll args = %#v", pollArgs)
	}
	if relay.RequestID != "req-42" || !strings.Contains(string(relay.Result), "rev-2") {
		t.Fatalf("relay result = %+v", relay)
	}
}

func TestCallMCPToolErrorExitCodes(t *testing.T) {
	tests := []struct {
		name     string
		status   int
		body     string
		wantExit int
		wantCode string
	}{
		{
			name:     "unauthorized http 401",
			status:   http.StatusUnauthorized,
			body:     `{"error":"unauthorized"}`,
			wantExit: ExitAuth,
			wantCode: "unauthorized",
		},
		{
			name:     "forbidden http 403",
			status:   http.StatusForbidden,
			body:     `{"error":"insufficient_scope"}`,
			wantExit: ExitAuth,
			wantCode: "forbidden",
		},
		{
			name:     "no open editor via isError",
			status:   http.StatusOK,
			body:     `{"jsonrpc":"2.0","id":1,"result":{"isError":true,"content":[{"type":"text","text":"no open editor found"},{"type":"text","text":"{\"error\":{\"code\":\"invalid_arguments\",\"message\":\"no open editor found; ask the user to open the project\"}}"}]}}`,
			wantExit: ExitNoEditor,
			wantCode: "no_editor",
		},
		{
			name:     "multiple editors via jsonrpc error",
			status:   http.StatusOK,
			body:     `{"jsonrpc":"2.0","id":1,"error":{"code":-32602,"message":"several editors are open; pass session_id: s1 (Intro, video), s2 (Cover, image)"}}`,
			wantExit: ExitNoEditor,
			wantCode: "multiple_editors",
		},
		{
			name:     "stale revision from relay failure",
			status:   http.StatusOK,
			body:     `{"jsonrpc":"2.0","id":1,"result":{"structuredContent":{"request":{"id":"r1","status":"failed","error":{"code":"stale_revision","message":"Expected rev-1, current revision is rev-2"}}}}}`,
			wantExit: ExitConflict,
			wantCode: "stale_revision",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer srv.Close()

			client := New(srv.URL, "op_cli_tok")
			_, err := client.CallEditorRelay(context.Background(), MCPToolEditorContext, map[string]any{})
			if err == nil {
				t.Fatal("expected error, got nil")
			}
			if got := ExitCodeFor(err); got != tc.wantExit {
				t.Fatalf("ExitCodeFor = %d, want %d (err=%v)", got, tc.wantExit, err)
			}
			var cliErr *CLIError
			if !errors.As(err, &cliErr) {
				t.Fatalf("expected *CLIError, got %T", err)
			}
			if cliErr.Code != tc.wantCode {
				t.Fatalf("code = %q, want %q", cliErr.Code, tc.wantCode)
			}
			if cliErr.Hint == "" {
				t.Fatalf("expected actionable hint for %s", tc.name)
			}
		})
	}
}

func TestDownloadMediaStreamsWithBearerAndRejectsRedirect(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/media/med_1":
			if got := r.Header.Get("Authorization"); got != "Bearer op_cli_tok" {
				t.Errorf("Authorization = %q, want Bearer op_cli_tok", got)
			}
			w.Header().Set("Content-Type", "video/mp4")
			_, _ = w.Write([]byte("fake-mp4-bytes"))
		case "/media/med_redirect":
			http.Redirect(w, r, "https://example.invalid/leak", http.StatusFound)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	client := New(srv.URL, "op_cli_tok")
	var buf bytes.Buffer
	n, err := client.DownloadMedia(context.Background(), "med_1", &buf)
	if err != nil {
		t.Fatalf("DownloadMedia error: %v", err)
	}
	if n != int64(len("fake-mp4-bytes")) || buf.String() != "fake-mp4-bytes" {
		t.Fatalf("downloaded %d bytes %q", n, buf.String())
	}

	buf.Reset()
	if _, err := client.DownloadMedia(context.Background(), "med_redirect", &buf); err == nil {
		t.Fatal("expected redirect to be rejected")
	}
}
