package handlers

import (
	"context"
	"fmt"
	"net/url"
	"slices"
	"strings"

	"github.com/openpost/backend/internal/services/editoragent"
	"github.com/openpost/backend/internal/services/workspaceaccess"
)

// editorAgentTargetFields name the open editor and its state. With one editor
// open they are all implied, so no operation requires them. A caller that sends
// them keeps the exact checks: expected_revision still rejects a stale edit.
var editorAgentTargetFields = []string{"workspace_id", "session_id", "project_id", "expected_revision", "request_id"}

const editorAgentTargetNote = "Optional with one open editor."

func editorAgentTargetOptional(field string) bool {
	return slices.Contains(editorAgentTargetFields, field)
}

// describeEditorAgentTarget marks an implied field in a tool schema.
func describeEditorAgentTarget(field string, schema any) any {
	properties, ok := schema.(map[string]any)
	if !ok || !editorAgentTargetOptional(field) || properties["description"] != nil {
		return schema
	}
	described := map[string]any{"description": editorAgentTargetNote}
	for key, value := range properties {
		described[key] = value
	}
	return described
}

// editorAgentNamesOtherProject reports operations whose project_id is a choice, not the open one.
func editorAgentNamesOtherProject(operation string) bool {
	return operation == "project_create" || operation == "project_open"
}

// editorAgentNeedsSession reports operations that run in one connected editor.
func editorAgentNeedsSession(operation string, args map[string]any) bool {
	switch operation {
	case "editor_sessions", "editor_work_status", "editor_work_cancel":
		return false
	case "editor_reference":
		kind, _ := args["kind"].(string)
		return kind == "command"
	default:
		return !editorPersonalizationOperation(operation)
	}
}

// editorAgentInferredKind narrows the target editor kind from operation
// arguments when both a Video Editor and an Image Editor are open.
func editorAgentInferredKind(args map[string]any) string {
	if kind, _ := args["editor_kind"].(string); kind == "video" || kind == "image" {
		return kind
	}
	if format, _ := args["format"].(string); format != "" {
		switch strings.ToLower(format) {
		case "mp4", "mov", "webm", "mkv":
			return "video"
		case "png", "jpeg", "webp", "gif":
			return "image"
		}
		if slices.Contains(imageEditorPresetKeys(), format) {
			return "image"
		}
	}
	for _, hint := range []struct {
		kind string
		keys []string
	}{
		{"video", []string{"frame", "fps", "storage"}},
		{"image", []string{"template", "page_ids", "all_pages"}},
		{"video", []string{"item_id"}},
		{"image", []string{"page_id", "layer_id"}},
	} {
		for _, key := range hint.keys {
			if value := args[key]; value != nil && value != "" {
				return hint.kind
			}
		}
	}
	return ""
}

func filterEditorSessionsByProject(sessions []editoragent.Session, operation, projectID string) []editoragent.Session {
	if len(sessions) <= 1 || projectID == "" || editorAgentNamesOtherProject(operation) {
		return sessions
	}
	var byProject []editoragent.Session
	for _, session := range sessions {
		if session.ProjectID == projectID {
			byProject = append(byProject, session)
		}
	}
	if len(byProject) == 0 {
		return sessions
	}
	return byProject
}

// fillEditorAgentTarget adds the target of the only open editor to arguments
// that leave it out. It only considers the caller's own sessions in Workspaces
// the token can read, and asks for a session when several would fit.
func (h *MCPHandler) fillEditorAgentTarget(ctx context.Context, relay *editoragent.Relay, userID, operation string, args map[string]any) *mcpError {
	workspaceID, _ := args["workspace_id"].(string)
	sessionID, _ := args["session_id"].(string)
	projectID, _ := args["project_id"].(string)
	needsSession := editorAgentNeedsSession(operation, args)
	needsProject := projectID == "" && needsSession && editorAgentProjectOperation(operation) && !editorAgentNamesOtherProject(operation)
	if workspaceID != "" && (sessionID != "" || !needsSession) && !needsProject {
		return nil
	}

	sessions, err := h.openEditorsForFiltered(ctx, relay, userID, operation, workspaceID, sessionID, "", editorAgentInferredKind(args))
	if err != nil {
		return &mcpError{Code: -32603, Message: "could not list editor sessions"}
	}
	sessions = filterEditorSessionsByProject(sessions, operation, projectID)
	if rpcErr := editorAgentTargetProblem(sessions, needsSession, h.publicURL, operation, args); rpcErr != nil {
		return rpcErr
	}
	target := newestEditorSession(sessions)
	args["workspace_id"] = target.WorkspaceID
	if needsSession {
		args["session_id"] = target.ID
	}
	if needsProject {
		args["project_id"] = target.ProjectID
	}
	return nil
}

func (h *MCPHandler) openEditorsForFiltered(ctx context.Context, relay *editoragent.Relay, userID, operation, workspaceID, sessionID, projectID, inferredKind string) ([]editoragent.Session, error) {
	sessions, err := relay.ListForUser(ctx, userID)
	if err != nil {
		return nil, err
	}
	return slices.DeleteFunc(sessions, func(session editoragent.Session) bool {
		return (workspaceID != "" && session.WorkspaceID != workspaceID) ||
			(sessionID != "" && session.ID != sessionID) ||
			(projectID != "" && session.ProjectID != projectID) ||
			(inferredKind != "" && session.EditorKind != inferredKind) ||
			!editorAgentKindCompatible(operation, session.EditorKind) ||
			h.ensureWorkspaceLevel(ctx, userID, session.WorkspaceID, workspaceaccess.LevelRead) != nil
	}), nil
}

// editorOpenLink returns the direct URL (or path when publicURL is empty) to open
// the requested editor or project in a browser tab.
func editorOpenLink(publicURL, operation string, args map[string]any) string {
	origin := strings.TrimRight(strings.TrimSpace(publicURL), "/")
	projectID, _ := args["project_id"].(string)
	projectID = strings.TrimSpace(projectID)
	suffix := ""
	if projectID != "" {
		suffix = "/" + url.PathEscape(projectID)
	}
	kind := editorAgentInferredKind(args)
	videoOK := kind == "video" || (kind == "" && editorAgentKindCompatible(operation, "video"))
	imageOK := kind == "image" || (kind == "" && editorAgentKindCompatible(operation, "image"))
	videoURL := origin + "/video-editor" + suffix
	imageURL := origin + "/image-editor" + suffix
	switch {
	case videoOK && !imageOK:
		return videoURL
	case imageOK && !videoOK:
		return imageURL
	default:
		return videoURL + " or " + imageURL
	}
}

// editorAgentTargetProblem explains why the open editors do not name one target.
func editorAgentTargetProblem(sessions []editoragent.Session, needsSession bool, publicURL, operation string, args map[string]any) *mcpError {
	if len(sessions) == 0 {
		openLink := editorOpenLink(publicURL, operation, args)
		return &mcpError{
			Code:    -32602,
			Message: fmt.Sprintf("no open editor found; ask the user to open %s in the OpenPost editor and keep that browser tab open. If the editor asks to reconnect a folder, only they can click Reconnect", openLink),
		}
	}
	if !needsSession {
		if slices.ContainsFunc(sessions, func(session editoragent.Session) bool { return session.WorkspaceID != sessions[0].WorkspaceID }) {
			return &mcpError{Code: -32602, Message: "editors are open in several Workspaces; pass workspace_id"}
		}
		return nil
	}
	// A reloaded tab registers again while its old session is still expiring.
	if !slices.ContainsFunc(sessions, func(session editoragent.Session) bool {
		return session.WorkspaceID != sessions[0].WorkspaceID || session.ProjectID != sessions[0].ProjectID
	}) {
		return nil
	}
	choices := make([]string, 0, len(sessions))
	for _, session := range sessions {
		choices = append(choices, fmt.Sprintf("%s (%s, %s)", session.ID, session.ProjectName, session.EditorKind))
	}
	return &mcpError{Code: -32602, Message: "several editors are open; pass session_id: " + strings.Join(choices, ", ")}
}

func newestEditorSession(sessions []editoragent.Session) editoragent.Session {
	return slices.MaxFunc(sessions, func(a, b editoragent.Session) int { return a.CreatedAt.Compare(b.CreatedAt) })
}
