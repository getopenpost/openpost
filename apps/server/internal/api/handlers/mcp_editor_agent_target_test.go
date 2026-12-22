package handlers

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/editoragent"
	"github.com/uptrace/bun"
)

func openEditor(t *testing.T, relay *editoragent.Relay, workspaceID, userID, projectID, kind string) *editoragent.Session {
	t.Helper()
	session, err := relay.Register(t.Context(), workspaceID, userID, editoragent.RegisterInput{
		ProjectID: projectID, ProjectName: "Name of " + projectID, EditorKind: kind, TabID: "tab-" + projectID,
	})
	if err != nil {
		t.Fatal(err)
	}
	return session
}

func fillTarget(t *testing.T, db *bun.DB, userID, operation string, args map[string]any) *mcpError {
	t.Helper()
	if rpcErr := validateMCPToolArguments(operation, args); rpcErr != nil {
		t.Fatalf("%s requires more than its own choices: %s", operation, rpcErr.Message)
	}
	return (&MCPHandler{db: db}).fillEditorAgentTarget(t.Context(), editoragent.NewRelay(db), userID, operation, args)
}

func TestEditorToolsUseTheOnlyOpenEditor(t *testing.T) {
	t.Parallel()
	db := workflowHandlerDB(t)
	relay := editoragent.NewRelay(db)

	if rpcErr := fillTarget(t, db, "user", "timeline_inspect", map[string]any{}); rpcErr == nil || !strings.Contains(rpcErr.Message, "no open editor") {
		t.Fatalf("without an editor: %v", rpcErr)
	}

	video := openEditor(t, relay, "ws", "user", "film", "video")
	image := openEditor(t, relay, "ws", "user", "poster", "image")
	edit := map[string]any{"actions": []any{map[string]any{"kind": "timeline.assemble", "args": map[string]any{}}}}
	if rpcErr := fillTarget(t, db, "user", "video_edit", edit); rpcErr != nil {
		t.Fatal(rpcErr.Message)
	}
	if edit["workspace_id"] != "ws" || edit["session_id"] != video.ID || edit["project_id"] != "film" {
		t.Fatalf("video_edit target = %v, want the open video editor", edit)
	}
	if _, invented := edit["expected_revision"]; invented {
		t.Fatal("the editor decides the current revision, not the server")
	}

	// Both editor kinds can export, so the call has to say which one.
	rpcErr := fillTarget(t, db, "user", "export_start", map[string]any{"format": "mp4"})
	if rpcErr == nil || !strings.Contains(rpcErr.Message, video.ID) || !strings.Contains(rpcErr.Message, image.ID) || !strings.Contains(rpcErr.Message, "Name of film") {
		t.Fatalf("ambiguous export: %v", rpcErr)
	}
	named := map[string]any{"format": "mp4", "session_id": video.ID}
	if rpcErr := fillTarget(t, db, "user", "export_start", named); rpcErr != nil || named["project_id"] != "film" {
		t.Fatalf("export with a session: %v %v", named, rpcErr)
	}

	wrong := map[string]any{"project_id": "another", "actions": edit["actions"]}
	if rpcErr := fillTarget(t, db, "user", "video_edit", wrong); rpcErr != nil || wrong["project_id"] != "another" {
		t.Fatalf("a project the caller names must stay for the exact check: %v %v", wrong, rpcErr)
	}
	open := map[string]any{"project_id": "next"}
	if rpcErr := fillTarget(t, db, "user", "project_open", open); rpcErr != nil || open["project_id"] != "next" || open["session_id"] != video.ID {
		t.Fatalf("project_open target: %v %v", open, rpcErr)
	}
	if validateMCPToolArguments("project_open", map[string]any{}) == nil {
		t.Fatal("project_open must name the project to open")
	}
}

func TestEditorTargetStaysWithinTheCallersAccess(t *testing.T) {
	t.Parallel()
	db := workflowHandlerDB(t)
	relay := editoragent.NewRelay(db)
	if _, err := db.NewInsert().Model(&models.User{ID: "someone-else", Email: "someone-else@example.com", PasswordHash: "hash", CreatedAt: time.Now().UTC()}).Exec(t.Context()); err != nil {
		t.Fatal(err)
	}
	theirs := openEditor(t, relay, "ws", "someone-else", "private", "video")
	args := map[string]any{}
	if rpcErr := fillTarget(t, db, "user", "timeline_inspect", args); rpcErr == nil || args["session_id"] != nil {
		t.Fatalf("another person's editor was used: %v", args)
	}
	args = map[string]any{"session_id": theirs.ID}
	if rpcErr := fillTarget(t, db, "user", "timeline_inspect", args); rpcErr == nil || args["workspace_id"] != nil {
		t.Fatalf("another person's session was resolved: %v", args)
	}

	openEditor(t, relay, "ws", "user", "film", "video")
	scoped := contextWithMCPWorkspaceScope(t.Context(), "another-workspace")
	args = map[string]any{}
	if rpcErr := (&MCPHandler{db: db}).fillEditorAgentTarget(scoped, relay, "user", "timeline_inspect", args); rpcErr == nil || args["workspace_id"] != nil {
		t.Fatalf("a token limited to another Workspace reached this one: %v", args)
	}
}

func TestExportStatusWaitsForTheRenderToFinish(t *testing.T) {
	previous := editorExportPollInterval
	editorExportPollInterval = 10 * time.Millisecond
	t.Cleanup(func() { editorExportPollInterval = previous })
	db := workflowHandlerDB(t)
	relay := editoragent.NewRelay(db)
	session := openEditor(t, relay, "ws", "user", "film", "video")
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
	called, rpcErr := (&MCPHandler{db: db}).callEditorAgentTool(t.Context(), "user", "export_status", map[string]any{"export_id": "job", "wait_seconds": float64(30)})
	if rpcErr != nil {
		t.Fatal(rpcErr.Message)
	}
	if err := <-browser; err != nil {
		t.Fatal(err)
	}
	reply := called.(map[string]any)["structuredContent"].(map[string]any)["request"].(editorAgentReply)
	if !strings.Contains(string(reply.Result), `"completed"`) {
		t.Fatalf("reply = %s, want the finished export", reply.Result)
	}
}
