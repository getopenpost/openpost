package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/services/editoragent"
	"github.com/openpost/backend/internal/services/editorpreferences"
	"github.com/openpost/backend/internal/services/entitlements"
)

type editorAssistantSequenceGenerator struct {
	responses []editorAssistantDecision
	audioSeen bool
	calls     int
}

func (g *editorAssistantSequenceGenerator) Generate(_ context.Context, request ai.GenerateRequest) (ai.GenerateResult, error) {
	for _, part := range request.Parts {
		if part.Audio != nil && part.Audio.MIMEType == "audio/wav" && len(part.Audio.Data) > 0 {
			g.audioSeen = true
		}
	}
	if request.Model != "test-model" || request.ResponseSchema == nil || g.calls >= len(g.responses) {
		return ai.GenerateResult{}, ai.ErrEmptyResponse
	}
	response, _ := json.Marshal(g.responses[g.calls])
	g.calls++
	return ai.GenerateResult{Text: string(response), Usage: ai.Usage{InputTokens: 10, OutputTokens: 5}}, nil
}

func TestHostedEditorAssistantHTTPUsesPaidToolLoopAndAccountsUsage(t *testing.T) {
	t.Parallel()
	db := workflowHandlerDB(t)
	relay := editoragent.NewRelay(db)
	session, err := relay.Register(t.Context(), "ws", "user", editoragent.RegisterInput{ProjectID: "project", EditorKind: "video"})
	if err != nil {
		t.Fatal(err)
	}
	// Stand in for the connected browser, leasing and answering the actual query.
	browserCtx, stopBrowser := context.WithCancel(t.Context())
	defer stopBrowser()
	browserResult := make(chan error, 1)
	go func() {
		ticker := time.NewTicker(10 * time.Millisecond)
		defer ticker.Stop()
		for {
			select {
			case <-browserCtx.Done():
				browserResult <- browserCtx.Err()
				return
			case <-ticker.C:
				request, leaseErr := relay.LeaseNext(browserCtx, session.ID, "user", session.Epoch, 0)
				if leaseErr != nil {
					browserResult <- leaseErr
					return
				}
				if request == nil {
					continue
				}
				if request.Operation != "preview_audio" {
					browserResult <- fmt.Errorf("browser received %q instead of preview_audio", request.Operation)
					return
				}
				browserResult <- relay.Respond(browserCtx, session.ID, "user", session.Epoch, request.ID, json.RawMessage(`{"revision":"current","audio_base64":"UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA="}`), json.RawMessage(`{}`), nil)
				return
			}
		}
	}()
	generator := &editorAssistantSequenceGenerator{responses: []editorAssistantDecision{
		{Kind: "tool", Operation: "preview_audio", ArgumentsJSON: `{"expected_revision":"current","start_frame":0,"end_frame":30}`},
		{Kind: "final", Message: "The editor is at revision current."},
	}}
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1"))
	NewEditorAgentAssistantHandler(db, workflowSession{}, entitlements.NewStaticService(entitlements.PlanSnapshot{PlanID: "paid"}), generator, "test-model", "cloud").RegisterRoutes(api)
	body, _ := json.Marshal(map[string]string{
		"workspace_id": "ws", "session_id": session.ID, "project_id": "project", "prompt": "Check the editor",
	})
	httpRequest := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/v1/editor-agent/assistant", bytes.NewReader(body))
	httpRequest.Header.Set("Authorization", "Bearer session")
	httpRequest.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	e.ServeHTTP(response, httpRequest)
	stopBrowser()
	if err := <-browserResult; err != nil {
		t.Fatalf("browser did not receive the audio query: %v; response: %s", err, response.Body.String())
	}
	if response.Code != http.StatusOK {
		t.Fatalf("assistant status = %d: %s", response.Code, response.Body.String())
	}
	result := lastEditorAssistantEvent(t, response.Body.Bytes(), "done")
	if !generator.audioSeen || generator.calls != 2 || result.Reply != "The editor is at revision current." || len(result.Steps) != 1 || string(result.Steps[0].Result) != `{"revision":"current"}` || result.InputTokens != 20 || result.OutputTokens != 10 {
		t.Fatalf("assistant did not inspect the real receipt and account for both model calls: %#v, calls=%d", result, generator.calls)
	}
	preferences := editorpreferences.NewService(db)
	personal, err := preferences.SavePreference(t.Context(), "ws", "user", editorpreferences.Preference{EditorKind: "video", Rule: "Use simple captions", SourceInstruction: "Always use simple captions", Enabled: true}, 0)
	if err != nil {
		t.Fatal(err)
	}
	removeArgs, _ := json.Marshal(map[string]any{"id": personal.ID, "project_id": "", "expected_revision": personal.Revision})
	generator.responses = []editorAssistantDecision{
		{Kind: "tool", Operation: "preferences_remove", ArgumentsJSON: string(removeArgs)},
		{Kind: "final", Message: "I forgot your personal caption rule."},
	}
	generator.calls = 0
	body, _ = json.Marshal(map[string]string{"workspace_id": "ws", "session_id": session.ID, "project_id": "project", "prompt": "Forget my personal caption rule"})
	httpRequest = httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/v1/editor-agent/assistant", bytes.NewReader(body))
	httpRequest.Header.Set("Authorization", "Bearer session")
	httpRequest.Header.Set("Content-Type", "application/json")
	response = httptest.NewRecorder()
	e.ServeHTTP(response, httpRequest)
	if response.Code != http.StatusOK {
		t.Fatalf("forget status = %d: %s", response.Code, response.Body.String())
	}
	remaining, err := preferences.Context(t.Context(), "ws", "user", "project", "video", "")
	if err != nil || len(remaining.Preferences) != 0 {
		t.Fatalf("Hosted forget did not remove the personal rule: %+v %v", remaining.Preferences, err)
	}
}

func TestHostedAssistantCanInspectCompletedEditorRequest(t *testing.T) {
	t.Parallel()
	db := workflowHandlerDB(t)
	relay := editoragent.NewRelay(db)
	session, err := relay.Register(t.Context(), "ws", "user", editoragent.RegisterInput{ProjectID: "project", EditorKind: "video"})
	if err != nil {
		t.Fatal(err)
	}
	request, err := relay.Enqueue(t.Context(), session, "user", "edit-key", "video_edit", json.RawMessage(`{}`))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := relay.LeaseNext(t.Context(), session.ID, "user", session.Epoch, 0); err != nil {
		t.Fatal(err)
	}
	if err := relay.Respond(t.Context(), session.ID, "user", session.Epoch, request.ID, json.RawMessage(`{"status":"committed"}`), json.RawMessage(`{}`), nil); err != nil {
		t.Fatal(err)
	}
	handler := &EditorAgentAssistantHandler{db: db}
	arguments, _ := json.Marshal(map[string]string{"request_id": request.ID})
	result, preview, err := handler.execute(t.Context(), "user", "ws", session.ID, "project", "editor_work_status", string(arguments), "unused")
	if err != nil || preview != nil || string(result) != `{"status":"committed"}` {
		t.Fatalf("assistant could not recover completed request: result=%s preview=%#v err=%v", result, preview, err)
	}
}

func TestEditorPreferencesKeepScopeExplicitRulesAndPinnedStyles(t *testing.T) {
	t.Parallel()
	db := workflowHandlerDB(t)
	service := editorpreferences.NewService(db)
	personal, err := service.SavePreference(t.Context(), "ws", "user", editorpreferences.Preference{EditorKind: "video", Rule: "Use simple captions", SourceInstruction: "Always use simple captions", Enabled: true}, 0)
	if err != nil {
		t.Fatal(err)
	}
	project, err := service.SavePreference(t.Context(), "ws", "user", editorpreferences.Preference{ProjectID: "project-a", EditorKind: "video", Rule: "Keep the intro", SourceInstruction: "Remember this project's intro", Enabled: true}, 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = service.SavePreference(t.Context(), "ws", "user", personal, 0); err != nil {
		t.Fatal(err)
	}
	if _, err = service.SavePreference(t.Context(), "ws", "user", personal, personal.Revision+1); err != editorpreferences.ErrConflict {
		t.Fatalf("stale preference update: %v", err)
	}
	for _, entry := range []struct {
		user, project string
		count         int
	}{{"user", "project-a", 3}, {"user", "project-b", 2}, {"other", "project-a", 1}} {
		context, err := service.Context(t.Context(), "ws", entry.user, entry.project, "video", "")
		if err != nil || len(context.Preferences) != entry.count {
			t.Fatalf("preferences leaked or disappeared for %v: %+v %v", entry, context.Preferences, err)
		}
	}
	if err = service.RemovePreference(t.Context(), "ws", "other", "", personal.ID, personal.Revision); err != editorpreferences.ErrConflict {
		t.Fatalf("another user removed private rule: %v", err)
	}
	if err = service.RemovePreference(t.Context(), "ws", "user", "project-b", project.ID, project.Revision); err != editorpreferences.ErrConflict {
		t.Fatalf("project rule removed through another project: %v", err)
	}
	style, err := service.SaveStyle(t.Context(), "ws", "user", editorpreferences.Style{Name: "My captions", EditorKind: "video", SourceInstruction: "Save my caption style", Definition: editorpreferences.StyleDefinition{Typography: editorpreferences.TextStyle{FontSize: 40, Color: "#ffffff"}}}, 0)
	if err != nil {
		t.Fatal(err)
	}
	style.Definition.Typography.FontSize = 60
	updated, err := service.SaveStyle(t.Context(), "ws", "user", style, 1)
	if err != nil || updated.Version != 2 {
		t.Fatalf("style update: %+v %v", updated, err)
	}
	pinned, err := service.Style(t.Context(), "ws", "user", style.ID, 1)
	if err != nil || pinned.Definition.Typography.FontSize != 40 {
		t.Fatalf("pinned style changed: %+v %v", pinned, err)
	}
	if _, err = service.Style(t.Context(), "ws", "other", style.ID, 0); err != editorpreferences.ErrUnavailable {
		t.Fatalf("private style leaked: %v", err)
	}
	context, err := service.Context(t.Context(), "ws", "user", "project-a", "video", "")
	if err != nil || len(context.Styles) != 6 || context.Styles[5].Version != 2 {
		t.Fatalf("style list doesn't select latest once: %+v %v", context.Styles, err)
	}
	if err = service.ArchiveStyle(t.Context(), "ws", "user", style.ID, 1, true); err != editorpreferences.ErrConflict {
		t.Fatalf("stale archive: %v", err)
	}
	if err = service.ArchiveStyle(t.Context(), "ws", "user", style.ID, 2, true); err != nil {
		t.Fatal(err)
	}
	hidden, err := service.Context(t.Context(), "ws", "user", "project-a", "video", "")
	if err != nil || len(hidden.Styles) != 5 {
		t.Fatalf("archived style remains selectable: %+v %v", hidden.Styles, err)
	}
	if pinned, err = service.Style(t.Context(), "ws", "user", style.ID, 1); err != nil || pinned.Definition.Typography.FontSize != 40 {
		t.Fatalf("archive broke pinned version: %+v %v", pinned, err)
	}
	if err = service.ArchiveStyle(t.Context(), "ws", "user", style.ID, 2, false); err != nil {
		t.Fatal(err)
	}
}

// callEditorToolAsBrowser calls a tool over JSON-RPC while standing in for the
// connected browser, which checks the leased request and answers it.
func callEditorToolAsBrowser(t *testing.T, name string, args map[string]any, result, failure string) (arguments map[string]any, reply map[string]any, content []any) {
	t.Helper()
	db := workflowHandlerDB(t)
	relay := editoragent.NewRelay(db)
	session, err := relay.Register(t.Context(), "ws", "user", editoragent.RegisterInput{ProjectID: "project", EditorKind: "video"})
	if err != nil {
		t.Fatal(err)
	}
	leased := make(chan *editoragent.Request, 1)
	go func() {
		request, leaseErr := relay.LeaseNext(t.Context(), session.ID, "user", session.Epoch, 10*time.Second)
		if leaseErr == nil && request != nil {
			leaseErr = relay.Respond(t.Context(), session.ID, "user", session.Epoch, request.ID, json.RawMessage(result), json.RawMessage(failure), nil)
		}
		if leaseErr != nil {
			request = nil
		}
		leased <- request
	}()
	args["workspace_id"], args["session_id"] = "ws", session.ID
	if rpcErr := validateMCPToolArguments(name, args); rpcErr != nil {
		t.Fatalf("%s rejected valid arguments: %s", name, rpcErr.Message)
	}
	called, rpcErr := (&MCPHandler{db: db}).callEditorAgentTool(t.Context(), "user", name, args)
	if rpcErr != nil {
		t.Fatalf("%s: %s", name, rpcErr.Message)
	}
	request := <-leased
	if request == nil || request.Operation != name {
		t.Fatalf("browser leased %+v, want %s", request, name)
	}
	if err := json.Unmarshal(request.Arguments, &arguments); err != nil {
		t.Fatal(err)
	}
	encoded, err := json.Marshal(called)
	if err != nil {
		t.Fatal(err)
	}
	var wire struct {
		Content           []any `json:"content"`
		StructuredContent struct {
			Request map[string]any `json:"request"`
		} `json:"structuredContent"`
	}
	if err := json.Unmarshal(encoded, &wire); err != nil {
		t.Fatal(err)
	}
	// The stored receipt keeps what the reply leaves out.
	stored, err := relay.GetRequest(t.Context(), request.ID, "ws", "user")
	if err != nil || stored.RequestKey == "" || len(stored.Arguments) < 10 {
		t.Fatalf("stored receipt lost its request: %+v %v", stored, err)
	}
	return arguments, wire.StructuredContent.Request, wire.Content
}

func TestEditorRepliesDoNotRepeatTheRequest(t *testing.T) {
	t.Parallel()
	_, reply, _ := callEditorToolAsBrowser(t, "video_edit", map[string]any{
		"project_id": "project", "expected_revision": "current", "request_id": "edit-1",
		"actions": []any{map[string]any{"kind": "text.add", "value": map[string]any{"text": "A long title", "frame": float64(0)}}},
	}, `{"status":"committed","changed_ids":["title"]}`, `{}`)
	if len(reply) != 3 || reply["id"] == "" || reply["status"] != "completed" {
		t.Fatalf("reply = %v, want only id, status and result", reply)
	}
	if result := reply["result"].(map[string]any); result["status"] != "committed" {
		t.Fatalf("result = %v", result)
	}

	_, failed, _ := callEditorToolAsBrowser(t, "media_library", map[string]any{}, `{}`, `{"code":"stale_revision","message":"Changed"}`)
	if len(failed) != 3 || failed["status"] != "failed" || failed["error"].(map[string]any)["code"] != "stale_revision" {
		t.Fatalf("failed reply = %v, want only id, status and error", failed)
	}
}

func TestStoryboardAndAudioToolsReachTheConnectedEditor(t *testing.T) {
	t.Parallel()
	const jpeg = "/9j/4AAQSkZJRgABAQAAAQABAAD/2w=="
	arguments, reply, content := callEditorToolAsBrowser(t, "preview_storyboard", map[string]any{
		"project_id": "project", "expected_revision": "current", "samples": float64(48),
	}, `{"frames":[10,20],"fps":30,"image_base64":"`+jpeg+`"}`, `{}`)
	if arguments["samples"] != float64(48) {
		t.Fatalf("browser arguments = %v", arguments)
	}
	if _, leaked := reply["result"].(map[string]any)["image_base64"]; leaked || len(content) != 2 || content[1].(map[string]any)["data"] != jpeg {
		t.Fatalf("storyboard image must be a content block only: %v %v", reply, content)
	}
	arguments, _, _ = callEditorToolAsBrowser(t, "media_storyboard", map[string]any{
		"media_id": "take", "times_seconds": []any{44.5, 88.3},
	}, `{"times_seconds":[44.5,88.3],"image_base64":"`+jpeg+`"}`, `{}`)
	if fmt.Sprint(arguments["times_seconds"]) != "[44.5 88.3]" {
		t.Fatalf("browser arguments = %v", arguments)
	}
	_, reply, _ = callEditorToolAsBrowser(t, "audio_analyze", map[string]any{"media_id": "take"}, `{"status":"completed","bpm":140}`, `{}`)
	if reply["result"].(map[string]any)["bpm"] != 140.0 {
		t.Fatalf("audio reply = %v", reply)
	}
	arguments, reply, content = callEditorToolAsBrowser(t, "media_parts", map[string]any{"media_id": "take", "clip_seconds": float64(40)},
		`{"status":"completed","parts":[{"part":1,"clip":[1954,1994]}],"image_base64":"`+jpeg+`"}`, `{}`)
	clip := reply["result"].(map[string]any)["parts"].([]any)[0].(map[string]any)["clip"].([]any)
	if arguments["clip_seconds"] != float64(40) || len(content) != 2 || clip[0] != 1954.0 {
		t.Fatalf("parts arguments = %v, reply = %v, content = %v", arguments, reply, content)
	}

	for name, args := range map[string]map[string]any{
		"media_storyboard":   {"workspace_id": "ws", "session_id": "s", "media_id": "take", "samples": float64(49)},
		"preview_storyboard": {"workspace_id": "ws", "session_id": "s", "project_id": "p", "expected_revision": "r", "frames": []any{1.5}},
		"audio_analyze":      {"workspace_id": "ws", "session_id": "s"},
		"media_parts":        {"workspace_id": "ws", "session_id": "s"},
	} {
		if validateMCPToolArguments(name, args) == nil {
			t.Fatalf("%s accepted %v", name, args)
		}
	}
	for _, name := range []string{"preview_storyboard", "audio_analyze", "media_parts"} {
		if editorAgentKindCompatible(name, "image") || !editorAssistantAllowedOperation("video", name) {
			t.Fatalf("%s is a Video Editor operation the Assistant can use", name)
		}
	}
	if !editorAgentProjectOperation("preview_storyboard") {
		t.Fatal("preview_storyboard renders the named project, so project_id must match")
	}
}

type editorUsageGenerator func(context.Context, ai.GenerateRequest) (ai.GenerateResult, error)

func (g editorUsageGenerator) Generate(ctx context.Context, r ai.GenerateRequest) (ai.GenerateResult, error) {
	return g(ctx, r)
}

func TestEditorExportPreflightSharesExportStartOptions(t *testing.T) {
	preflight := mcpEditorExportPreflightTool().Descriptor["inputSchema"].(map[string]any)["properties"].(map[string]any)
	start := mcpEditorExportStartTool().Descriptor["inputSchema"].(map[string]any)["properties"].(map[string]any)
	for _, option := range []string{"codec", "quality", "width", "height", "start_frame", "end_frame", "captions"} {
		if preflight[option] == nil || start[option] == nil {
			t.Fatalf("%s missing: preflight=%v start=%v", option, preflight[option] != nil, start[option] != nil)
		}
	}
	if fmt.Sprint(preflight["codec"].(map[string]any)["enum"]) != "[avc hevc vp9 av1]" {
		t.Fatalf("codec enum = %v", preflight["codec"])
	}
	if _, ok := mcpOperationByName("export_preflight"); !ok {
		t.Fatal("export_preflight is not registered")
	}
	if !editorAgentKindCompatible("export_preflight", "video") || editorAgentKindCompatible("export_preflight", "image") {
		t.Fatal("export_preflight is a Video Editor operation")
	}
	if !editorAssistantAllowedOperation("video", "export_preflight") {
		t.Fatal("the editor Assistant cannot plan exports")
	}
}

func TestEditorExportStartOffersWorkspaceMediaDestination(t *testing.T) {
	schema := mcpEditorExportStartTool().Descriptor["inputSchema"].(map[string]any)
	properties := schema["properties"].(map[string]any)
	destination, ok := properties["destination"].(map[string]any)
	if !ok {
		t.Fatalf("export_start does not accept destination: %v", properties)
	}
	if fmt.Sprint(destination["enum"]) != "[workspace_media project]" || destination["default"] != nil {
		t.Fatalf("destination = %v, want workspace_media or project with the storage deciding the default", destination)
	}
	for _, required := range schema["required"].([]string) {
		if required == "destination" {
			t.Fatal("destination must stay optional so a project on this device exports to this device")
		}
	}
}
