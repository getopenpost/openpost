package handlers

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/services/editoragent"
	"github.com/openpost/backend/internal/services/entitlements"
)

// lastEditorAssistantEvent parses an NDJSON assistant stream, requires it to
// begin with "started" and end with one terminal event of the wanted type.
func lastEditorAssistantEvent(t *testing.T, body []byte, wantType string) editorAssistantEvent {
	t.Helper()
	var events []editorAssistantEvent
	for line := range bytes.SplitSeq(bytes.TrimSpace(body), []byte("\n")) {
		var event editorAssistantEvent
		if err := json.Unmarshal(line, &event); err != nil {
			t.Fatalf("invalid NDJSON line %q: %v", line, err)
		}
		events = append(events, event)
	}
	if len(events) < 2 || events[0].Type != "started" {
		t.Fatalf("stream must begin with started: %s", body)
	}
	last := events[len(events)-1]
	if last.Type != wantType {
		t.Fatalf("terminal event = %q, want %q: %s", last.Type, wantType, body)
	}
	return last
}

func newEditorAssistantServer(t *testing.T, generator ai.Generator) (*echo.Echo, *editoragent.Session) {
	t.Helper()
	db := workflowHandlerDB(t)
	session, err := editoragent.NewRelay(db).Register(t.Context(), "ws", "user", editoragent.RegisterInput{ProjectID: "project", EditorKind: "video"})
	if err != nil {
		t.Fatal(err)
	}
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1"))
	NewEditorAgentAssistantHandler(db, workflowSession{}, entitlements.NewStaticService(entitlements.PlanSnapshot{PlanID: "paid"}), generator, "test-model", "cloud").RegisterRoutes(api)
	return e, session
}

func TestHostedEditorAssistantStreamsStartedBeforeGenerationFinishes(t *testing.T) {
	t.Parallel()
	release := make(chan struct{})
	generating := make(chan struct{}, 1)
	generator := editorUsageGenerator(func(ctx context.Context, _ ai.GenerateRequest) (ai.GenerateResult, error) {
		generating <- struct{}{}
		select {
		case <-release:
		case <-ctx.Done():
			return ai.GenerateResult{}, ctx.Err()
		}
		text, _ := json.Marshal(editorAssistantDecision{Kind: "final", Message: "All set."})
		return ai.GenerateResult{Text: string(text), Usage: ai.Usage{InputTokens: 3, OutputTokens: 2}}, nil
	})
	e, session := newEditorAssistantServer(t, generator)
	server := httptest.NewServer(e)
	defer server.Close()
	body, _ := json.Marshal(map[string]string{"workspace_id": "ws", "session_id": session.ID, "project_id": "project", "prompt": "Hello"})
	request, _ := http.NewRequestWithContext(t.Context(), http.MethodPost, server.URL+"/api/v1/editor-agent/assistant", bytes.NewReader(body))
	request.Header.Set("Authorization", "Bearer session")
	request.Header.Set("Content-Type", "application/json")
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK || response.Header.Get("Content-Type") != "application/x-ndjson" || response.Header.Get("X-Accel-Buffering") != "no" {
		t.Fatalf("stream headers: %d %v", response.StatusCode, response.Header)
	}
	reader := bufio.NewReader(response.Body)
	first, err := reader.ReadBytes('\n')
	if err != nil {
		t.Fatal(err)
	}
	if string(bytes.TrimSpace(first)) != `{"type":"started"}` {
		t.Fatalf("first line = %s", first)
	}
	select {
	case <-generating:
	case <-time.After(10 * time.Second):
		t.Fatal("generator was never called")
	}
	// The generator is still blocked, so the started line arrived before any AI result.
	close(release)
	var rest bytes.Buffer
	rest.Write(first)
	if _, err := rest.ReadFrom(reader); err != nil {
		t.Fatal(err)
	}
	done := lastEditorAssistantEvent(t, rest.Bytes(), "done")
	if done.Reply != "All set." || done.Model != "test-model" || done.InputTokens != 3 || done.OutputTokens != 2 {
		t.Fatalf("done event = %+v", done)
	}
}

func TestHostedEditorAssistantPreflightFailureIsPlainHTTPError(t *testing.T) {
	t.Parallel()
	e, _ := newEditorAssistantServer(t, editorUsageGenerator(func(context.Context, ai.GenerateRequest) (ai.GenerateResult, error) {
		t.Error("generator must not run when preflight fails")
		return ai.GenerateResult{}, ai.ErrEmptyResponse
	}))
	body, _ := json.Marshal(map[string]string{"workspace_id": "ws", "session_id": "missing", "project_id": "project", "prompt": "Hello"})
	request := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/v1/editor-agent/assistant", bytes.NewReader(body))
	request.Header.Set("Authorization", "Bearer session")
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	e.ServeHTTP(response, request)
	if response.Code != http.StatusBadRequest || bytes.Contains(response.Body.Bytes(), []byte(`"started"`)) {
		t.Fatalf("preflight = %d %s", response.Code, response.Body.String())
	}
}

func TestHostedEditorAssistantGenerationFailureIsTerminalErrorEvent(t *testing.T) {
	t.Parallel()
	e, session := newEditorAssistantServer(t, editorUsageGenerator(func(context.Context, ai.GenerateRequest) (ai.GenerateResult, error) {
		return ai.GenerateResult{}, ai.ErrEmptyResponse
	}))
	body, _ := json.Marshal(map[string]string{"workspace_id": "ws", "session_id": session.ID, "project_id": "project", "prompt": "Hello"})
	request := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/v1/editor-agent/assistant", bytes.NewReader(body))
	request.Header.Set("Authorization", "Bearer session")
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	e.ServeHTTP(response, request)
	event := lastEditorAssistantEvent(t, response.Body.Bytes(), "error")
	if response.Code != http.StatusOK || event.Status != http.StatusBadGateway || event.Detail != "Hosted editor assistant failed" {
		t.Fatalf("error event = %d %+v", response.Code, event)
	}
}
