package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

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
	if run(root) == 0 {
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
