package handlers

import (
	"encoding/json"
	"slices"
	"testing"
)

func editorReferenceResult(t *testing.T, args map[string]any) map[string]any {
	t.Helper()
	result, rpcErr := (&MCPHandler{}).editorAgentReference(t.Context(), nil, "workspace", "user", args)
	if rpcErr != nil {
		t.Fatalf("editor_reference %v: %s", args, rpcErr.Message)
	}
	return result.(map[string]any)["structuredContent"].(map[string]any)
}

func TestEditorReferenceIsPagedAndSearchable(t *testing.T) {
	page := editorReferenceResult(t, map[string]any{"editor_kind": "video"})
	encoded, _ := json.Marshal(page)
	if len(encoded) > 48*1024 {
		t.Fatalf("default reference page is %d bytes, want a bounded page", len(encoded))
	}
	if page["has_more"] != true || len(page["entries"].([]map[string]any)) != editorReferenceDefaultLimit {
		t.Fatalf("default page = %d entries, has_more %v", len(page["entries"].([]map[string]any)), page["has_more"])
	}

	found := editorReferenceResult(t, map[string]any{"editor_kind": "video", "kind": "operation", "query": "transcript words"})
	entries := found["entries"].([]map[string]any)
	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		if entry["kind"] != "operation" {
			t.Fatalf("kind filter leaked %v", entry["kind"])
		}
		names = append(names, entry["name"].(string))
	}
	if !slices.Contains(names, "transcript_inspect") {
		t.Fatalf("query transcript words found %v", names)
	}

	second := editorReferenceResult(t, map[string]any{"editor_kind": "video", "offset": float64(editorReferenceDefaultLimit), "limit": float64(5)})
	if second["offset"] != editorReferenceDefaultLimit || len(second["entries"].([]map[string]any)) != 5 {
		t.Fatalf("second page offset %v with %d entries", second["offset"], len(second["entries"].([]map[string]any)))
	}

	if _, rpcErr := (&MCPHandler{}).editorAgentReference(t.Context(), nil, "workspace", "user", map[string]any{"editor_kind": "video", "kind": "command"}); rpcErr == nil {
		t.Fatal("kind command without a session must ask for session_id")
	}

	folderRecipes := editorReferenceResult(t, map[string]any{"editor_kind": "video", "kind": "recipe", "query": "organizeFolder"})
	recipeEntries := folderRecipes["entries"].([]map[string]any)
	recipeNames := make([]string, 0, len(recipeEntries))
	for _, entry := range recipeEntries {
		recipeNames = append(recipeNames, entry["name"].(string))
	}
	if !slices.Contains(recipeNames, "Organise the connected folder") {
		t.Fatalf("query organizeFolder found recipes %v", recipeNames)
	}
}

func TestVideoEditTakesFiftyCommandOrActionSteps(t *testing.T) {
	actions := mcpVideoEditTool().Descriptor["inputSchema"].(map[string]any)["properties"].(map[string]any)["actions"].(map[string]any)
	if actions["maxItems"] != 50 {
		t.Fatalf("maxItems = %v", actions["maxItems"])
	}
	properties := actions["items"].(map[string]any)["properties"].(map[string]any)
	for _, field := range []string{"kind", "args", "target_id", "value", "ref"} {
		if properties[field] == nil {
			t.Fatalf("video_edit action is missing %s", field)
		}
	}
	for _, name := range []string{"project_list", "project_create", "project_open"} {
		for _, kind := range []string{"video", "image"} {
			if !editorAgentKindCompatible(name, kind) || !editorAssistantAllowedOperation(kind, name) {
				t.Fatalf("%s must work in the %s editor", name, kind)
			}
		}
	}
	for _, name := range []string{"item_inspect", "transcript_inspect"} {
		if _, ok := mcpOperationByName(name); !ok {
			t.Fatalf("%s is not registered", name)
		}
		if !editorAgentKindCompatible(name, "video") || editorAgentKindCompatible(name, "image") {
			t.Fatalf("%s is a Video Editor operation", name)
		}
	}
	if !editorAgentEditOperation("project_open") || !editorAgentEditOperation("project_create") {
		t.Fatal("switching or creating projects needs edit access")
	}
	if editorAgentProjectOperation("project_open") {
		t.Fatal("project_open names the project to open, so it cannot require the connected project's id")
	}
}
