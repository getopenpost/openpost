package handlers

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
)

// imageEditorPresetKeys names the network formats designs can be made in.
func imageEditorPresetKeys() []string {
	keys := make([]string, 0, len(imageEditorPresets))
	for _, preset := range imageEditorPresets {
		keys = append(keys, preset.Key)
	}
	return keys
}

// imageEditorStart is all an agent needs to begin with an image: how commands work, the steps for
// common jobs, and the names of the commands. Schemas are long, so they are read one by one.
func imageEditorStart() map[string]any {
	guides := map[string]any{}
	for _, guide := range imageEditorReferenceGuides() {
		guides[guide["name"].(string)] = guide["rules"]
	}
	recipes := map[string]any{}
	for _, recipe := range imageEditorReferenceRecipes() {
		recipes[recipe["name"].(string)] = recipe["steps"]
	}
	return editorAgentToolResult(map[string]any{
		"editor_kind": "image", "guides": guides, "recipes": recipes,
		"commands": "design.compose, design.fill, design.copies, design.check; page.add, page.duplicate, page.background; text.add, text.set, text.style, text.fit, text.emphasis, text.fonts; image.add, image.replace, image.crop, image.fit; shape.add, gradient.add, gradient.style; layer.transform, layer.align, layer.distribute, layer.order, layer.effects, layer.set, layer.delete; background.remove; grade.set",
		"more":     "Read the arguments of commands by name, several at once: {editor_kind: \"image\", kind: \"command\", query: \"design.compose text.style\"}. Other words search all commands. kind \"operation\" or \"guide\" lists the rest",
	})
}

func imageEditorReferenceGuides() []map[string]any {
	return []map[string]any{
		{"name": "batches", "rules": []string{
			"image_edit takes up to 50 actions {kind, args}, kept as one undo step. All problems are reported together and nothing changes until the list is valid; dry_run checks it without changing anything",
			"Refer to earlier results: \"$1.id\" is the id action 1 made, \"$2.ids[0]\" one of several, and with ref \"card\" also \"$card.id\"",
			"Commands find layers by id, or by name when one layer has it; with page_id left out they use the page on screen",
			"background.remove and image.generate are slow: the reply may say pending, so read editor_job_status with the request id",
			"The original actions with target_id and value still work and are listed with kind action; prefer the commands",
		}},
		{"name": "layout", "rules": []string{
			"Positions are page pixels from the top left. Lengths also take percentages such as \"50%\"",
			"at places a layer by a corner, edge or the center inside the margins (8% unless margin is given); grid places it in a cell; below, above, right_of and left_of place it next to another layer",
			"In design.compose, layers without a position are stacked in order at the top, middle or bottom, so a page usually needs no coordinates",
			"Text has a role: title, subtitle, body or small. It takes the brand font when there is one, a color that reads on the background, and shrinks to its box; fit \"fill\" also makes it larger. letters in a result is the box of the letters themselves, for exact spacing. border draws a line around the letters, which keeps large words readable on a picture. fits:false means it is still too long: shorten it",
			"Pictures: media takes an id or a file name of the media library. fit fill crops to the box around focus, such as \"top\" or {x, y} from 0 to 1",
			"Name the layers you will fill later, for example Title and Photo: design.fill finds them by name",
		}},
		{"name": "one_tab_many_projects", "rules": []string{
			"A visible editor tab must stay open; designs are drawn in the browser",
			"project_create or project_open switches the connected tab to another design and keeps its session_id; poll editor_context until project_id matches",
			"design.fill and design.copies with as \"designs\" create separate designs without leaving the open one",
		}},
	}
}

func imageEditorReferenceRecipes() []map[string]any {
	return []map[string]any{
		{"name": "Make a video thumbnail", "steps": []string{
			"Bring in the pictures: a media id or file name of the media library, upload_media_from_url for a public link, or \"openpost media upload <file>\" in a shell for files on this computer",
			"image_edit {preview: true, actions: [design.compose {format: \"youtube-thumbnail\", pages: [...]}]}: three to five words with role title and fit \"fill\", one clear picture, nothing in the lower right corner",
			"Send back the fix of each finding in checks you agree with. Then look at the small views in the picture: can you read the words, and are faces and objects whole?",
			"export_start {format: \"png\"}. Save download_url to a file, or put media_id in the YouTube settings of a post as thumbnail_media_id. YouTube takes up to 2 MB: use jpeg when the PNG is larger",
		}},
		{"name": "Make a carousel", "steps": []string{
			"image_edit with one design.compose: format, a shared background or one per page, and pages with their layers",
			"Send back the fix of each finding in checks you agree with",
			"preview_render {all_pages: true} and look at every page",
			"export_start {format: \"png\", all_pages: true}, then editor_job_status until it completes; files has the media_id of each page",
		}},
		{"name": "Make one card per row", "steps": []string{
			"Design one page and name the layers that change, or find a template with library_read",
			"image_edit design.fill {rows: [{Title: \"Monday\", Photo: \"monday.jpg\"}, ...]}, with template for a template; up to 35 pages, or 50 rows as separate designs with as \"designs\"",
			"Read does_not_fit in the result and shorten those texts, then preview_render {all_pages: true}",
		}},
		{"name": "Sizes for other networks", "steps": []string{
			"image_edit design.copies {formats: [\"instagram-square\", \"story-reel-slide\", \"x-landscape\"]} makes a design for each and keeps this one",
			"project_open each new design, preview_render, and correct what moved badly",
		}},
		{"name": "Put a subject on a new background", "steps": []string{
			"image_edit image.add the photo, then background.remove {layer_id}",
			"page.background with a color, gradient or picture, and layer.effects for a soft shadow",
			"preview_render and look at the edges",
		}},
		{"name": "Correct a design", "steps": []string{
			"image_inspect {view: \"compact\"}",
			"One image_edit with every change and preview true",
			"editor_history {action: \"undo\"} if the result is wrong; repeat it to go further back",
		}},
	}
}

// compactEditorCommandsReply hoists repeated subschemas and shared property groups
// in a detail:"full" editor_commands reply into $defs so agents do not pay for the
// same Color, Length, Place, Look or Background schema over and over.
func compactEditorCommandsReply(wrapped any) any {
	envelope, ok := wrapped.(map[string]any)
	if !ok {
		return wrapped
	}
	structured, ok := envelope["structuredContent"].(map[string]any)
	if !ok {
		return wrapped
	}
	rawReq, ok := structured["request"]
	if !ok {
		return wrapped
	}
	reqBytes, err := json.Marshal(rawReq)
	if err != nil {
		return wrapped
	}
	var req map[string]any
	if err := json.Unmarshal(reqBytes, &req); err != nil {
		return wrapped
	}
	result, ok := req["result"].(map[string]any)
	if !ok {
		return wrapped
	}
	rawCommands, ok := result["commands"].([]any)
	if !ok || len(rawCommands) == 0 {
		return wrapped
	}
	schemas := make([]map[string]any, 0, len(rawCommands))
	for _, item := range rawCommands {
		cmd, ok := item.(map[string]any)
		if !ok {
			continue
		}
		if schema, ok := cmd["args_schema"].(map[string]any); ok {
			schemas = append(schemas, schema)
		}
	}
	if len(schemas) == 0 {
		return wrapped
	}
	defs := factorCommandSchemaDefs(schemas)
	if len(defs) == 0 {
		return wrapped
	}
	if len(schemas) == 1 {
		schemas[0]["$defs"] = defs
	} else {
		result["$defs"] = defs
	}
	return editorAgentToolResult(map[string]any{"request": req})
}

const minHoistedSchemaBytes = 55

// schemaFactorer moves what schemas repeat into $defs.
type schemaFactorer struct {
	roots     []map[string]any
	defs      map[string]any
	usedNames map[string]bool
}

// factorCommandSchemaDefs factors shared optional property sets (such as Place,
// Look and PageLayout) into $defs via allOf first, then hoists remaining repeated
// subschemas bottom-up (never hoisting raw "properties" maps) so every $ref is
// valid JSON Schema and single-use wrapper $defs are never created.
func factorCommandSchemaDefs(roots []map[string]any) map[string]any {
	factorer := &schemaFactorer{roots: roots, defs: map[string]any{}, usedNames: map[string]bool{}}
	// Doing this first eliminates 4x repetition of Place/Look across layer union branches
	// without creating one-off $defs for fields that only occur inside those groups.
	factorer.hoistPropertyGroups()
	for range 5 {
		if !factorer.hoistRepeatedSchemas() {
			break
		}
	}
	return factorer.defs
}

func (f *schemaFactorer) allocName(hint string) string {
	base := schemaDefName(hint)
	name := base
	for n := 2; f.usedNames[name]; n++ {
		name = fmt.Sprintf("%s%d", base, n)
	}
	f.usedNames[name] = true
	return name
}

type schemaObject struct {
	obj      map[string]any
	props    map[string]any
	required map[string]bool
}

type schemaProperty struct {
	key string
	val any
}

func collectSchemaObjects(node any, objects []schemaObject) []schemaObject {
	switch typed := node.(type) {
	case map[string]any:
		if props, ok := typed["properties"].(map[string]any); ok && len(props) >= 3 {
			objects = append(objects, schemaObject{obj: typed, props: props, required: requiredProperties(typed)})
		}
		for _, key := range sortedMapKeys(typed) {
			if key != "$defs" {
				objects = collectSchemaObjects(typed[key], objects)
			}
		}
	case []any:
		for _, elem := range typed {
			objects = collectSchemaObjects(elem, objects)
		}
	}
	return objects
}

func requiredProperties(schema map[string]any) map[string]bool {
	required := map[string]bool{}
	list, _ := schema["required"].([]any)
	for _, item := range list {
		if name, ok := item.(string); ok {
			required[name] = true
		}
	}
	return required
}

// sharedPropertyGroups groups the optional properties that exactly the same objects have.
func sharedPropertyGroups(objects []schemaObject) (groups map[string][]schemaProperty, owners map[string][]int) {
	propOwners := map[string][]int{}
	samples := map[string]schemaProperty{}
	for idx, entry := range objects {
		for _, key := range sortedMapKeys(entry.props) {
			if entry.required[key] {
				continue
			}
			sig := key + "=" + canonicalSchemaJSON(entry.props[key])
			propOwners[sig] = append(propOwners[sig], idx)
			if _, ok := samples[sig]; !ok {
				samples[sig] = schemaProperty{key: key, val: entry.props[key]}
			}
		}
	}
	groups = map[string][]schemaProperty{}
	owners = map[string][]int{}
	for _, sig := range sortedMapKeys(propOwners) {
		if len(propOwners[sig]) < 2 {
			continue
		}
		setKey := strings.Trim(fmt.Sprint(propOwners[sig]), "[]")
		groups[setKey] = append(groups[setKey], samples[sig])
		owners[setKey] = propOwners[sig]
	}
	return groups, owners
}

// hoistPropertyGroups moves shared optional property sets into $defs, referenced via allOf.
func (f *schemaFactorer) hoistPropertyGroups() {
	var objects []schemaObject
	for _, root := range f.roots {
		objects = collectSchemaObjects(root, objects)
	}
	groups, owners := sharedPropertyGroups(objects)
	for _, setKey := range sortedMapKeys(groups) {
		entries := groups[setKey]
		if len(entries) < 3 {
			continue
		}
		groupProps := map[string]any{}
		for _, entry := range entries {
			groupProps[entry.key] = cloneSchemaValue(entry.val)
		}
		if len(canonicalSchemaJSON(groupProps)) < 120 {
			continue
		}
		name := f.allocName(propertyGroupName(groupProps))
		f.defs[name] = map[string]any{"type": "object", "properties": groupProps}
		for _, idx := range owners[setKey] {
			objects[idx].inherit(entries, name)
		}
	}
}

// inherit replaces properties of the object with a reference to the $def that has them.
func (o schemaObject) inherit(entries []schemaProperty, name string) {
	for _, entry := range entries {
		delete(o.props, entry.key)
	}
	allOf, _ := o.obj["allOf"].([]any)
	o.obj["allOf"] = append(allOf, map[string]any{"$ref": "#/$defs/" + name})
	if additional, ok := o.obj["additionalProperties"].(bool); ok && !additional {
		delete(o.obj, "additionalProperties")
		o.obj["unevaluatedProperties"] = false
	}
}

// schemaChild is a schema or list inside a schema. set puts another value in its place.
type schemaChild struct {
	value any
	// hint names the value after the property that holds it.
	hint string
	set  func(any)
}

// schemaChildren lists what a node holds, in a stable order. A "properties" dictionary is not
// a schema itself, so its values are listed in its place.
func schemaChildren(node any, hint string) []schemaChild {
	var children []schemaChild
	switch typed := node.(type) {
	case map[string]any:
		for _, key := range sortedMapKeys(typed) {
			if key == "$defs" {
				continue
			}
			if props, ok := typed[key].(map[string]any); ok && key == "properties" {
				for _, name := range sortedMapKeys(props) {
					children = append(children, schemaChild{value: props[name], hint: name, set: func(v any) { props[name] = v }})
				}
				continue
			}
			childHint := key
			if key == "items" || key == "anyOf" || key == "oneOf" || key == "allOf" {
				childHint = hint
			}
			children = append(children, schemaChild{value: typed[key], hint: childHint, set: func(v any) { typed[key] = v }})
		}
	case []any:
		for i, elem := range typed {
			children = append(children, schemaChild{value: elem, hint: hint, set: func(v any) { typed[i] = v }})
		}
	}
	return children
}

// schemaRepeats counts how often each schema occurs.
type schemaRepeats struct {
	counts  map[string]int
	hints   map[string]string
	samples map[string]map[string]any
}

func (r *schemaRepeats) count(node any, hint string) {
	for _, child := range schemaChildren(node, hint) {
		if schema, ok := child.value.(map[string]any); ok && !isRefOnly(schema) {
			if sig := canonicalSchemaJSON(schema); len(sig) >= minHoistedSchemaBytes {
				r.counts[sig]++
				if _, seen := r.samples[sig]; !seen {
					r.samples[sig] = schema
					r.hints[sig] = child.hint
				}
			}
		}
		r.count(child.value, child.hint)
	}
}

// holdsRepeated reports whether a schema contains another repeated one.
func (r *schemaRepeats) holdsRepeated(node any) bool {
	for _, child := range schemaChildren(node, "") {
		if schema, ok := child.value.(map[string]any); ok && !isRefOnly(schema) && r.counts[canonicalSchemaJSON(schema)] >= 2 {
			return true
		}
		if r.holdsRepeated(child.value) {
			return true
		}
	}
	return false
}

// hoistRepeatedSchemas moves the innermost repeated schemas of the roots and $defs into $defs.
// It reports whether there were any.
func (f *schemaFactorer) hoistRepeatedSchemas() bool {
	repeats := schemaRepeats{counts: map[string]int{}, hints: map[string]string{}, samples: map[string]map[string]any{}}
	for _, root := range f.roots {
		repeats.count(root, "")
	}
	for _, name := range sortedMapKeys(f.defs) {
		repeats.count(f.defs[name], name)
	}

	refs := map[string]string{}
	for _, sig := range sortedMapKeys(repeats.counts) {
		// Schemas that contain other repeated ones wait, so inner types hoist first.
		if repeats.counts[sig] < 2 || repeats.holdsRepeated(repeats.samples[sig]) {
			continue
		}
		name := f.allocName(repeats.hints[sig])
		f.defs[name] = cloneSchemaValue(repeats.samples[sig])
		refs[sig] = "#/$defs/" + name
	}
	if len(refs) == 0 {
		return false
	}

	for _, root := range f.roots {
		replaceWithRefs(root, refs)
	}
	for _, name := range sortedMapKeys(f.defs) {
		if _, newlyHoisted := refs[canonicalSchemaJSON(f.defs[name])]; !newlyHoisted {
			replaceWithRefs(f.defs[name], refs)
		}
	}
	return true
}

func replaceWithRefs(node any, refs map[string]string) {
	for _, child := range schemaChildren(node, "") {
		if schema, ok := child.value.(map[string]any); ok && !isRefOnly(schema) {
			if ref, hoisted := refs[canonicalSchemaJSON(schema)]; hoisted {
				child.set(map[string]any{"$ref": ref})
				continue
			}
		}
		replaceWithRefs(child.value, refs)
	}
}

func isRefOnly(m map[string]any) bool {
	if len(m) != 1 {
		return false
	}
	_, ok := m["$ref"]
	return ok
}

func canonicalSchemaJSON(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

func cloneSchemaValue(v any) any {
	b, _ := json.Marshal(v)
	var out any
	_ = json.Unmarshal(b, &out)
	return out
}

func sortedMapKeys[V any](m map[string]V) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	return keys
}

func schemaDefName(hint string) string {
	switch strings.ToLower(hint) {
	case "", "item", "items":
		return "Shared"
	case "x", "y", "width", "height", "margin", "gap":
		return "Length"
	case "fill", "color", "matte_color":
		return "Color"
	case "drop_shadow", "inner_shadow":
		return "DropShadow"
	}
	var out strings.Builder
	for _, part := range strings.FieldsFunc(hint, func(r rune) bool { return r == '_' || r == '-' || r == ' ' }) {
		if part == "" {
			continue
		}
		out.WriteString(strings.ToUpper(part[:1]))
		out.WriteString(part[1:])
	}
	if out.Len() == 0 {
		return "Shared"
	}
	return out.String()
}

func propertyGroupName(props map[string]any) string {
	if _, hasAt := props["at"]; hasAt {
		if _, hasFill := props["fill_page"]; hasFill {
			return "Place"
		}
	}
	if _, hasOpacity := props["opacity"]; hasOpacity {
		if _, hasBlend := props["blend_mode"]; hasBlend {
			return "Look"
		}
	}
	if _, hasBg := props["background"]; hasBg {
		if _, hasAlign := props["align"]; hasAlign {
			return "PageLayout"
		}
	}
	return "SharedProps"
}
