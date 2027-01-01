package handlers

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/google/uuid"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/editoragent"
	"github.com/openpost/backend/internal/services/editorpreferences"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/services/mediageneration"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

// recordedChat plays a recorded conversation: each request takes the next answer.
type recordedChat struct {
	answers []ai.ChatResult
	seen    []ai.ChatRequest
	wait    func(context.Context) error
}

func (*recordedChat) Generate(context.Context, ai.GenerateRequest) (ai.GenerateResult, error) {
	return ai.GenerateResult{}, ai.ErrEmptyResponse
}

func (r *recordedChat) Chat(ctx context.Context, request ai.ChatRequest, onText func(string)) (ai.ChatResult, error) {
	r.seen = append(r.seen, request)
	if r.wait != nil {
		if err := r.wait(ctx); err != nil {
			return ai.ChatResult{}, err
		}
	}
	if len(r.seen) > len(r.answers) {
		return ai.ChatResult{}, ai.ErrEmptyResponse
	}
	answer := r.answers[len(r.seen)-1]
	for word := range strings.SplitAfterSeq(answer.Text, " ") {
		if word != "" {
			onText(word)
		}
	}
	answer.Model, answer.Usage = request.Model, ai.Usage{InputTokens: 10, OutputTokens: 5}
	return answer, nil
}

type editorAssistantFixture struct {
	db      *bun.DB
	server  *echo.Echo
	handler *EditorAgentAssistantHandler
	session *editoragent.Session
}

func newEditorAssistantFixture(t *testing.T, chat *recordedChat) editorAssistantFixture {
	t.Helper()
	db := workflowHandlerDB(t)
	session, err := editoragent.NewRelay(db).Register(t.Context(), "ws", "user", editoragent.RegisterInput{ProjectID: "project", EditorKind: "video"})
	if err != nil {
		t.Fatal(err)
	}
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1"))
	handler := NewEditorAgentAssistantHandler(db, workflowSession{}, entitlements.NewStaticService(entitlements.PlanSnapshot{PlanID: "paid"}), chat, "test-model", "cloud")
	handler.RegisterRoutes(api)
	return editorAssistantFixture{db: db, server: e, handler: handler, session: session}
}

func (f editorAssistantFixture) body(messages []map[string]any, changes ...map[string]any) map[string]any {
	body := map[string]any{
		"workspace_id": "ws", "project_id": "project", "session_id": f.session.ID, "editor_kind": "video",
		"turn_id": uuid.NewString(), "messages": messages,
	}
	for _, change := range changes {
		for key, value := range change {
			body[key] = value
		}
	}
	return body
}

func editorAssistantHTTPRequest(t *testing.T, target string, body map[string]any) *http.Request {
	t.Helper()
	data, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequestWithContext(t.Context(), http.MethodPost, target+"/api/v1/editor-agent/assistant", bytes.NewReader(data))
	request.Header.Set("Authorization", "Bearer session")
	request.Header.Set("Content-Type", "application/json")
	return request
}

func (f editorAssistantFixture) send(t *testing.T, body map[string]any) (int, []editorAssistantEvent, string) {
	t.Helper()
	response := httptest.NewRecorder()
	f.server.ServeHTTP(response, editorAssistantHTTPRequest(t, "", body))
	if response.Code != http.StatusOK {
		return response.Code, nil, response.Body.String()
	}
	return response.Code, editorAssistantEvents(t, response.Body.Bytes()), response.Body.String()
}

// editorAssistantEvents requires a stream that begins with "started" and ends
// with its only terminal event.
func editorAssistantEvents(t *testing.T, body []byte) []editorAssistantEvent {
	t.Helper()
	var events []editorAssistantEvent
	for line := range bytes.SplitSeq(bytes.TrimSpace(body), []byte("\n")) {
		var event editorAssistantEvent
		if err := json.Unmarshal(line, &event); err != nil {
			t.Fatalf("invalid NDJSON line %q: %v", line, err)
		}
		if terminal := event.Type == "done" || event.Type == "error"; terminal != (len(line) > 0 && bytes.HasSuffix(bytes.TrimSpace(body), line)) {
			t.Fatalf("terminal event out of place: %s", body)
		}
		events = append(events, event)
	}
	if len(events) < 2 || events[0].Type != "started" {
		t.Fatalf("stream must begin with started: %s", body)
	}
	return events
}

func editorAssistantEventsOf(events []editorAssistantEvent, kind string) []editorAssistantEvent {
	var found []editorAssistantEvent
	for _, event := range events {
		if event.Type == kind {
			found = append(found, event)
		}
	}
	return found
}

func editorAssistantUsageRows(t *testing.T, db *bun.DB) int64 {
	t.Helper()
	count, err := db.NewSelect().Table("editor_ai_calls").Count(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	return count
}

func TestEditorAssistantPlaysAnEditInTheOpenEditor(t *testing.T) {
	t.Parallel()
	signature := json.RawMessage(`{"google":{"thought_signature":"abc"}}`)
	reasoning := json.RawMessage(`[{"type":"reasoning.encrypted","data":"xyz"}]`)
	chat := &recordedChat{answers: []ai.ChatResult{
		{Text: "Vou aumentar o título.", Reasoning: reasoning, ToolCalls: []ai.ChatToolCall{
			{ID: "call-1", Name: "video_edit", Arguments: `{"summary":"Título maior","actions":[{"kind":"text.style","target_id":"title","value":{"font_size":120}}]}`, Extra: signature},
		}},
		{Text: "O título está maior."},
	}}
	f := newEditorAssistantFixture(t, chat)
	conversation := append(make([]map[string]any, 0, 3), map[string]any{"role": "user", "content": "Aumenta o título"})
	body := f.body(conversation, map[string]any{"context": "Title: text, 80 px", "commands": "clip.split: Split"})

	_, events, raw := f.send(t, body)
	var words strings.Builder
	for _, event := range editorAssistantEventsOf(events, "text") {
		words.WriteString(event.Text)
	}
	message := editorAssistantEventsOf(events, "message")
	if words.String() != "Vou aumentar o título." || len(message) != 1 || len(message[0].Calls) != 1 || events[len(events)-1].Next != "tools" {
		t.Fatalf("first answer = %s", raw)
	}
	call := message[0].Calls[0]
	if call.ID != "call-1" || call.Operation != "video_edit" || !strings.Contains(string(call.Arguments), "Título maior") {
		t.Fatalf("call for the editor = %+v", call)
	}

	// The browser returns the message unchanged with what its editor said and shows.
	echoed, _ := json.Marshal(message[0].Message)
	var assistant map[string]any
	_ = json.Unmarshal(echoed, &assistant)
	picture := append([]byte{0xFF, 0xD8, 0xFF, 0xE0}, make([]byte, 32)...)
	body["messages"] = append(conversation, assistant, map[string]any{"role": "tool", "tool_call_id": "call-1", "content": `{"status":"committed"}`, "images": [][]byte{picture}})
	_, events, raw = f.send(t, body)
	if done := events[len(events)-1]; done.Next != "answer" || done.InputTokens != 10 || done.OutputTokens != 5 {
		t.Fatalf("second answer = %s", raw)
	}

	first, second := chat.seen[0], chat.seen[1]
	if first.System != second.System || !strings.Contains(first.System, "clip.split: Split") || strings.Contains(first.System, "80 px") {
		t.Fatal("the cached beginning must hold the commands, never the open project, and stay the same")
	}
	if request := first.Messages[0].Text; !strings.Contains(request, "Title: text, 80 px") || !strings.HasSuffix(request, "Aumenta o título") {
		t.Fatalf("request = %q", request)
	}
	if len(second.Messages) != 4 {
		t.Fatalf("second request has %d messages", len(second.Messages))
	}
	returned := second.Messages[1]
	require.JSONEq(t, string(reasoning), string(returned.Reasoning))
	require.JSONEq(t, string(signature), string(returned.ToolCalls[0].Extra))
	if second.Messages[2].Role != ai.ChatRoleTool || len(second.Messages[3].Parts) != 1 || second.Messages[3].Parts[0].Image.MIMEType != "image/jpeg" {
		t.Fatalf("the model did not get the result and its picture: %+v", second.Messages[2:])
	}
	if rows := editorAssistantUsageRows(t, f.db); rows != 2 {
		t.Fatalf("usage rows = %d, want one per answer", rows)
	}
}

func TestEditorAssistantRefusesWrongCallsBeforeTheEditor(t *testing.T) {
	t.Parallel()
	chat := &recordedChat{answers: []ai.ChatResult{{ToolCalls: []ai.ChatToolCall{
		{ID: "other-project", Name: "run_operation", Arguments: `{"operation":"project_open","arguments":{}}`},
		{ID: "not-json", Name: "video_edit", Arguments: `{"actions":`},
		{ID: "bad-frame", Name: "timeline_inspect", Arguments: `{"start_frame":"one"}`},
		{ID: "ask", Name: "ask", Arguments: `{"question":"Which logo?","choices":["Dark","Light"]}`},
	}}}}
	f := newEditorAssistantFixture(t, chat)
	_, events, raw := f.send(t, f.body([]map[string]any{{"role": "user", "content": "Add the logo"}}))
	refused := editorAssistantEventsOf(events, "result")
	if len(refused) != 3 {
		t.Fatalf("refused calls = %s", raw)
	}
	for _, event := range refused {
		if !event.Failed || event.Result == "" {
			t.Fatalf("a refusal needs its reason: %+v", event)
		}
	}
	calls := editorAssistantEventsOf(events, "message")[0].Calls
	if len(calls) != 1 || calls[0].Operation != "ask" {
		t.Fatalf("calls for the browser = %+v", calls)
	}
}

func TestEditorAssistantAnswersSearchAndSavedRulesItself(t *testing.T) {
	t.Parallel()
	chat := &recordedChat{}
	f := newEditorAssistantFixture(t, chat)
	preferences := editorpreferences.NewService(f.db)
	rule, err := preferences.SavePreference(t.Context(), "ws", "user", editorpreferences.Preference{EditorKind: "video", Rule: "Use simple captions", SourceInstruction: "Always use simple captions", Enabled: true}, 0)
	if err != nil {
		t.Fatal(err)
	}
	remove, _ := json.Marshal(map[string]any{"operation": "preferences_remove", "arguments": map[string]any{"id": rule.ID, "project_id": "", "expected_revision": rule.Revision}})
	chat.answers = []ai.ChatResult{{ToolCalls: []ai.ChatToolCall{
		{ID: "search", Name: "search_operations", Arguments: `{"query":"split long recording"}`},
		{ID: "forget", Name: "run_operation", Arguments: string(remove)},
	}}}
	// Without a connected editor the shipped command list still answers.
	_, events, raw := f.send(t, f.body([]map[string]any{{"role": "user", "content": "Forget my caption rule"}}, map[string]any{"session_id": ""}))
	results := editorAssistantEventsOf(events, "result")
	if len(results) != 2 || results[0].Failed || results[1].Failed || !strings.Contains(results[0].Result, `"name"`) {
		t.Fatalf("server results = %s", raw)
	}
	if !strings.Contains(chat.seen[0].Messages[0].Text, "Use simple captions") {
		t.Fatal("the saved rule did not reach the request")
	}
	left, err := preferences.Context(t.Context(), "ws", "user", "project", "video", "")
	if err != nil || len(left.Preferences) != 0 {
		t.Fatalf("the rule is still there: %+v %v", left.Preferences, err)
	}
}

func TestEditorAssistantStreamsBeforeTheAnswerIsReady(t *testing.T) {
	t.Parallel()
	release, asked := make(chan struct{}), make(chan struct{}, 1)
	chat := &recordedChat{answers: []ai.ChatResult{{Text: "All set."}}, wait: func(ctx context.Context) error {
		asked <- struct{}{}
		select {
		case <-release:
			return nil
		case <-ctx.Done():
			return ctx.Err()
		}
	}}
	f := newEditorAssistantFixture(t, chat)
	server := httptest.NewServer(f.server)
	defer server.Close()
	request := editorAssistantHTTPRequest(t, server.URL, f.body([]map[string]any{{"role": "user", "content": "Hello"}}))
	request.RequestURI = ""
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.Header.Get("Content-Type") != "application/x-ndjson" || response.Header.Get("X-Accel-Buffering") != "no" {
		t.Fatalf("stream headers: %v", response.Header)
	}
	reader := bufio.NewReader(response.Body)
	first, err := reader.ReadBytes('\n')
	if err != nil || string(bytes.TrimSpace(first)) != `{"type":"started"}` {
		t.Fatalf("first line = %s %v", first, err)
	}
	select {
	case <-asked:
	case <-time.After(10 * time.Second):
		t.Fatal("the model was never asked")
	}
	close(release)
	rest := bytes.NewBuffer(first)
	if _, err := rest.ReadFrom(reader); err != nil {
		t.Fatal(err)
	}
	if events := editorAssistantEvents(t, rest.Bytes()); events[len(events)-1].Next != "answer" {
		t.Fatalf("stream = %s", rest)
	}
}

func TestEditorAssistantStopCancelsTheModel(t *testing.T) {
	t.Parallel()
	asked, canceled := make(chan struct{}, 1), make(chan struct{}, 1)
	chat := &recordedChat{wait: func(ctx context.Context) error {
		asked <- struct{}{}
		<-ctx.Done()
		canceled <- struct{}{}
		return ctx.Err()
	}}
	f := newEditorAssistantFixture(t, chat)
	server := httptest.NewServer(f.server)
	defer server.Close()
	ctx, stop := context.WithCancel(t.Context())
	request := editorAssistantHTTPRequest(t, server.URL, f.body([]map[string]any{{"role": "user", "content": "Hello"}})).WithContext(ctx)
	request.RequestURI = ""
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	<-asked
	stop()
	select {
	case <-canceled:
	case <-time.After(10 * time.Second):
		t.Fatal("the model kept working after Stop")
	}
}

func TestEditorAssistantFailures(t *testing.T) {
	t.Parallel()
	hello := []map[string]any{{"role": "user", "content": "Hello"}}
	t.Run("a failed answer ends the stream and stays accounted", func(t *testing.T) {
		t.Parallel()
		f := newEditorAssistantFixture(t, &recordedChat{})
		_, events, raw := f.send(t, f.body(hello))
		if last := events[len(events)-1]; last.Type != "error" || last.Status != http.StatusBadGateway || last.Detail == "" {
			t.Fatalf("stream = %s", raw)
		}
		if rows := editorAssistantUsageRows(t, f.db); rows != 1 {
			t.Fatalf("usage rows = %d", rows)
		}
	})
	t.Run("no paid plan", func(t *testing.T) {
		t.Parallel()
		chat := &recordedChat{}
		f := newEditorAssistantFixture(t, chat)
		f.handler.entitlement = entitlements.NewCloudBootstrapService()
		if code, _, raw := f.send(t, f.body(hello)); code != http.StatusForbidden || len(chat.seen) != 0 {
			t.Fatalf("answer without a plan = %d %s", code, raw)
		}
	})
	t.Run("someone outside the workspace", func(t *testing.T) {
		t.Parallel()
		chat := &recordedChat{}
		f := newEditorAssistantFixture(t, chat)
		if code, _, raw := f.send(t, f.body(hello, map[string]any{"workspace_id": "elsewhere"})); code != http.StatusForbidden || len(chat.seen) != 0 {
			t.Fatalf("answer for another workspace = %d %s", code, raw)
		}
	})
	t.Run("text sent as a picture", func(t *testing.T) {
		t.Parallel()
		chat := &recordedChat{}
		f := newEditorAssistantFixture(t, chat)
		messages := []map[string]any{{"role": "user", "content": "Look", "images": [][]byte{[]byte("<svg onload=alert(1)>")}}}
		if code, _, raw := f.send(t, f.body(messages)); code != http.StatusBadRequest || len(chat.seen) != 0 {
			t.Fatalf("answer = %d %s", code, raw)
		}
	})
}

func TestEditorAssistantEndsInWords(t *testing.T) {
	t.Parallel()
	chat := &recordedChat{answers: []ai.ChatResult{{Text: "Two of the three cuts are done."}}}
	f := newEditorAssistantFixture(t, chat)
	messages := append(make([]map[string]any, 0, editorAssistantMaxSteps+1), map[string]any{"role": "user", "content": "Cut everything"})
	for range editorAssistantMaxSteps - 1 {
		messages = append(messages, map[string]any{"role": "assistant", "content": "Next"})
	}
	if _, _, raw := f.send(t, f.body(messages)); len(chat.seen) != 1 || len(chat.seen[0].Tools) != 0 {
		t.Fatalf("the last step must not offer tools: %s", raw)
	}
	messages = append(messages, map[string]any{"role": "assistant", "content": "Next"})
	if code, _, _ := f.send(t, f.body(messages)); code != http.StatusBadRequest || len(chat.seen) != 1 {
		t.Fatalf("a request past its steps = %d", code)
	}
}

func TestEditorAssistantPartsCanBeLeftOut(t *testing.T) {
	t.Parallel()
	for name, test := range map[string]struct {
		parts   editorAssistantParts
		missing string
	}{
		"facts":        {editorAssistantParts{Commands: true, Instructions: true}, "the open clip"},
		"commands":     {editorAssistantParts{Facts: true, Instructions: true}, "clip.split: Split"},
		"instructions": {editorAssistantParts{Facts: true, Commands: true}, "What good looks like"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			chat := &recordedChat{answers: []ai.ChatResult{{Text: "Done."}, {Text: "Done."}}}
			f := newEditorAssistantFixture(t, chat)
			body := f.body([]map[string]any{{"role": "user", "content": "Hello"}}, map[string]any{"context": "the open clip", "commands": "clip.split: Split"})
			f.send(t, body)
			f.handler.parts = test.parts
			body["turn_id"] = uuid.NewString()
			f.send(t, body)
			sent := func(request ai.ChatRequest) string { return request.System + request.Messages[0].Text }
			if !strings.Contains(sent(chat.seen[0]), test.missing) || strings.Contains(sent(chat.seen[1]), test.missing) {
				t.Fatalf("%q must be sent only while its part is on", test.missing)
			}
		})
	}
}

// Instructions are paid for in every request, so they stay short.
func TestEditorAssistantInstructionsStayShort(t *testing.T) {
	t.Parallel()
	for _, kind := range []string{"video", "image"} {
		system, err := editorAssistantSystem(kind, "", editorAssistantParts{Instructions: true}, editorAssistantGenerationNeedsKey)
		if err != nil {
			t.Fatal(err)
		}
		tools, _ := json.Marshal(editorAssistantTools(kind, editorAssistantGenerationNeedsKey))
		t.Logf("%s: instructions %d characters, tools %d characters", kind, len(system), len(tools))
		if len(system) > 900*4 {
			t.Fatalf("%s instructions have %d characters", kind, len(system))
		}
	}
}

func TestEditorAssistantGeneratesOnlyWithAKeyAndThePersonsYes(t *testing.T) {
	t.Parallel()
	calls := []ai.ChatToolCall{
		{ID: "models", Name: "list_generation_models", Arguments: `{"model":"sample-video"}`},
		{ID: "make", Name: "generate_media", Arguments: `{"summary":"Rain","model":"sample-video","mode":"write","prompt":"Rain","inputs":{"image":["frame:12"]},"place":{"after_item":"clip"}}`},
		{ID: "wrong", Name: "generate_media", Arguments: `{"summary":"Rain","prompt":"Rain"}`},
		{ID: "status", Name: "run_operation", Arguments: `{"operation":"get_generation","arguments":{"generation_id":"run"}}`},
	}
	chat := &recordedChat{answers: []ai.ChatResult{{Text: "Hello."}, {ToolCalls: calls}, {ToolCalls: calls}}}
	f := newEditorAssistantFixture(t, chat)
	ask := func() ([]editorAssistantCall, map[string]editorAssistantEvent) {
		_, events, raw := f.send(t, f.body([]map[string]any{{"role": "user", "content": "Add some rain"}}))
		answered := map[string]editorAssistantEvent{}
		for _, event := range editorAssistantEventsOf(events, "result") {
			answered[event.CallID] = event
		}
		messages := editorAssistantEventsOf(events, "message")
		require.Len(t, messages, 1, raw)
		return messages[0].Calls, answered
	}
	offered := func(request ai.ChatRequest) []string {
		names := make([]string, 0, len(request.Tools))
		for _, tool := range request.Tools {
			names = append(names, tool.Name)
		}
		return names
	}

	ask()
	require.NotContains(t, offered(chat.seen[0]), "generate_media")
	require.NotContains(t, chat.seen[0].System, "generation key", "an instance without the feature says nothing about it")

	provider := &generationProvider{}
	service := mediageneration.New(f.db, []mediageneration.Provider{{MediaProvider: provider, ID: "sample"}}, crypto.NewTokenEncryptor("test-encryption-key-of-32-bytes!!"), nil, nil)
	f.handler.SetMediaGeneration(service)
	forBrowser, answered := ask()
	require.NotContains(t, offered(chat.seen[1]), "generate_media")
	require.Contains(t, chat.seen[1].System, "generation key")
	require.Empty(t, forBrowser)
	for _, call := range calls {
		require.True(t, answered[call.ID].Failed, call.ID)
	}

	_, err := f.db.NewRaw("INSERT INTO media_generation_connections (workspace_id, provider, credential_encrypted, updated_at) VALUES ('ws', ?, ?, now())", "sample", []byte("sealed")).Exec(t.Context())
	require.NoError(t, err)
	forBrowser, answered = ask()
	require.Subset(t, offered(chat.seen[2]), []string{"list_generation_models", "estimate_generation", "generate_media"})
	require.Contains(t, chat.seen[2].System, "The person sees the price and decides")
	require.Contains(t, answered["models"].Result, `"length"`)
	require.NotContains(t, answered["models"].Result, "sample-image")
	require.True(t, answered["wrong"].Failed)
	require.True(t, answered["status"].Failed)
	// The paid call reaches the editor, which asks. The server never starts it.
	require.Len(t, forBrowser, 1)
	require.Equal(t, "generate_media", forBrowser[0].Operation)
	require.Contains(t, string(forBrowser[0].Arguments), `"after_item":"clip"`)
	require.Empty(t, provider.sent.Model)
}

func TestEditorAssistantImageGenerationFitsTheDesign(t *testing.T) {
	t.Parallel()
	place := map[string]string{"video": "after_item", "image": "layer_id"}
	for _, kind := range []string{"video", "image"} {
		system, err := editorAssistantSystem(kind, "", editorAssistantParts{Instructions: true}, editorAssistantGenerationOn)
		require.NoError(t, err)
		require.Less(t, len(system), 1300*4)
		for _, tool := range editorAssistantTools(kind, editorAssistantGenerationOn) {
			schema, _ := json.Marshal(tool.Parameters)
			require.NotContains(t, string(schema), "idempotency_key")
			require.NotContains(t, string(schema), "workspace_id")
			if tool.Name == "generate_media" {
				require.Contains(t, string(schema), place[kind])
				require.Contains(t, string(schema), "summary")
			}
		}
	}
}
