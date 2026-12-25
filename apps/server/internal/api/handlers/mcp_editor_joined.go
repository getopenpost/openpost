package handlers

import (
	"maps"
	"strings"
)

// Joined editor tools consolidate closely related operations that share the
// same safety level (read-only vs state-changing). Every replaced tool name
// stays callable as an unlisted alias with its original schema and behavior.

func mcpMediaAnalysisTool() mcpOperationDefinition {
	fields := editorAgentSessionField()
	fields["action"] = map[string]any{
		"type":        "string",
		"enum":        []string{"start", "cancel"},
		"description": "start begins local source transcription; cancel stops a running job.",
	}
	fields["project_id"] = map[string]any{"type": "string", "minLength": 1}
	fields["expected_revision"] = map[string]any{"type": "string", "minLength": 1}
	fields["media_id"] = map[string]any{"type": "string", "minLength": 1}
	return editorAgentTool("media_analysis", "Start or cancel source transcription",
		"Start or cancel the connected Video Editor's local source-transcription job for an audio or video asset. Poll media_analysis_status for progress. Completed transcript data remains available after cancel.",
		mcpOperationExecute, fields, "action", "media_id")
}

func mcpSceneAnalysisTool() mcpOperationDefinition {
	fields := editorAgentSessionField()
	fields["action"] = map[string]any{
		"type":        "string",
		"enum":        []string{"start", "cancel"},
		"description": "start begins local scene detection and captioning; cancel stops a running job.",
	}
	fields["project_id"] = map[string]any{"type": "string", "minLength": 1}
	fields["expected_revision"] = map[string]any{"type": "string", "minLength": 1}
	fields["request_id"] = map[string]any{"type": "string", "minLength": 1, "maxLength": 160}
	fields["media_id"] = map[string]any{"type": "string", "minLength": 1}
	return editorAgentTool("scene_analysis", "Start or cancel visual scene analysis",
		"Start or cancel the connected Video Editor's local scene detection and captioning job for a source asset. Poll scene_analysis_status for progress. Persisted scenes remain available after cancel.",
		mcpOperationExecute, fields, "action", "media_id")
}

func mcpEditorHistoryTool() mcpOperationDefinition {
	return editorAgentTool("editor_history", "Undo or redo latest agent edit",
		"Undo or redo the latest agent-authored history entry only when its revision still matches the open project's head. Rejects later human work instead of reverting it.",
		mcpOperationExecute, map[string]any{
			"action": map[string]any{
				"type":        "string",
				"enum":        []string{"undo", "redo"},
				"description": "Whether to undo or redo the latest agent change.",
			},
			"session_id":        map[string]any{"type": "string", "minLength": 1},
			"project_id":        map[string]any{"type": "string", "minLength": 1},
			"expected_revision": map[string]any{"type": "string", "minLength": 1},
			"request_id":        map[string]any{"type": "string", "minLength": 1, "maxLength": 160},
		}, "action")
}

func mcpEditorJobStatusTool() mcpOperationDefinition {
	fields := editorAgentSessionField()
	fields["project_id"] = map[string]any{"type": "string", "minLength": 1}
	fields["request_id"] = map[string]any{"type": "string", "minLength": 1, "description": "Relay request ID to check. Provide request_id or export_id."}
	fields["export_id"] = map[string]any{"type": "string", "minLength": 1, "description": "Export job ID to check. Provide export_id or request_id."}
	fields["wait_seconds"] = map[string]any{"type": "integer", "minimum": 0, "maximum": editorExportMaxWaitSeconds, "default": 0, "description": "For export_id, wait up to 50 seconds for completion before replying."}
	return editorAgentTool("editor_job_status", "Editor request or export status",
		"Read the status, progress, or saved result of a pending editor request (request_id) or browser export job (export_id).",
		mcpOperationQuery, fields)
}

func mcpEditorJobCancelTool() mcpOperationDefinition {
	fields := editorAgentSessionField()
	fields["project_id"] = map[string]any{"type": "string", "minLength": 1}
	fields["request_id"] = map[string]any{"type": "string", "minLength": 1, "description": "Relay request ID to cancel. Provide request_id or export_id."}
	fields["export_id"] = map[string]any{"type": "string", "minLength": 1, "description": "Export job ID to abort. Provide export_id or request_id."}
	return editorAgentTool("editor_job_cancel", "Cancel editor request or export",
		"Cancel queued or running editor work (request_id) or abort a browser export (export_id). Completed edits and artifacts remain intact.",
		mcpOperationExecute, fields)
}

func mcpLibraryReadTool() mcpOperationDefinition {
	fields := editorAgentSessionField()
	fields["action"] = map[string]any{
		"type":        "string",
		"enum":        []string{"search", "inspect"},
		"description": "search lists matching library and brand-kit entries; inspect loads one entry's full recipe, slots, and dependencies.",
	}
	fields["query"] = map[string]any{"type": "string", "maxLength": 200, "description": "For search: every word must appear in name, collection, kind, or id."}
	fields["kind"] = map[string]any{"type": "string", "minLength": 1, "maxLength": 40, "description": "For search: recipe kind such as text, effect, transition, selection, or timer."}
	fields["favorites_only"] = map[string]any{"type": "boolean"}
	fields["offset"] = map[string]any{"type": "integer", "minimum": 0}
	fields["limit"] = map[string]any{"type": "integer", "minimum": 1, "maximum": 100}
	fields["entry_id"] = map[string]any{"type": "string", "minLength": 1, "description": "Required for inspect."}
	return editorAgentTool("library_read", "Search or inspect editor library",
		"Search the connected editor's libraries and brand kit, or inspect one entry's recipe, version, text slots, and dependencies before applying.",
		mcpOperationQuery, fields, "action")
}

func mcpLibraryManageTool() mcpOperationDefinition {
	fields := editorAgentSessionField()
	fields["action"] = map[string]any{
		"type":        "string",
		"enum":        []string{"apply", "save"},
		"description": "apply inserts an inspected entry at its exact version; save stores a selection or document on explicit user request.",
	}
	fields["project_id"] = map[string]any{"type": "string", "minLength": 1}
	fields["expected_revision"] = map[string]any{"type": "string", "minLength": 1}
	fields["request_id"] = map[string]any{"type": "string", "minLength": 1, "maxLength": 160}
	fields["target_ids"] = map[string]any{"type": "array", "maxItems": 20, "uniqueItems": true, "items": map[string]any{"type": "string", "minLength": 1}}
	fields["entry_id"] = map[string]any{"type": "string", "minLength": 1, "description": "Required for apply."}
	fields["version"] = map[string]any{"type": "string", "minLength": 1, "description": "Required for apply: inspected content version."}
	fields["frame"] = map[string]any{"type": "integer", "minimum": 0}
	fields["track_id"] = map[string]any{"type": "string", "minLength": 1}
	fields["fills"] = map[string]any{"type": "object", "maxProperties": 20, "additionalProperties": map[string]any{"type": "string", "maxLength": 2000}}
	fields["name"] = map[string]any{"type": "string", "minLength": 1, "maxLength": 100, "description": "Required for save."}
	fields["slots"] = map[string]any{
		"type": "array", "maxItems": 20,
		"description": "Optional for save: explicit replaceable text slots ({name, target_id, max_characters}).",
		"items": map[string]any{
			"type": "object", "additionalProperties": false,
			"properties": map[string]any{
				"name":           map[string]any{"type": "string", "minLength": 1, "maxLength": 100},
				"target_id":      map[string]any{"type": "string", "minLength": 1},
				"max_characters": map[string]any{"type": "integer", "minimum": 1, "maximum": 2000},
			},
			"required": []string{"name", "target_id", "max_characters"},
		},
	}
	return editorAgentTool("library_manage", "Apply or save library entry",
		"Apply an inspected library entry as an independent undoable edit, or save a selection or image document to the library at the user's explicit request.",
		mcpOperationExecute, fields, "action")
}

func mcpStyleReadTool() mcpOperationDefinition {
	fields := map[string]any{
		"action": map[string]any{
			"type":        "string",
			"enum":        []string{"list", "inspect", "capture"},
			"description": "list returns saved styles and context; inspect reads one immutable style version; capture reads observed typography and palette from the open editor.",
		},
		"project_id":  map[string]any{"type": "string"},
		"session_id":  map[string]any{"type": "string", "minLength": 1, "description": "Optional with one open editor (for capture)."},
		"editor_kind": map[string]any{"type": "string", "enum": []string{"video", "image"}, "description": "Required for list."},
		"context":     map[string]any{"type": "string", "maxLength": 100},
		"id":          map[string]any{"type": "string", "minLength": 1, "description": "Required for inspect."},
		"version":     map[string]any{"type": "integer", "minimum": 0, "description": "For inspect: 0 selects latest."},
	}
	return editorAgentTool("style_read", "List, inspect, or capture editor styles",
		"Read saved editor styles (list), inspect one immutable style version (inspect), or capture authored typography and palette from the open project without changing it (capture).",
		mcpOperationQuery, fields, "action")
}

func mcpStyleManageTool() mcpOperationDefinition {
	fields := map[string]any{
		"action": map[string]any{
			"type":        "string",
			"enum":        []string{"save", "archive", "preview"},
			"description": "save stores a style version on explicit user request; archive hides or restores a saved style; preview renders proposed typography on a copy.",
		},
		"project_id":        map[string]any{"type": "string"},
		"session_id":        map[string]any{"type": "string", "minLength": 1},
		"expected_revision": map[string]any{"type": "string", "minLength": 1},
		"request_id":        map[string]any{"type": "string", "minLength": 1, "maxLength": 160},
		"id":                map[string]any{"type": "string", "minLength": 1, "description": "Required for archive."},
		"expected_version":  map[string]any{"type": "integer", "minimum": 0, "description": "Required for save (0 creates) and archive (>=1)."},
		"archived":          map[string]any{"type": "boolean", "description": "Required for archive."},
		"style":             map[string]any{"type": "object", "additionalProperties": true, "description": "Required for save: style object (name, editor_kind, source_instruction, definition)."},
		"definition":        map[string]any{"type": "object", "additionalProperties": true, "description": "Required for preview: style definition (typography, caption, palette)."},
		"target_ids":        map[string]any{"type": "array", "maxItems": 20, "uniqueItems": true, "items": map[string]any{"type": "string", "minLength": 1}},
		"frame":             map[string]any{"type": "integer", "minimum": 0, "description": "Optional video frame for preview."},
	}
	return editorAgentTool("style_manage", "Save, archive, or preview editor styles",
		"Save a new or updated immutable style version, archive or restore a saved style, or preview proposed typography on a separate copy without mutating the live project.",
		mcpOperationExecute, fields, "action")
}

func mcpPreferencesManageTool() mcpOperationDefinition {
	fields := map[string]any{
		"action": map[string]any{
			"type":        "string",
			"enum":        []string{"set", "remove"},
			"description": "set saves or updates an explicit editing rule; remove forgets a rule by ID and revision.",
		},
		"project_id":        map[string]any{"type": "string"},
		"id":                map[string]any{"type": "string", "minLength": 1, "description": "Required for remove."},
		"expected_revision": map[string]any{"type": "integer", "minimum": 0, "description": "Required. 0 creates on set; updates and remove require the inspected revision."},
		"preference":        map[string]any{"type": "object", "additionalProperties": true, "description": "Required for set: preference object (editor_kind, rule, source_instruction, enabled, optional project_id/id)."},
	}
	return editorAgentTool("preferences_manage", "Save or remove editing preferences",
		"Save, update, or remove explicit personal or shared project editing rules at the user's explicit request.",
		mcpOperationExecute, fields, "action", "expected_revision")
}

// mcpJoinedToolAliases maps each unlisted legacy tool name to its canonical
// joined operation so old names stay callable with identical behavior.
var mcpJoinedToolAliases = map[string]string{
	"media_analyze":         "media_analysis",
	"media_analysis_cancel": "media_analysis",
	"scene_analyze":         "scene_analysis",
	"scene_analysis_cancel": "scene_analysis",
	"editor_history_undo":   "editor_history",
	"editor_history_redo":   "editor_history",
	"editor_work_status":    "editor_job_status",
	"export_status":         "editor_job_status",
	"editor_work_cancel":    "editor_job_cancel",
	"export_cancel":         "editor_job_cancel",
	"library_search":        "library_read",
	"library_inspect":       "library_read",
	"library_apply":         "library_manage",
	"library_save":          "library_manage",
	"style_list":            "style_read",
	"style_inspect":         "style_read",
	"style_capture":         "style_read",
	"style_save":            "style_manage",
	"style_archive":         "style_manage",
	"style_preview":         "style_manage",
	"preferences_set":       "preferences_manage",
	"preferences_remove":    "preferences_manage",
}

// mcpUnlistedAliasCatalog returns the original definitions for replaced tools
// so direct calls, query_operation, and execute_operation keep working with
// their original argument validation and safety enforcement.
func mcpUnlistedAliasCatalog() []mcpOperationDefinition {
	aliases := []mcpOperationDefinition{
		mcpMediaAnalyzeTool(),
		mcpMediaAnalysisCancelTool(),
		mcpSceneAnalyzeTool(),
		mcpSceneAnalysisCancelTool(),
		mcpEditorHistoryUndoTool(),
		mcpEditorHistoryRedoTool(),
		mcpEditorWorkStatusTool(),
		mcpEditorExportStatusTool(),
		mcpEditorWorkCancelTool(),
		mcpEditorExportCancelTool(),
		mcpEditorLibraryTool("library_search"),
		mcpEditorLibraryTool("library_inspect"),
		mcpEditorLibraryTool("library_apply"),
		mcpEditorLibraryTool("library_save"),
		mcpEditorPersonalizationTool("style_list"),
		mcpEditorPersonalizationTool("style_inspect"),
		mcpEditorLibraryTool("style_capture"),
		mcpEditorPersonalizationTool("style_save"),
		mcpEditorPersonalizationTool("style_archive"),
		mcpEditorLibraryTool("style_preview"),
		mcpEditorPersonalizationTool("preferences_set"),
		mcpEditorPersonalizationTool("preferences_remove"),
	}
	for i := range aliases {
		name, _ := aliases[i].Descriptor["name"].(string)
		canonical := mcpJoinedToolAliases[name]
		aliases[i].AliasOf = canonical
		aliases[i].Group = mcpOperationGroupMap[canonical]
		aliases[i].RequiresEditor = mcpOperationRequiresOpenEditor(name)
	}
	return aliases
}

// resolveJoinedEditorOperation translates one of the 10 joined editor tools
// into the underlying concrete operation name and validated argument map.
func resolveJoinedEditorOperation(operation string, args map[string]any) (string, map[string]any, *mcpError) {
	action, _ := args["action"].(string)
	cleaned := maps.Clone(args)
	if cleaned == nil {
		cleaned = map[string]any{}
	}
	switch operation {
	case "media_analysis":
		return resolveAnalysisStartCancel("media_analysis", "media_analyze", "media_analysis_cancel", action, cleaned, "expected_revision")
	case "scene_analysis":
		return resolveAnalysisStartCancel("scene_analysis", "scene_analyze", "scene_analysis_cancel", action, cleaned, "expected_revision", "request_id")
	case "editor_history":
		return resolveEditorHistoryOp(action, cleaned)
	case "editor_job_status":
		return resolveEditorJobOp("editor_job_status", "export_status", "editor_work_status", cleaned, true)
	case "editor_job_cancel":
		return resolveEditorJobOp("editor_job_cancel", "export_cancel", "editor_work_cancel", cleaned, false)
	case "library_read":
		return resolveLibraryReadOp(action, cleaned)
	case "library_manage":
		return resolveLibraryManageOp(action, cleaned)
	case "style_read":
		return resolveStyleReadOp(action, cleaned)
	case "style_manage":
		return resolveStyleManageOp(action, cleaned)
	case "preferences_manage":
		return resolvePreferencesManageOp(action, cleaned)
	default:
		return operation, args, nil
	}
}

func deleteArgs(args map[string]any, keys ...string) {
	for _, k := range keys {
		delete(args, k)
	}
}

func resolveAnalysisStartCancel(tool, startOp, cancelOp, action string, cleaned map[string]any, cancelDrop ...string) (string, map[string]any, *mcpError) {
	delete(cleaned, "action")
	switch action {
	case "start":
		return startOp, cleaned, nil
	case "cancel":
		deleteArgs(cleaned, cancelDrop...)
		return cancelOp, cleaned, nil
	default:
		return "", nil, &mcpError{Code: -32602, Message: tool + " action must be start or cancel"}
	}
}

func resolveEditorHistoryOp(action string, cleaned map[string]any) (string, map[string]any, *mcpError) {
	delete(cleaned, "action")
	switch action {
	case "undo":
		return "editor_history_undo", cleaned, nil
	case "redo":
		return "editor_history_redo", cleaned, nil
	default:
		return "", nil, &mcpError{Code: -32602, Message: "editor_history action must be undo or redo"}
	}
}

func resolveEditorJobOp(tool, exportOp, workOp string, cleaned map[string]any, dropWaitOnWork bool) (string, map[string]any, *mcpError) {
	reqID, _ := cleaned["request_id"].(string)
	expID, _ := cleaned["export_id"].(string)
	reqID, expID = strings.TrimSpace(reqID), strings.TrimSpace(expID)
	if (reqID == "") == (expID == "") {
		return "", nil, &mcpError{Code: -32602, Message: tool + " requires exactly one of request_id or export_id"}
	}
	if expID != "" {
		delete(cleaned, "request_id")
		return exportOp, cleaned, nil
	}
	deleteArgs(cleaned, "export_id", "session_id", "project_id")
	if dropWaitOnWork {
		delete(cleaned, "wait_seconds")
	}
	return workOp, cleaned, nil
}

func resolveLibraryReadOp(action string, cleaned map[string]any) (string, map[string]any, *mcpError) {
	delete(cleaned, "action")
	switch action {
	case "search":
		delete(cleaned, "entry_id")
		return "library_search", cleaned, nil
	case "inspect":
		if id, _ := cleaned["entry_id"].(string); strings.TrimSpace(id) == "" {
			return "", nil, &mcpError{Code: -32602, Message: "library_read action inspect requires entry_id"}
		}
		deleteArgs(cleaned, "query", "kind", "favorites_only", "offset", "limit")
		return "library_inspect", cleaned, nil
	default:
		return "", nil, &mcpError{Code: -32602, Message: "library_read action must be search or inspect"}
	}
}

func resolveLibraryManageOp(action string, cleaned map[string]any) (string, map[string]any, *mcpError) {
	delete(cleaned, "action")
	switch action {
	case "apply":
		id, _ := cleaned["entry_id"].(string)
		ver, _ := cleaned["version"].(string)
		if strings.TrimSpace(id) == "" || strings.TrimSpace(ver) == "" {
			return "", nil, &mcpError{Code: -32602, Message: "library_manage action apply requires entry_id and version"}
		}
		deleteArgs(cleaned, "name", "slots")
		return "library_apply", cleaned, nil
	case "save":
		if name, _ := cleaned["name"].(string); strings.TrimSpace(name) == "" {
			return "", nil, &mcpError{Code: -32602, Message: "library_manage action save requires name"}
		}
		deleteArgs(cleaned, "entry_id", "version", "frame", "track_id", "fills")
		return "library_save", cleaned, nil
	default:
		return "", nil, &mcpError{Code: -32602, Message: "library_manage action must be apply or save"}
	}
}

func resolveStyleReadOp(action string, cleaned map[string]any) (string, map[string]any, *mcpError) {
	delete(cleaned, "action")
	switch action {
	case "list":
		if kind, _ := cleaned["editor_kind"].(string); strings.TrimSpace(kind) == "" {
			return "", nil, &mcpError{Code: -32602, Message: "style_read action list requires editor_kind"}
		}
		deleteArgs(cleaned, "id", "version", "session_id")
		return "style_list", cleaned, nil
	case "inspect":
		if id, _ := cleaned["id"].(string); strings.TrimSpace(id) == "" {
			return "", nil, &mcpError{Code: -32602, Message: "style_read action inspect requires id"}
		}
		deleteArgs(cleaned, "editor_kind", "context", "session_id")
		return "style_inspect", cleaned, nil
	case "capture":
		deleteArgs(cleaned, "editor_kind", "context", "id", "version", "project_id")
		return "style_capture", cleaned, nil
	default:
		return "", nil, &mcpError{Code: -32602, Message: "style_read action must be list, inspect, or capture"}
	}
}

func resolveStyleManageOp(action string, cleaned map[string]any) (string, map[string]any, *mcpError) {
	delete(cleaned, "action")
	switch action {
	case "save":
		if _, ok := cleaned["style"].(map[string]any); !ok {
			return "", nil, &mcpError{Code: -32602, Message: "style_manage action save requires style"}
		}
		if _, ok := cleaned["expected_version"]; !ok {
			return "", nil, &mcpError{Code: -32602, Message: "style_manage action save requires expected_version"}
		}
		deleteArgs(cleaned, "id", "archived", "definition", "target_ids", "frame", "session_id", "expected_revision", "request_id")
		return "style_save", cleaned, nil
	case "archive":
		id, _ := cleaned["id"].(string)
		_, hasVer := cleaned["expected_version"]
		_, hasArchived := cleaned["archived"].(bool)
		if strings.TrimSpace(id) == "" || !hasVer || !hasArchived {
			return "", nil, &mcpError{Code: -32602, Message: "style_manage action archive requires id, expected_version, and archived"}
		}
		deleteArgs(cleaned, "style", "definition", "target_ids", "frame", "session_id", "expected_revision", "request_id")
		return "style_archive", cleaned, nil
	case "preview":
		if _, ok := cleaned["definition"].(map[string]any); !ok {
			return "", nil, &mcpError{Code: -32602, Message: "style_manage action preview requires definition"}
		}
		deleteArgs(cleaned, "id", "expected_version", "archived", "style")
		return "style_preview", cleaned, nil
	default:
		return "", nil, &mcpError{Code: -32602, Message: "style_manage action must be save, archive, or preview"}
	}
}

func resolvePreferencesManageOp(action string, cleaned map[string]any) (string, map[string]any, *mcpError) {
	delete(cleaned, "action")
	switch action {
	case "set":
		if _, ok := cleaned["preference"].(map[string]any); !ok {
			return "", nil, &mcpError{Code: -32602, Message: "preferences_manage action set requires preference"}
		}
		delete(cleaned, "id")
		return "preferences_set", cleaned, nil
	case "remove":
		if id, _ := cleaned["id"].(string); strings.TrimSpace(id) == "" {
			return "", nil, &mcpError{Code: -32602, Message: "preferences_manage action remove requires id"}
		}
		if rev, _ := cleaned["expected_revision"].(float64); rev < 1 {
			return "", nil, &mcpError{Code: -32602, Message: "preferences_manage action remove requires expected_revision >= 1"}
		}
		delete(cleaned, "preference")
		return "preferences_remove", cleaned, nil
	default:
		return "", nil, &mcpError{Code: -32602, Message: "preferences_manage action must be set or remove"}
	}
}
