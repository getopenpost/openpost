package handlers

import (
	"encoding/base64"
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/openpost/backend/internal/services/editoragent"
	"github.com/stretchr/testify/require"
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
	// The workflow page touches every subject, so only its title may find it.
	folderResult, _ := json.Marshal(editorReferenceResult(t, map[string]any{"kind": "recipe", "query": "folder"}))
	if !strings.Contains(string(folderResult), "Organise the connected folder") || strings.Contains(string(folderResult), `"page"`) {
		t.Fatalf("query folder found %s", folderResult)
	}

	placeRecipes := editorReferenceResult(t, map[string]any{"editor_kind": "video", "kind": "recipe", "query": "timeline.place"})
	placeEntries := placeRecipes["entries"].([]map[string]any)
	placeNames := make([]string, 0, len(placeEntries))
	for _, entry := range placeEntries {
		placeNames = append(placeNames, entry["name"].(string))
	}
	if !slices.Contains(placeNames, "Build a multi-track edit with exact cuts and check it") {
		t.Fatalf("query timeline.place found recipes %v", placeNames)
	}

	mapRecipes := editorReferenceResult(t, map[string]any{"editor_kind": "video", "kind": "recipe", "query": "export.mapTime"})
	mapEntries := mapRecipes["entries"].([]map[string]any)
	mapNames := make([]string, 0, len(mapEntries))
	for _, entry := range mapEntries {
		mapNames = append(mapNames, entry["name"].(string))
	}
	if !slices.Contains(mapNames, "Follow review notes from an older export") {
		t.Fatalf("query export.mapTime found recipes %v", mapNames)
	}
}

func TestTimelineInspectSupportsScalingFiltersAndCompactMode(t *testing.T) {
	props := mcpTimelineInspectTool().Descriptor["inputSchema"].(map[string]any)["properties"].(map[string]any)
	for _, field := range []string{"from_frame", "to_frame", "from_seconds", "to_seconds", "track", "type", "compact"} {
		if props[field] == nil {
			t.Fatalf("timeline_inspect schema is missing %s", field)
		}
	}
	if props["limit"].(map[string]any)["maximum"] != 500 {
		t.Fatalf("timeline_inspect limit maximum = %v, want 500", props["limit"].(map[string]any)["maximum"])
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
			if !editorAgentKindCompatible(name, kind) {
				t.Fatalf("%s must work in the %s editor", name, kind)
			}
			if !slices.ContainsFunc(editorReferenceEntries(kind), func(entry map[string]any) bool { return entry["name"] == name }) {
				t.Fatalf("editor_reference must list %s for the %s editor", name, kind)
			}
			// The built-in assistant stays with the project its chat belongs to.
			if editorAssistantAllowedOperation(kind, name) {
				t.Fatalf("the assistant must not run %s", name)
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

func TestMediaOverviewAndExtendedAudioPreviewContracts(t *testing.T) {
	overviewOp, ok := mcpOperationByName("media_overview")
	if !ok {
		t.Fatal("media_overview is not registered")
	}
	if !editorAgentKindCompatible("media_overview", "video") || editorAgentKindCompatible("media_overview", "image") {
		t.Fatal("media_overview is a Video Editor operation")
	}
	if !editorAssistantAllowedOperation("video", "media_overview") {
		t.Fatal("the editor Assistant cannot call media_overview")
	}
	overviewProps := overviewOp.Descriptor["inputSchema"].(map[string]any)["properties"].(map[string]any)
	if _, hasOffset := overviewProps["offset"]; !hasOffset {
		t.Fatal("media_overview must expose offset for paging past 200 files")
	}
	if detailSchema, ok := overviewProps["detail"].(map[string]any); !ok || detailSchema["default"] != "lines" {
		t.Fatalf("media_overview detail must default to lines, got %+v", overviewProps["detail"])
	}

	previewOp, ok := mcpOperationByName("preview_audio")
	if !ok {
		t.Fatal("preview_audio is not registered")
	}
	previewProps := previewOp.Descriptor["inputSchema"].(map[string]any)["properties"].(map[string]any)
	if includeSchema, ok := previewProps["include_audio"].(map[string]any); !ok || includeSchema["default"] != false {
		t.Fatalf("preview_audio include_audio must default to false, got %+v", previewProps["include_audio"])
	}

	// preview_audio validates both WAV and ADTS AAC payloads into audio content blocks.
	adts := []byte{0xff, 0xf1, 0x50, 0x40, 0x01, 0x7f, 0xfc, 0x00}
	encodedAac := base64.StdEncoding.EncodeToString(adts)
	aacReq := &editoragent.Request{
		ID:     "req-aac",
		Status: "completed",
		Result: json.RawMessage(`{"mime_type":"audio/aac","audio_base64":"` + encodedAac + `","integrated_lufs":-14.2}`),
	}
	wrapped := editorAgentRequestResult(aacReq)
	content := wrapped["content"].([]mcpContent)
	if len(content) != 2 || content[1].Type != "audio" || content[1].MimeType != "audio/aac" {
		t.Fatalf("expected validated audio/aac content block, got %+v", content)
	}

	badReq := &editoragent.Request{
		ID:     "req-bad",
		Status: "completed",
		Result: json.RawMessage(`{"mime_type":"audio/aac","audio_base64":"` + base64.StdEncoding.EncodeToString([]byte("not-aac")) + `"}`),
	}
	badWrapped := editorAgentRequestResult(badReq)
	if len(badWrapped["content"].([]mcpContent)) != 1 {
		t.Fatal("invalid audio/aac must not emit an audio content block")
	}
}

// Work that outlasts the reply says how to wait for it, in the data every client shows the model.
func TestPendingEditorReplySaysHowToWait(t *testing.T) {
	t.Parallel()
	wrapped := editorAgentRequestResult(&editoragent.Request{ID: "req_slow", Status: "leased", Result: json.RawMessage(`{}`), Error: json.RawMessage(`{}`)})
	encoded, err := json.Marshal(wrapped["structuredContent"])
	require.NoError(t, err)
	var reply struct {
		Request struct {
			NextStep string `json:"next_step"`
		} `json:"request"`
	}
	require.NoError(t, json.Unmarshal(encoded, &reply))
	require.Contains(t, reply.Request.NextStep, "editor_job_status")

	operation, args, rpcErr := resolveJoinedEditorOperation("editor_job_status", map[string]any{"request_id": "req_slow", "wait_seconds": float64(50)})
	require.Nil(t, rpcErr)
	require.Equal(t, "editor_work_status", operation)
	require.Equal(t, map[string]any{"request_id": "req_slow", "wait_seconds": float64(50)}, args)
}

func TestImageReferenceStartsSmallAndNamesTheNextStep(t *testing.T) {
	page := editorReferenceResult(t, map[string]any{"editor_kind": "image"})
	encoded, _ := json.Marshal(page)
	if len(encoded) > 10*1024 {
		t.Fatalf("first page is %d bytes, want a page an agent can afford", len(encoded))
	}
	if _, ok := page["recipes"].(map[string]any)["Make a video thumbnail"]; !ok {
		t.Fatalf("no thumbnail steps in %s", encoded)
	}
	// The schemas it leaves out stay one call away.
	operations := editorReferenceResult(t, map[string]any{"editor_kind": "image", "kind": "operation", "query": "export_start"})
	if len(operations["entries"].([]map[string]any)) == 0 {
		t.Fatal("export_start is not in the image reference")
	}
}
