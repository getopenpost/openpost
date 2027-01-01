package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/editoragent"
	"github.com/openpost/backend/internal/services/editorpreferences"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

func editorCaller(ctx context.Context) context.Context {
	return middleware.WithPrincipal(ctx, &middleware.Principal{UserID: "user", SessionID: "session"})
}

func openEditor(t *testing.T, relay *editoragent.Relay, userID, projectID, kind string) *editoragent.Session {
	t.Helper()
	session, err := relay.Register(t.Context(), "ws", workspaceaccess.ActorFacts{UserID: userID, SessionID: "session"}, editoragent.RegisterInput{
		ProjectID: projectID, ProjectName: "Name of " + projectID, EditorKind: kind, TabID: "tab-" + projectID,
	})
	if err != nil {
		t.Fatal(err)
	}
	return session
}

func fillTarget(t *testing.T, db *bun.DB, operation string, args map[string]any) *mcpError {
	t.Helper()
	if rpcErr := validateMCPToolArguments(operation, args); rpcErr != nil {
		t.Fatalf("%s requires more than its own choices: %s", operation, rpcErr.Message)
	}
	return (&MCPHandler{db: db}).fillEditorAgentTarget(t.Context(), editoragent.NewRelay(db), "user", operation, args)
}

func TestEditorToolsUseTheOnlyOpenEditor(t *testing.T) {
	t.Parallel()
	db := workflowHandlerDB(t)
	relay := editoragent.NewRelay(db)

	if rpcErr := fillTarget(t, db, "timeline_inspect", map[string]any{}); rpcErr == nil || !strings.Contains(rpcErr.Message, "no open editor") {
		t.Fatalf("without an editor: %v", rpcErr)
	}

	video := openEditor(t, relay, "user", "film", "video")
	image := openEditor(t, relay, "user", "poster", "image")
	edit := map[string]any{"actions": []any{map[string]any{"kind": "timeline.assemble", "args": map[string]any{}}}}
	if rpcErr := fillTarget(t, db, "video_edit", edit); rpcErr != nil {
		t.Fatal(rpcErr.Message)
	}
	if edit["workspace_id"] != "ws" || edit["session_id"] != video.ID || edit["project_id"] != "film" {
		t.Fatalf("video_edit target = %v, want the open video editor", edit)
	}
	if _, invented := edit["expected_revision"]; invented {
		t.Fatal("the editor decides the current revision, not the server")
	}

	// Format disambiguates mp4 to the open Video Editor even when an Image Editor is open too.
	mp4Export := map[string]any{"format": "mp4"}
	if rpcErr := fillTarget(t, db, "export_start", mp4Export); rpcErr != nil || mp4Export["project_id"] != "film" || mp4Export["session_id"] != video.ID {
		t.Fatalf("mp4 export target = %v %v, want open video editor", mp4Export, rpcErr)
	}
	// Passing project_id to editor_context disambiguates when both video and image editors are open.
	ctxArgs := map[string]any{"project_id": "poster"}
	if rpcErr := fillTarget(t, db, "editor_context", ctxArgs); rpcErr != nil || ctxArgs["session_id"] != image.ID {
		t.Fatalf("editor_context with project_id = %v %v, want image editor", ctxArgs, rpcErr)
	}
	// Without a distinguishing field, editor_context lists both open editors.
	rpcErr := fillTarget(t, db, "editor_context", map[string]any{})
	if rpcErr == nil || !strings.Contains(rpcErr.Message, video.ID) || !strings.Contains(rpcErr.Message, image.ID) || !strings.Contains(rpcErr.Message, "Name of film") {
		t.Fatalf("ambiguous editor_context: %v", rpcErr)
	}
	named := map[string]any{"format": "mp4", "session_id": video.ID}
	if rpcErr := fillTarget(t, db, "export_start", named); rpcErr != nil || named["project_id"] != "film" {
		t.Fatalf("export with a session: %v %v", named, rpcErr)
	}

	wrong := map[string]any{"project_id": "another", "actions": edit["actions"]}
	if rpcErr := fillTarget(t, db, "video_edit", wrong); rpcErr != nil || wrong["project_id"] != "another" {
		t.Fatalf("a project the caller names must stay for the exact check: %v %v", wrong, rpcErr)
	}
	// Both editors open projects, so the caller picks the tab unless the arguments give the kind away.
	open := map[string]any{"project_id": "next"}
	if rpcErr := fillTarget(t, db, "project_open", open); rpcErr == nil || !strings.Contains(rpcErr.Message, video.ID) || !strings.Contains(rpcErr.Message, image.ID) {
		t.Fatalf("ambiguous project_open: %v %v", open, rpcErr)
	}
	open = map[string]any{"project_id": "next", "session_id": video.ID}
	if rpcErr := fillTarget(t, db, "project_open", open); rpcErr != nil || open["project_id"] != "next" {
		t.Fatalf("project_open target: %v %v", open, rpcErr)
	}
	film := map[string]any{"name": "Teaser", "fps": 30}
	if rpcErr := fillTarget(t, db, "project_create", film); rpcErr != nil || film["session_id"] != video.ID {
		t.Fatalf("project_create for a video: %v %v", film, rpcErr)
	}
	card := map[string]any{"name": "Card", "format": "instagram-portrait"}
	if rpcErr := fillTarget(t, db, "project_create", card); rpcErr != nil || card["session_id"] != image.ID {
		t.Fatalf("project_create for a design: %v %v", card, rpcErr)
	}
	if validateMCPToolArguments("project_open", map[string]any{}) == nil {
		t.Fatal("project_open must name the project to open")
	}
}

func TestEditorToolsFollowAReloadedTab(t *testing.T) {
	t.Parallel()
	db := workflowHandlerDB(t)
	relay := editoragent.NewRelay(db)
	register := func(tab string) *editoragent.Session {
		session, err := relay.Register(t.Context(), "ws", workspaceaccess.ActorFacts{UserID: "user", SessionID: "session"}, editoragent.RegisterInput{ProjectID: "film", EditorKind: "video", TabID: tab})
		if err != nil {
			t.Fatal(err)
		}
		return session
	}
	before := register("before-reload")
	after := register("after-reload")
	if before.ID == after.ID {
		t.Fatal("the fixture needs two sessions of one project")
	}
	args := map[string]any{}
	if rpcErr := fillTarget(t, db, "timeline_inspect", args); rpcErr != nil || args["session_id"] != after.ID {
		t.Fatalf("target = %v %v, want the reloaded tab %s", args, rpcErr, after.ID)
	}
}

func TestEditorTargetStaysWithinTheCallersAccess(t *testing.T) {
	t.Parallel()
	db := workflowHandlerDB(t)
	relay := editoragent.NewRelay(db)
	if _, err := db.NewInsert().Model(&models.User{ID: "someone-else", Email: "someone-else@example.com", PasswordHash: "hash", CreatedAt: time.Now().UTC()}).Exec(t.Context()); err != nil {
		t.Fatal(err)
	}
	theirs := openEditor(t, relay, "someone-else", "private", "video")
	args := map[string]any{}
	if rpcErr := fillTarget(t, db, "timeline_inspect", args); rpcErr == nil || args["session_id"] != nil {
		t.Fatalf("another person's editor was used: %v", args)
	}
	args = map[string]any{"session_id": theirs.ID}
	if rpcErr := fillTarget(t, db, "timeline_inspect", args); rpcErr == nil || args["workspace_id"] != nil {
		t.Fatalf("another person's session was resolved: %v", args)
	}

	openEditor(t, relay, "user", "film", "video")
	scoped := contextWithMCPWorkspaceScope(t.Context(), "another-workspace")
	args = map[string]any{}
	if rpcErr := (&MCPHandler{db: db}).fillEditorAgentTarget(scoped, relay, "user", "timeline_inspect", args); rpcErr == nil || args["workspace_id"] != nil {
		t.Fatalf("a token limited to another Workspace reached this one: %v", args)
	}
}

func TestReferenceFindsACommandLookedUpAsAnAction(t *testing.T) {
	t.Parallel()
	db := workflowHandlerDB(t)
	relay := editoragent.NewRelay(db)
	handler := &MCPHandler{db: db}
	lookup := map[string]any{"kind": "action", "query": "timeline.assemble"}

	empty, rpcErr := handler.callEditorAgentTool(editorCaller(t.Context()), "user", "editor_reference", map[string]any{"workspace_id": "ws", "kind": "action", "query": "timeline.assemble"})
	if rpcErr != nil || empty.(map[string]any)["structuredContent"].(map[string]any)["total"] != 0 {
		t.Fatalf("without an editor there are no commands to list: %v %v", empty, rpcErr)
	}

	session := openEditor(t, relay, "user", "film", "video")
	pollCtx, cancelPoll := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancelPoll()
	leased := make(chan *editoragent.Request, 1)
	go func() {
		var (
			request *editoragent.Request
			err     error
		)
		for request == nil && err == nil && pollCtx.Err() == nil {
			request, err = relay.LeaseNext(pollCtx, session.ID, "user", session.Epoch, 10*time.Second)
		}
		if err == nil && request != nil {
			err = relay.Respond(t.Context(), session.ID, "user", session.Epoch, request.ID, json.RawMessage(`{"commands":[{"id":"timeline.assemble"}]}`), json.RawMessage(`{}`), nil)
		}
		if err != nil {
			request = nil
		}
		leased <- request
	}()
	found, rpcErr := handler.callEditorAgentTool(editorCaller(t.Context()), "user", "editor_reference", lookup)
	cancelPoll()
	request := <-leased
	if rpcErr != nil {
		t.Fatal(rpcErr.Message)
	}
	if request == nil || request.Operation != "editor_commands" || !strings.Contains(string(request.Arguments), "timeline.assemble") {
		t.Fatalf("the editor was asked %+v, want its commands", request)
	}
	encoded, err := json.Marshal(found)
	if err != nil || !strings.Contains(string(encoded), `"id":"timeline.assemble"`) {
		t.Fatalf("reply = %s %v", encoded, err)
	}
}

func TestLongEditorJobsAnswerWhenTheyFinish(t *testing.T) {
	for operation, args := range map[string]map[string]any{
		"export_status": {"export_id": "job", "wait_seconds": float64(30)},
		"media_parts":   {"media_id": "take"},
	} {
		t.Run(operation, func(t *testing.T) { waitForFinishedJob(t, operation, args) })
	}
}

func waitForFinishedJob(t *testing.T, operation string, args map[string]any) {
	t.Helper()
	previous := editorJobPollInterval
	editorJobPollInterval = 10 * time.Millisecond
	t.Cleanup(func() { editorJobPollInterval = previous })
	db := workflowHandlerDB(t)
	relay := editoragent.NewRelay(db)
	session := openEditor(t, relay, "user", "film", "video")
	answers := []string{`{"status":"running","progress":0.4}`, `{"status":"running","progress":0.9}`, `{"status":"completed","progress":1}`}
	browser := make(chan error, 1)
	go func() {
		for _, answer := range answers {
			request, err := relay.LeaseNext(t.Context(), session.ID, "user", session.Epoch, 10*time.Second)
			if err != nil || request == nil {
				browser <- err
				return
			}
			if strings.Contains(string(request.Arguments), "wait_seconds") {
				t.Errorf("the browser received the server's wait: %s", request.Arguments)
			}
			if err := relay.Respond(t.Context(), session.ID, "user", session.Epoch, request.ID, json.RawMessage(answer), json.RawMessage(`{}`), nil); err != nil {
				browser <- err
				return
			}
		}
		browser <- nil
	}()
	called, rpcErr := (&MCPHandler{db: db}).callEditorAgentTool(editorCaller(t.Context()), "user", operation, args)
	if rpcErr != nil {
		t.Fatal(rpcErr.Message)
	}
	if err := <-browser; err != nil {
		t.Fatal(err)
	}
	reply := called.(map[string]any)["structuredContent"].(map[string]any)["request"].(editorAgentReply)
	if !strings.Contains(string(reply.Result), `"completed"`) {
		t.Fatalf("reply = %s, want the finished job", reply.Result)
	}
}

// browserStep is what a stand-in browser expects next and how it answers.
type browserStep struct{ operation, answer string }

// callWithBrowser calls a tool while a stand-in browser answers the steps in order.
func callWithBrowser(ctx context.Context, t *testing.T, operation string, args map[string]any, steps ...browserStep) (result map[string]any, asked []string) {
	t.Helper()
	return callDatabaseWithBrowser(ctx, t, workflowHandlerDB(t), operation, args, steps...)
}

func callDatabaseWithBrowser(ctx context.Context, t *testing.T, db *bun.DB, operation string, args map[string]any, steps ...browserStep) (result map[string]any, asked []string) {
	t.Helper()
	relay := editoragent.NewRelay(db)
	session := openEditor(t, relay, "user", "film", "video")
	browser := make(chan error, 1)
	go func() {
		for _, step := range steps {
			request, err := relay.LeaseNext(t.Context(), session.ID, "user", session.Epoch, 10*time.Second)
			if err != nil || request == nil {
				browser <- fmt.Errorf("waiting for %s: %v", step.operation, err)
				return
			}
			if request.Operation != step.operation {
				browser <- fmt.Errorf("browser was asked for %s, want %s", request.Operation, step.operation)
				return
			}
			asked = append(asked, string(request.Arguments))
			if err := relay.Respond(t.Context(), session.ID, "user", session.Epoch, request.ID, json.RawMessage(step.answer), json.RawMessage(`{}`), nil); err != nil {
				browser <- err
				return
			}
		}
		browser <- nil
	}()
	called, rpcErr := (&MCPHandler{db: db}).callEditorAgentTool(editorCaller(ctx), "user", operation, args)
	if rpcErr != nil {
		t.Fatal(rpcErr.Message)
	}
	if err := <-browser; err != nil {
		t.Fatal(err)
	}
	return editorReplyResult(called.(map[string]any)), asked
}

func TestEditorContextHoldsTheSavedRules(t *testing.T) {
	t.Parallel()
	saved := func(t *testing.T, db *bun.DB) {
		for rule, enabled := range map[string]bool{"Prices in green.": true, "An old rule.": false} {
			preference := editorpreferences.Preference{EditorKind: "video", Rule: rule, SourceInstruction: rule, Enabled: enabled}
			if _, err := editorpreferences.NewService(db).SavePreference(t.Context(), "ws", "user", preference, 0); err != nil {
				t.Fatal(err)
			}
		}
	}
	answer := browserStep{"editor_context", `{"project_id":"film","editor_kind":"video"}`}
	db := workflowHandlerDB(t)
	if result, _ := callDatabaseWithBrowser(t.Context(), t, db, "editor_context", map[string]any{}, answer); result["rules"] != nil {
		t.Fatalf("result = %v, want no rules yet", result)
	}
	saved(t, db)
	result, _ := callDatabaseWithBrowser(t.Context(), t, db, "editor_context", map[string]any{}, answer)
	if rules, _ := json.Marshal(result["rules"]); string(rules) != `["Prices in green."]` || result["project_id"] != "film" {
		t.Fatalf("result = %v, want the rule that is on", result)
	}
}

func fromCLI(t *testing.T) context.Context {
	t.Helper()
	return context.WithValue(t.Context(), mcpOpenPostCLIContextKey{}, true)
}

func TestExportStartReturnsTheFileOfAShortExport(t *testing.T) {
	t.Parallel()
	running := browserStep{"export_start", `{"status":"running","export_id":"job"}`}
	result, asked := callWithBrowser(t.Context(), t, "export_start", map[string]any{"format": "mp4"},
		running, browserStep{"export_status", `{"status":"completed","saved_path":"exports/film.mp4"}`})
	if result["saved_path"] != "exports/film.mp4" || !strings.Contains(asked[1], `"export_id": "job"`) && !strings.Contains(asked[1], `"export_id":"job"`) {
		t.Fatalf("result = %v after asking %v", result, asked)
	}
	// The CLI draws its own progress, so it needs the first answer at once.
	if result, _ = callWithBrowser(fromCLI(t), t, "export_start", map[string]any{"format": "mp4"}, running); result["status"] != "running" {
		t.Fatalf("CLI result = %v, want the running job", result)
	}
}

func TestAnEditThatAsksForReviewReturnsTheAnswer(t *testing.T) {
	t.Parallel()
	ask := func() map[string]any {
		return map[string]any{"actions": []any{map[string]any{"kind": "review.request", "args": map[string]any{"stage": "cut"}}}}
	}
	result, _ := callWithBrowser(t.Context(), t, "video_edit", ask(),
		browserStep{"video_edit", `{"status":"committed","results":[{"stage":"cut"}]}`},
		browserStep{"review_inspect", `{"status":"waiting"}`},
		browserStep{"review_inspect", `{"status":"approved","next_step":"Place the stills."}`})
	review, _ := result["review"].(map[string]any)
	if result["status"] != "committed" || review["status"] != "approved" {
		t.Fatalf("result = %v, want the edit with the answer", result)
	}
	// Nothing was asked when the edit stopped before it.
	stopped, _ := callWithBrowser(t.Context(), t, "video_edit", ask(), browserStep{"video_edit", `{"status":"stopped"}`})
	if _, asked := stopped["review"]; asked {
		t.Fatalf("result = %v, want no review", stopped)
	}
}

func TestOnlyTheCLIReadsWholeCommandSchemas(t *testing.T) {
	t.Parallel()
	lookUp := func(ctx context.Context, args map[string]any) string {
		args["kind"] = "command"
		_, asked := callWithBrowser(ctx, t, "editor_reference", args, browserStep{"editor_commands", `{"commands":[]}`})
		return asked[0]
	}
	if asked := lookUp(t.Context(), map[string]any{}); strings.Contains(asked, "detail") {
		t.Fatalf("an agent asked for %s", asked)
	}
	if asked := lookUp(t.Context(), map[string]any{"detail": "full"}); !strings.Contains(asked, "full") {
		t.Fatalf("detail was lost: %s", asked)
	}
	if asked := lookUp(fromCLI(t), map[string]any{}); !strings.Contains(asked, "full") {
		t.Fatalf("the CLI asked for %s", asked)
	}
}

func TestNoOpenEditorErrorIncludesDirectLink(t *testing.T) {
	t.Parallel()
	db := workflowHandlerDB(t)
	relay := editoragent.NewRelay(db)
	handler := &MCPHandler{db: db}
	handler.SetPublicURL("https://app.openpost.test/")

	rpcErr := handler.fillEditorAgentTarget(t.Context(), relay, "user", "timeline_inspect", map[string]any{"project_id": "proj-123"})
	if rpcErr == nil || !strings.Contains(rpcErr.Message, "no open editor found") || !strings.Contains(rpcErr.Message, "https://app.openpost.test/video-editor/proj-123") {
		t.Fatalf("video project error = %v", rpcErr)
	}

	rpcErr = handler.fillEditorAgentTarget(t.Context(), relay, "user", "timeline_inspect", map[string]any{})
	if rpcErr == nil || !strings.Contains(rpcErr.Message, "https://app.openpost.test/video-editor") {
		t.Fatalf("video editor error = %v", rpcErr)
	}

	rpcErr = handler.fillEditorAgentTarget(t.Context(), relay, "user", "image_inspect", map[string]any{"project_id": "img-9"})
	if rpcErr == nil || !strings.Contains(rpcErr.Message, "https://app.openpost.test/image-editor/img-9") {
		t.Fatalf("image project error = %v", rpcErr)
	}

	rpcErr = handler.fillEditorAgentTarget(t.Context(), relay, "user", "editor_context", map[string]any{})
	if rpcErr == nil || !strings.Contains(rpcErr.Message, "https://app.openpost.test/video-editor") || !strings.Contains(rpcErr.Message, "https://app.openpost.test/image-editor") {
		t.Fatalf("ambiguous editor error = %v", rpcErr)
	}

	// Without a publicURL configured, fall back to a relative route path.
	relative := (&MCPHandler{db: db}).fillEditorAgentTarget(t.Context(), relay, "user", "timeline_inspect", map[string]any{"project_id": "proj-123"})
	if relative == nil || !strings.Contains(relative.Message, "/video-editor/proj-123") {
		t.Fatalf("relative error = %v", relative)
	}
}
