package handlers

import (
	"encoding/base64"
	"encoding/json"
	"regexp"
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
	t.Parallel()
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
	t.Parallel()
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
	t.Parallel()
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
	t.Parallel()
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

func TestEditorReferenceDetectsOpenEditorKind(t *testing.T) {
	t.Parallel()
	db := workflowHandlerDB(t)
	relay := editoragent.NewRelay(db)
	handler := &MCPHandler{db: db}

	call := func(args map[string]any) (map[string]any, int) {
		t.Helper()
		res, rpcErr := handler.editorAgentReference(t.Context(), relay, "ws", "user", args)
		require.Nil(t, rpcErr)
		wire, err := json.Marshal(res)
		require.NoError(t, err)
		return res.(map[string]any)["structuredContent"].(map[string]any), len(wire)
	}

	// No open editor: tells the agent which kinds exist, under 12 KB.
	none, noneBytes := call(map[string]any{})
	require.Less(t, noneBytes, 12*1024)
	require.Equal(t, []string{"video", "image"}, none["editor_kinds"])
	require.Empty(t, none["open_editor_kinds"])

	// Only an Image Editor open: answers for image, under 12 KB.
	openEditor(t, relay, "user", "poster", "image")
	onlyImage, imgBytes := call(map[string]any{})
	require.Less(t, imgBytes, 12*1024)
	require.Equal(t, "image", onlyImage["editor_kind"])
	require.Contains(t, onlyImage["recipes"], "Make a video thumbnail")

	// Both editors open: tells the agent which kinds exist and which are open, under 12 KB.
	openEditor(t, relay, "user", "film", "video")
	both, bothBytes := call(map[string]any{})
	require.Less(t, bothBytes, 12*1024)
	require.Equal(t, []string{"video", "image"}, both["editor_kinds"])
	require.Equal(t, []string{"image", "video"}, both["open_editor_kinds"])

	// Only a Video Editor open (fresh workspace): answers for video.
	videoDB := workflowHandlerDB(t)
	videoRelay := editoragent.NewRelay(videoDB)
	openEditor(t, videoRelay, "user", "film", "video")
	res, rpcErr := (&MCPHandler{db: videoDB}).editorAgentReference(t.Context(), videoRelay, "ws", "user", map[string]any{})
	require.Nil(t, rpcErr)
	onlyVideo := res.(map[string]any)["structuredContent"].(map[string]any)
	require.Equal(t, "video", onlyVideo["editor_kind"])
}

func TestEditorReferenceFullSchemaDeduplicatesWithDefs(t *testing.T) {
	t.Parallel()
	color := func() map[string]any {
		return map[string]any{
			"type":        "string",
			"minLength":   1,
			"maxLength":   80,
			"description": `Hex colour such as "#1d4ed8" (or "#1d4ed880" with opacity), "white", "black", "transparent", or the name of a brand kit colour.`,
		}
	}
	length := func(desc string) map[string]any {
		m := map[string]any{
			"anyOf": []any{
				map[string]any{"type": "number"},
				map[string]any{"type": "string", "pattern": `^-?\d+(\.\d+)?%$`},
			},
		}
		if desc != "" {
			m["description"] = desc
		}
		return m
	}
	dropShadow := func(desc string) map[string]any {
		return map[string]any{
			"description": desc,
			"anyOf": []any{
				map[string]any{
					"type": "object",
					"properties": map[string]any{
						"color":    color(),
						"opacity":  map[string]any{"type": "number", "minimum": 0, "maximum": 1},
						"blur":     map[string]any{"type": "number", "minimum": 0, "maximum": 100},
						"angle":    map[string]any{"type": "number", "minimum": -360, "maximum": 360},
						"distance": map[string]any{"type": "number", "minimum": 0, "maximum": 500},
					},
				},
				map[string]any{"type": "null"},
			},
		}
	}
	border := func() map[string]any {
		return map[string]any{
			"description": "Line that follows the shape of the layer; null removes it.",
			"anyOf": []any{
				map[string]any{
					"type": "object",
					"properties": map[string]any{
						"color":    color(),
						"width":    map[string]any{"type": "number", "minimum": 0, "maximum": 500},
						"opacity":  map[string]any{"type": "number", "minimum": 0, "maximum": 1},
						"position": map[string]any{"type": "string", "enum": []any{"inside", "center", "outside"}},
					},
				},
				map[string]any{"type": "null"},
			},
		}
	}
	gradient := func() map[string]any {
		return map[string]any{
			"type": "object",
			"properties": map[string]any{
				"type":  map[string]any{"type": "string", "enum": []any{"linear", "radial", "angle", "reflected", "diamond"}, "default": "linear"},
				"angle": map[string]any{"type": "number", "minimum": -360, "maximum": 360, "default": 90},
				"colors": map[string]any{
					"type": "array", "minItems": 2, "maxItems": 32,
					"items": map[string]any{
						"anyOf": []any{
							color(),
							map[string]any{"type": "object", "required": []any{"color", "at"}, "properties": map[string]any{"color": color(), "at": map[string]any{"type": "number", "minimum": 0, "maximum": 1}}},
						},
					},
				},
			},
			"required": []any{"colors"},
		}
	}
	background := func() map[string]any {
		return map[string]any{
			"description": `A colour, {"gradient":{...}} or {"image":"photo.jpg"}.`,
			"anyOf": []any{
				color(),
				map[string]any{"type": "object", "required": []any{"color"}, "properties": map[string]any{"color": color()}},
				map[string]any{"type": "object", "required": []any{"gradient"}, "properties": map[string]any{"gradient": gradient()}},
			},
		}
	}
	addPlaceLook := func(props map[string]any) {
		props["at"] = map[string]any{"type": "string", "enum": []any{"top-left", "top", "top-right", "left", "center", "right", "bottom-left", "bottom", "bottom-right"}, "description": "Place inside the page margins."}
		props["margin"] = length("Page margins.")
		props["x"] = length("Left edge.")
		props["y"] = length("Top edge.")
		props["width"] = length("")
		props["height"] = length("")
		props["below"] = map[string]any{"type": "string", "minLength": 1, "description": "Put the top edge under this layer."}
		props["above"] = map[string]any{"type": "string", "minLength": 1, "description": "Put the bottom edge over this layer."}
		props["right_of"] = map[string]any{"type": "string", "minLength": 1}
		props["left_of"] = map[string]any{"type": "string", "minLength": 1}
		props["gap"] = length("Distance to that layer.")
		props["fill_page"] = map[string]any{"type": "boolean", "description": "Cover the whole page."}
		props["rotation"] = map[string]any{"type": "number", "minimum": -360, "maximum": 360}
		props["opacity"] = map[string]any{"type": "number", "minimum": 0, "maximum": 1}
		props["blend_mode"] = map[string]any{"type": "string", "enum": []any{"normal", "multiply", "screen", "overlay", "darken", "lighten", "soft_light"}}
		props["drop_shadow"] = dropShadow("Shadow of the whole layer; null removes it.")
		props["inner_shadow"] = dropShadow("Inner shadow; null removes it.")
		props["border"] = border()
	}
	layerObj := func(extra map[string]any, req []any) map[string]any {
		addPlaceLook(extra)
		return map[string]any{"type": "object", "required": req, "additionalProperties": false, "properties": extra}
	}
	composeSchema := map[string]any{
		"type":                 "object",
		"additionalProperties": false,
		"required":             []any{"pages"},
		"properties": map[string]any{
			"format":     map[string]any{"type": "string", "minLength": 1},
			"background": background(),
			"align":      map[string]any{"type": "string", "enum": []any{"left", "center", "right"}},
			"margin":     length("Page margins."),
			"gap":        length("Space between stacked layers."),
			"pages": map[string]any{
				"type": "array",
				"items": map[string]any{
					"type": "object",
					"properties": map[string]any{
						"name":       map[string]any{"type": "string"},
						"background": background(),
						"align":      map[string]any{"type": "string", "enum": []any{"left", "center", "right"}},
						"margin":     length("Page margins."),
						"gap":        length("Space between stacked layers."),
						"layers": map[string]any{
							"type": "array",
							"items": map[string]any{
								"anyOf": []any{
									layerObj(map[string]any{"text": map[string]any{"type": "string"}, "color": color(), "size": map[string]any{"type": "number"}}, []any{"text"}),
									layerObj(map[string]any{"media": map[string]any{"type": "string"}, "fit": map[string]any{"type": "string", "enum": []any{"fill", "fit", "stretch"}}}, []any{"media"}),
									layerObj(map[string]any{"gradient": gradient()}, []any{"gradient"}),
									layerObj(map[string]any{"kind": map[string]any{"type": "string", "enum": []any{"rectangle", "ellipse"}}, "fill": color()}, []any{}),
								},
							},
						},
					},
				},
			},
		},
	}
	rawResult, err := json.Marshal(map[string]any{
		"command_count": 1,
		"offset":        0,
		"has_more":      false,
		"commands": []any{
			map[string]any{"id": "design.compose", "description": "Build pages.", "args_schema": composeSchema},
		},
	})
	require.NoError(t, err)
	rawWrapped := editorAgentRequestResult(&editoragent.Request{ID: "req-1", Status: "completed", Result: rawResult})
	rawWire, _ := json.Marshal(rawWrapped)

	compacted := compactEditorCommandsReply(rawWrapped)
	compactWire, err := json.Marshal(compacted)
	require.NoError(t, err)
	require.Less(t, len(compactWire), len(rawWire)/2)
	require.Less(t, len(compactWire), 15*1024)
	require.Contains(t, string(compactWire), `"$defs"`)
	require.Contains(t, string(compactWire), `"$ref"`)
	require.NotContains(t, string(compactWire), `"properties":{"$ref"`)
	// All semantic details remain present in the compacted output.
	for _, mustKeep := range []string{"Hex colour", "drop_shadow", "blend_mode", "gradient", "fill_page", "margin"} {
		require.Contains(t, string(compactWire), mustKeep)
	}
}

func TestImageRecipesDescriptionsAndSearchMetadataMatchRealTools(t *testing.T) {
	t.Parallel()

	// 1. export_start and preview_render work for both Video and Image Editors.
	for _, opName := range []string{"export_start", "preview_render"} {
		def, ok := mcpOperationByName(opName)
		require.True(t, ok, "%s must be registered", opName)
		doc := mcpOperationSearchDoc(def, true, false)
		require.NotEqual(t, "video", doc["editor"], "%s works in both editors, not video only", opName)
		require.NotContains(t, doc["description"].(string), "Requires an open Video Editor tab.", opName)
	}

	// 2. Every MCP tool name mentioned in image guides, image recipes, and image command descriptions exists in the public catalog.
	publicOps := map[string]bool{}
	for _, op := range mcpOperationCatalog() {
		publicOps[stringValue(op.Descriptor["name"])] = true
	}
	fieldNames := map[string]bool{
		"all_pages": true, "aspect_ratio": true, "blend_mode": true, "can_undo_agent_change": true,
		"canvas_only": true, "center_x": true, "center_y": true, "column_span": true,
		"does_not_fit": true, "download_url": true, "drop_shadow": true, "dry_run": true,
		"editor_kind": true, "expected_revision": true, "export_format": true, "export_id": true,
		"fill_page": true, "flip_x": true, "flip_y": true, "frame_ms": true, "from_page_id": true,
		"group_id": true, "inner_shadow": true, "item_id": true, "keep_original": true,
		"keep_ratio": true, "layer_id": true, "layer_ids": true, "left_of": true, "letter_spacing": true,
		"line_height": true, "matte_color": true, "max_size": true, "media_id": true, "min_size": true,
		"move_x": true, "move_y": true, "one_tab_many_projects": true, "page_id": true, "page_ids": true,
		"project_id": true, "request_id": true, "right_of": true, "rounded_rectangle": true,
		"row_span": true, "session_id": true, "similar_to": true, "soft_light": true, "target_id": true,
		"text_style": true, "text_styles": true, "thumbnail_media_id": true, "to_pages": true,
		"workspace_id": true, "workspace_media": true,
	}
	snake := regexp.MustCompile(`\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b`)

	checkText := func(source, text string) {
		for _, token := range snake.FindAllString(text, -1) {
			if fieldNames[token] {
				continue
			}
			require.True(t, publicOps[token], "%s mentions unknown or non-public MCP tool %q", source, token)
		}
	}

	for _, guide := range imageEditorReferenceGuides() {
		raw, _ := json.Marshal(guide["rules"])
		checkText("image guide "+guide["name"].(string), string(raw))
	}
	for _, recipe := range editorReferenceRecipes("image") {
		raw, _ := json.Marshal(recipe["steps"])
		checkText("image recipe "+recipe["name"].(string), string(raw))
	}
	_, imageCommands := mcpEmbeddedEditorCatalogs()
	for _, cmd := range imageCommands {
		checkText("image command "+cmd.ID, cmd.Description)
	}
	projectCreateDesc, _ := json.Marshal(mcpProjectCreateTool().Descriptor["inputSchema"])
	checkText("project_create schema", string(projectCreateDesc))
}
