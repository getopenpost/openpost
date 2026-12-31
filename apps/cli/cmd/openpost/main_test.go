package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/openpost/cli/internal/api"
	"github.com/openpost/cli/internal/commands"
)

func TestJSONProblemDetails(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/publications/p/validate" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/problem+json")
		w.WriteHeader(http.StatusUnprocessableEntity)
		_, _ = w.Write([]byte(`{"status":422,"code":"validation_failed","detail":"Check the post","errors":[{"location":"path.id","message":"Invalid ID","value":"omit-raw-input"}]}`))
	}))
	defer server.Close()
	root := commands.NewRoot("test")
	root.SetArgs([]string{"--instance", server.URL, "--token", "op_cli_test", "--json", "post", "validate", "p"})
	var stderr bytes.Buffer
	root.SetErr(&stderr)
	if runContext(t.Context(), root) == 0 {
		t.Fatal("validation failure exited successfully")
	}
	var problem struct {
		Code   string
		Status int
		Detail string
		Errors []struct{ Location, Message string }
	}
	if err := json.Unmarshal(stderr.Bytes(), &problem); err != nil {
		t.Fatalf("expected JSON on stderr: %s", stderr.String())
	}
	if problem.Status != 422 || problem.Code != "validation_failed" || problem.Detail != "Check the post" || len(problem.Errors) != 1 || problem.Errors[0].Location != "path.id" || problem.Errors[0].Message != "Invalid ID" || bytes.Contains(stderr.Bytes(), []byte("omit-raw-input")) {
		t.Fatalf("wrong problem details: %s", stderr.String())
	}
}

func TestEditorExitCodesAndJSONErrors(t *testing.T) {
	tests := []struct {
		name     string
		status   int
		body     string
		wantCode int
		wantJSON string
	}{
		{
			name:     "unauthorized returns exit 3",
			status:   http.StatusUnauthorized,
			body:     `{"error":"unauthorized"}`,
			wantCode: api.ExitAuth,
			wantJSON: "unauthorized",
		},
		{
			name:     "no open editor returns exit 4",
			status:   http.StatusOK,
			body:     `{"jsonrpc":"2.0","id":1,"error":{"code":-32602,"message":"no open editor found"}}`,
			wantCode: api.ExitNoEditor,
			wantJSON: "no_editor",
		},
		{
			name:     "stale revision returns exit 5",
			status:   http.StatusOK,
			body:     `{"jsonrpc":"2.0","id":1,"result":{"structuredContent":{"request":{"id":"r1","status":"failed","error":{"code":"stale_revision","message":"revision mismatch"}}}}}`,
			wantCode: api.ExitConflict,
			wantJSON: "stale_revision",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/mcp" {
					http.NotFound(w, r)
					return
				}
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer server.Close()

			t.Setenv("OPENPOST_CONFIG_DIR", t.TempDir())
			root := commands.NewRoot("test")
			root.SetArgs([]string{"--instance", server.URL, "--token", "op_cli_test", "--json", "editor", "status"})
			var stderr bytes.Buffer
			root.SetErr(&stderr)
			got := runContext(t.Context(), root)
			if got != tc.wantCode {
				t.Fatalf("exit code = %d, want %d (stderr=%s)", got, tc.wantCode, stderr.String())
			}
			var errObj api.CLIError
			if err := json.Unmarshal(stderr.Bytes(), &errObj); err != nil {
				t.Fatalf("expected structured JSON error on stderr: %s (%v)", stderr.String(), err)
			}
			if errObj.Code != tc.wantJSON || errObj.Exit != tc.wantCode || errObj.Hint == "" {
				t.Fatalf("unexpected CLIError JSON: %+v", errObj)
			}
		})
	}
}

func TestRunContextCancelsInFlightCommand(t *testing.T) {
	started := make(chan struct{})
	canceled := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/health" {
			http.NotFound(w, r)
			return
		}
		close(started)
		<-r.Context().Done()
		close(canceled)
	}))
	defer server.Close()

	t.Setenv("OPENPOST_CONFIG_DIR", t.TempDir())
	root := commands.NewRoot("test")
	root.SetArgs([]string{"--instance", server.URL, "instance", "health"})
	var stderr bytes.Buffer
	root.SetErr(&stderr)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	done := make(chan int, 1)
	go func() {
		done <- runContext(ctx, root)
	}()

	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for in-flight health request")
	}

	cancel()

	select {
	case code := <-done:
		if code == api.ExitOK {
			t.Fatalf("runContext returned %d after cancellation, want non-zero", code)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("runContext did not stop after context cancellation")
	}

	select {
	case <-canceled:
	case <-time.After(5 * time.Second):
		t.Fatal("server request context was not canceled")
	}
}
