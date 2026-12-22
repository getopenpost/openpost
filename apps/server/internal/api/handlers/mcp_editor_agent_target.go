package handlers

import (
	"context"
	"fmt"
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

	sessions, err := relay.ListForUser(ctx, userID)
	if err != nil {
		return &mcpError{Code: -32603, Message: "could not list editor sessions"}
	}
	matching := make([]editoragent.Session, 0, len(sessions))
	for _, session := range sessions {
		if (workspaceID != "" && session.WorkspaceID != workspaceID) || (sessionID != "" && session.ID != sessionID) ||
			!editorAgentKindCompatible(operation, session.EditorKind) ||
			h.ensureWorkspaceLevel(ctx, userID, session.WorkspaceID, workspaceaccess.LevelRead) != nil {
			continue
		}
		matching = append(matching, session)
	}
	if len(matching) == 0 {
		if workspaceID != "" && !needsSession {
			return nil
		}
		return &mcpError{Code: -32602, Message: "no open editor found; ask the user to open the project in the OpenPost editor and keep that browser tab open"}
	}
	if !needsSession {
		if sameEditorWorkspace(matching) {
			args["workspace_id"] = matching[0].WorkspaceID
			return nil
		}
		return &mcpError{Code: -32602, Message: "editors are open in several Workspaces; pass workspace_id"}
	}
	if len(matching) > 1 {
		choices := make([]string, 0, len(matching))
		for _, session := range matching {
			choices = append(choices, fmt.Sprintf("%s (%s, %s)", session.ID, session.ProjectName, session.EditorKind))
		}
		return &mcpError{Code: -32602, Message: "several editors are open; pass session_id: " + strings.Join(choices, ", ")}
	}
	args["workspace_id"] = matching[0].WorkspaceID
	args["session_id"] = matching[0].ID
	if needsProject {
		args["project_id"] = matching[0].ProjectID
	}
	return nil
}

func sameEditorWorkspace(sessions []editoragent.Session) bool {
	return !slices.ContainsFunc(sessions, func(session editoragent.Session) bool {
		return session.WorkspaceID != sessions[0].WorkspaceID
	})
}
