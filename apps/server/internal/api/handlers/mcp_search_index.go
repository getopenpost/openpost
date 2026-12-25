package handlers

import (
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"math"
	"slices"
	"sort"
	"strings"
	"sync"
	"unicode"
)

const (
	mcpSearchSchemaTopN = 3
	// Stay comfortably below ~2,500 tokens (~10,000 bytes) per search response.
	mcpSearchMaxBytes = 8800
	// Large output schemas are omitted from tools/list and kept in search.
	mcpListedOutputSchemaMaxBytes = 500
)

//go:embed mcp_video_commands.json
var mcpVideoCommandsJSON []byte

// mcpVideoCommandInfo describes a registered Video Editor command embedded from
// mcp_video_commands.json, discoverable through search_operations and invoked
// through video_edit with {kind, args}.
type mcpVideoCommandInfo struct {
	ID          string         `json:"id"`
	Label       string         `json:"label"`
	Description string         `json:"description"`
	Keywords    []string       `json:"keywords"`
	Exclusive   bool           `json:"exclusive"`
	ArgsSchema  map[string]any `json:"args_schema"`
}

// mcpVideoActionInfo describes an older video_edit action kind ({kind,
// target_id?, value}) that has no equivalent registered command yet.
type mcpVideoActionInfo struct {
	Kind           string
	Title          string
	Description    string
	Keywords       string
	RequiresTarget bool
	Schema         map[string]any
}

type mcpVideoActionSummary struct {
	Title       string
	Description string
	Keywords    string
}

// Legacy video_edit action kinds that have a registered command under a
// different id. They remain callable in video_edit and listed in
// editor_reference kind=action, but search_operations returns the command
// instead so agents use the modern {kind, args} form.
var mcpSupersededVideoActions = map[string]string{
	"marker.add":         "marker.set",
	"clip.remove":        "clip.delete",
	"clip.ripple_remove": "clip.rippleDelete",
	"clip.trim_start":    "clip.trim",
	"clip.trim_end":      "clip.trim",
	"audio.fade":         "clip.fades",
	"visual.fade":        "clip.fades",
	"transition.add":     "transition.apply",
}

var mcpVideoActionSummaries = map[string]mcpVideoActionSummary{
	"media.insert": {
		Title:       "Insert media on timeline",
		Description: "Place an imported project media asset onto the timeline at a sequence frame.",
		Keywords:    "add insert place media clip video audio image",
	},
	"text.add": {
		Title:       "Add text overlay",
		Description: "Add a text layer or title to the timeline at a sequence frame.",
		Keywords:    "text title heading overlay add",
	},
	"text.set": {
		Title:       "Edit text content",
		Description: "Replace text copy on an existing text clip while preserving style.",
		Keywords:    "text copy edit change words",
	},
	"text.style": {
		Title:       "Style text",
		Description: "Change font family, color, size, or alignment on a text clip.",
		Keywords:    "text font color size align style typography",
	},
	"shape.add": {
		Title:       "Add shape",
		Description: "Add a rectangle, circle, triangle, ellipse, star, polygon, or heart overlay at a sequence frame.",
		Keywords:    "shape rectangle circle triangle ellipse star polygon heart overlay add",
	},
	"background.add": {
		Title:       "Add background",
		Description: "Add a solid or styled background clip to the timeline at a sequence frame.",
		Keywords:    "background backdrop color add",
	},
	"captions.import_srt": {
		Title:       "Import SRT captions",
		Description: "Import an SRT subtitle track onto the timeline.",
		Keywords:    "caption subtitle srt import add",
	},
	"caption.set": {
		Title:       "Edit caption cue",
		Description: "Replace the text of one caption cue on a subtitle item.",
		Keywords:    "caption subtitle cue fix edit text",
	},
	"effect.add": {
		Title:       "Add GPU effect",
		Description: "Add a GPU visual effect (brightness, contrast, saturation, blur, hue-shift, sepia, grayscale, invert, or custom effect.define reference) to a clip.",
		Keywords:    "effect filter blur brightness contrast saturation gpu",
	},
	"effect.set": {
		Title:       "Update GPU effect",
		Description: "Update parameters or enabled state of an existing GPU effect on a clip.",
		Keywords:    "effect param update adjust",
	},
	"effect.remove": {
		Title:       "Remove GPU effect",
		Description: "Remove an existing GPU effect from a clip.",
		Keywords:    "effect delete remove",
	},
}

var (
	mcpVideoCatalogOnce sync.Once
	mcpVideoCommands    []mcpVideoCommandInfo
	mcpVideoActions     []mcpVideoActionInfo
)

func mcpEmbeddedVideoCatalog() ([]mcpVideoCommandInfo, []mcpVideoActionInfo) {
	mcpVideoCatalogOnce.Do(func() {
		var commands []mcpVideoCommandInfo
		if err := json.Unmarshal(mcpVideoCommandsJSON, &commands); err != nil {
			panic("invalid embedded mcp_video_commands.json: " + err.Error())
		}
		mcpVideoCommands = commands

		commandIDs := make(map[string]bool, len(commands))
		for _, cmd := range commands {
			commandIDs[cmd.ID] = true
		}

		var actions []mcpVideoActionInfo
		for _, raw := range videoAgentActions() {
			schema, ok := raw.(map[string]any)
			if !ok {
				continue
			}
			props, _ := schema["properties"].(map[string]any)
			kindProp, _ := props["kind"].(map[string]any)
			enumVals, _ := kindProp["enum"].([]string)
			if len(enumVals) == 0 {
				continue
			}
			kind := enumVals[0]
			if commandIDs[kind] {
				continue
			}
			if replacement, superseded := mcpSupersededVideoActions[kind]; superseded && commandIDs[replacement] {
				continue
			}
			required, _ := schema["required"].([]string)
			requiresTarget := slices.Contains(required, "target_id")
			summary := mcpVideoActionSummaries[kind]
			title := summary.Title
			if title == "" {
				title = kind
			}
			actions = append(actions, mcpVideoActionInfo{
				Kind:           kind,
				Title:          title,
				Description:    summary.Description,
				Keywords:       summary.Keywords,
				RequiresTarget: requiresTarget,
				Schema:         schema,
			})
		}
		mcpVideoActions = actions
	})
	return mcpVideoCommands, mcpVideoActions
}

// mcpOperationKeywords enriches canonical operations with common user terms
// that may not appear verbatim in their concise descriptions.
var mcpOperationKeywords = map[string]string{
	mcpToolSuggestSlot:       "slot slots best time posting schedule free next available",
	mcpToolPostMetrics:       "analytics stats performance views reactions impressions reach engagement metric",
	mcpToolLinkReport:        "click clicks analytics stats tracked short link report traffic",
	mcpToolLinkCreate:        "shorten url short link tracked utm create",
	mcpToolLinkUpdate:        "pause archive resume edit destination tracked short link",
	mcpToolLookupMentions:    "mention tag handle person company bluesky mastodon linkedin discord",
	mcpToolRetryFailed:       "retry resend failed post destination variant",
	mcpToolRetryOne:          "retry resend one failed variant destination",
	mcpToolCancelPub:         "cancel unschedule stop scheduled post",
	mcpToolInboxState:        "flag follow follow_up archive unread read inbox message triage",
	mcpToolInboxAction:       "reply respond dm direct message comment mention review hide delete like inbox",
	mcpToolInboxList:         "inbox messages comments mentions reviews unread dm",
	mcpToolInboxGet:          "inbox message detail parent thread replies",
	mcpToolCreateScratchpad:  "idea note inspiration jot save scratchpad",
	mcpToolDraftScratchpad:   "turn scratchpad idea note into post draft",
	mcpToolUpdateMedia:       "alt text favorite media image metadata",
	mcpToolUploadURL:         "import fetch upload media image video from url link",
	"export_start":           "export render download mp4 webm mov png jpeg webp video image",
	"editor_job_status":      "export status progress eta work request status",
	"editor_job_cancel":      "cancel abort stop export work request",
	"editor_history":         "undo redo revert rollback last edit history",
	"editor_history_inspect": "history can undo redo latest edit",
	"image_inspect":          "inspect image layers pages canvas design",
	"image_edit":             "edit image layer page text shape crop grade resize opacity transform",
}

// mcpSearchSynonyms maps stemmed common words to related stemmed OpenPost terms.
var mcpSearchSynonyms = map[string][]string{
	"cut":         {"split", "trim", "clip", "remov"},
	"trim":        {"trim", "split", "cut", "clip", "shorten"},
	"split":       {"split", "cut", "trim", "clip"},
	"slice":       {"split", "cut", "trim", "clip"},
	"shorten":     {"trim", "shorten", "tracked", "link"},
	"schedule":    {"schedule", "slot", "calendar", "post", "plan"},
	"slot":        {"slot", "suggest", "schedule"},
	"time":        {"slot", "schedule", "suggest"},
	"free":        {"slot", "suggest"},
	"plan":        {"plan", "week", "scratchpad", "content", "schedule", "slot"},
	"calendar":    {"calendar", "schedule", "week", "slot", "post"},
	"queue":       {"schedule", "publish", "post", "job"},
	"lut":         {"lut", "color", "look", "grade"},
	"color":       {"color", "lut", "grade", "look"},
	"colour":      {"color", "lut", "grade", "look"},
	"grade":       {"color", "grade", "lut", "look"},
	"caption":     {"caption", "subtitle", "transcript", "speech", "srt"},
	"subtitle":    {"caption", "srt", "transcript"},
	"transcribe":  {"transcribe", "transcript", "speech", "media_analysis"},
	"transcript":  {"transcript", "transcribe", "speech", "word"},
	"filler":      {"filler", "speech", "cleanup"},
	"silence":     {"pause", "silence", "audio", "speech"},
	"audio":       {"audio", "voice", "sound", "gain", "fade", "eq", "ducking"},
	"sound":       {"audio", "voice", "gain", "fade", "noise"},
	"volume":      {"gain", "audio", "ducking", "loudness"},
	"music":       {"audio", "ducking", "assemble", "tempo", "bpm"},
	"beat":        {"bpm", "tempo", "audio"},
	"tempo":       {"bpm", "audio"},
	"assemble":    {"assemble", "timeline", "sequence", "segment"},
	"montage":     {"assemble", "timeline", "media_parts"},
	"analytic":    {"metric", "report", "click", "view", "post"},
	"stat":        {"metric", "report", "click", "view"},
	"performance": {"metric", "report", "view", "engagement"},
	"click":       {"link", "report", "tracked"},
	"shortlink":   {"tracked", "link"},
	"short":       {"tracked", "link"},
	"url":         {"link", "tracked", "upload", "dashboard"},
	"qr":          {"qr", "tracked", "link"},
	"reply":       {"reply", "comment", "inbox", "act", "variant"},
	"respond":     {"reply", "comment", "inbox", "act"},
	"dm":          {"inbox", "message", "reply", "act"},
	"message":     {"inbox", "comment", "mention", "reply", "state"},
	"flag":        {"follow", "follow_up", "state", "inbox", "set_inbox_state"},
	"follow":      {"follow_up", "state", "inbox", "set_inbox_state"},
	"followup":    {"follow_up", "state", "inbox", "set_inbox_state"},
	"triage":      {"inbox", "state", "follow_up"},
	"comment":     {"comment", "inbox", "reply", "hide"},
	"mention":     {"mention", "inbox", "lookup"},
	"tag":         {"mention", "lookup"},
	"review":      {"review", "inbox", "content_week"},
	"idea":        {"scratchpad", "idea", "plan", "writing"},
	"note":        {"scratchpad", "idea", "search"},
	"voice":       {"voice", "writing", "audio", "enhance"},
	"undo":        {"history", "undo"},
	"redo":        {"history", "redo"},
	"revert":      {"history", "undo"},
	"rollback":    {"history", "undo"},
	"export":      {"export", "render", "preflight", "job"},
	"render":      {"preview", "render", "export"},
	"preview":     {"preview", "storyboard", "render", "text_card"},
	"upload":      {"upload", "media", "import"},
	"import":      {"upload", "import", "media", "folder"},
	"photo":       {"media", "image", "upload"},
	"picture":     {"media", "image", "frame"},
	"alt":         {"alt_text", "media", "update_media"},
	"favorite":    {"favorite", "media", "library", "update_media"},
	"style":       {"style", "typography", "font", "palette"},
	"font":        {"style", "text", "typography"},
	"template":    {"library", "template"},
	"preset":      {"library", "motion", "caption", "color"},
	"preference":  {"preference", "rule"},
	"rule":        {"preference"},
	"folder":      {"folder", "listfolder", "importfolder", "organizefolder"},
	"organize":    {"organizefolder", "folder"},
	"organise":    {"organizefolder", "folder"},
	"crop":        {"crop", "reframe", "transform"},
	"resize":      {"resize", "canvas", "transform", "prepare"},
	"animate":     {"keyframe", "motion"},
	"animation":   {"keyframe", "motion"},
	"keyframe":    {"keyframe"},
	"scene":       {"scene", "visual"},
	"workout":     {"media_parts", "timer", "assemble"},
	"publish":     {"publish", "post", "schedule"},
	"unschedule":  {"cancel", "post"},
	"draft":       {"post", "create", "scratchpad"},
	"account":     {"account", "provider"},
	"platform":    {"provider", "account", "capabilit"},
	"retry":       {"retry", "failed", "variant"},
	"resend":      {"retry", "failed", "variant"},
	"failed":      {"retry", "failed", "event", "job"},
}

// mcpOutOfScopeTerms names clearly external domains OpenPost never handles so
// search refuses instead of guessing a misleading mutation.
var mcpOutOfScopeTerms = map[string]bool{
	"appointment": true,
	"backup":      true,
	"bank":        true,
	"database":    true,
	"email":       true,
	"flight":      true,
	"hotel":       true,
	"invoice":     true,
	"kubernetes":  true,
	"payroll":     true,
	"spreadsheet": true,
	"sql":         true,
	"ssh":         true,
}

var mcpSearchFillerWords = map[string]bool{
	"a": true, "about": true, "all": true, "an": true, "and": true, "any": true,
	"are": true, "as": true, "at": true, "be": true, "best": true, "by": true,
	"can": true, "could": true, "direct": true, "do": true, "for": true,
	"from": true, "half": true, "have": true, "how": true, "i": true, "in": true,
	"into": true, "is": true, "it": true, "its": true, "just": true, "last": true,
	"me": true, "my": true, "need": true, "of": true, "on": true, "one": true,
	"openpost": true, "or": true, "out": true, "please": true, "some": true,
	"that": true, "the": true, "their": true, "them": true, "there": true,
	"this": true, "to": true, "up": true, "using": true, "want": true,
	"what": true, "when": true, "where": true, "with": true, "would": true,
}

func mcpHasSibilantES(word string) bool {
	for _, suffix := range []string{"ses", "ches", "shes", "xes"} {
		if strings.HasSuffix(word, suffix) {
			return true
		}
	}
	return false
}

func mcpStemWord(word string) string {
	if len(word) <= 3 || strings.ContainsAny(word, "._") {
		return word
	}
	if strings.HasSuffix(word, "ies") && len(word) > 4 {
		return word[:len(word)-3] + "y"
	}
	if strings.HasSuffix(word, "ing") && len(word) > 5 {
		base := word[:len(word)-3]
		if len(base) >= 2 && base[len(base)-1] == base[len(base)-2] {
			return base[:len(base)-1]
		}
		return base
	}
	if len(word) > 4 && mcpHasSibilantES(word) {
		return word[:len(word)-2]
	}
	if strings.HasSuffix(word, "s") && !strings.HasSuffix(word, "ss") && !strings.HasSuffix(word, "us") {
		return word[:len(word)-1]
	}
	return word
}

func mcpTokenizeText(text string, dropFiller bool) []string {
	parts := strings.FieldsFunc(strings.ToLower(text), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r) && r != '_' && r != '.'
	})
	tokens := make([]string, 0, len(parts)*2)
	seen := map[string]bool{}
	add := func(tok string) {
		if tok == "" || (dropFiller && mcpSearchFillerWords[tok]) {
			return
		}
		if !seen[tok] {
			seen[tok] = true
			tokens = append(tokens, tok)
		}
	}
	for _, part := range parts {
		if dropFiller && mcpSearchFillerWords[part] {
			continue
		}
		add(part)
		stem := mcpStemWord(part)
		add(stem)
		// Also split snake_case / dot.case / camelCase into sub-tokens.
		if strings.ContainsAny(part, "._") {
			for _, sub := range strings.FieldsFunc(part, func(r rune) bool { return r == '_' || r == '.' }) {
				add(sub)
				add(mcpStemWord(sub))
			}
		}
	}
	return tokens
}

func isMCPGroupListQuery(query string) bool {
	cleaned := strings.ToLower(strings.TrimSpace(query))
	cleaned = strings.Trim(cleaned, "?!.")
	if strings.Contains(cleaned, ".") {
		return false
	}
	switch cleaned {
	case "", "groups", "group", "list groups", "all groups", "tool groups", "available groups",
		"what groups", "what groups are there", "what tool groups are there", "show groups",
		"categories", "list categories", "what categories are there", "what can you do",
		"what tools are there", "what tools do you have":
		return true
	}
	words := mcpSearchTerms(cleaned)
	hasGroup := false
	for _, w := range words {
		if w == "group" || w == "groups" || w == "category" || w == "categories" {
			hasGroup = true
		}
	}
	return hasGroup && len(words) <= 3
}

func mcpGroupListResponse(allowedModes []mcpOperationMode) map[string]any {
	counts := map[mcpToolGroup]int{}
	for _, op := range mcpOperationCatalog() {
		if !mcpOperationModeAllowed(op.Mode, allowedModes) {
			continue
		}
		counts[op.Group]++
	}
	groups := make([]map[string]any, 0, len(mcpToolGroups))
	lines := make([]string, 0, len(mcpToolGroups)+1)
	lines = append(lines, "OpenPost MCP tool groups (pass group to search_operations or ?tools=<group> on /mcp):")
	for _, info := range mcpToolGroups {
		count := counts[info.Name]
		entry := map[string]any{
			"name":        string(info.Name),
			"label":       info.Label,
			"description": info.Description,
			"tool_count":  count,
		}
		suffix := ""
		if info.RequiresOpenEditor {
			entry["requires_open_editor"] = true
			suffix = " [needs open editor]"
		}
		groups = append(groups, entry)
		lines = append(lines, fmt.Sprintf("- %s (%d tools%s): %s", info.Name, count, suffix, info.Description))
	}
	return map[string]any{
		"content": []mcpContent{{Type: "text", Text: strings.Join(lines, "\n")}},
		"structuredContent": map[string]any{
			"operations": []map[string]any{},
			"groups":     groups,
		},
	}
}

func mcpVideoCommandDoc(cmd mcpVideoCommandInfo, includeSchema bool) map[string]any {
	desc := strings.TrimSpace(cmd.Description)
	howTo := fmt.Sprintf("Run via video_edit with actions: [{\"kind\": %q, \"args\": {...}}].", cmd.ID)
	if cmd.Exclusive {
		howTo += " Must be the only action in its batch."
	}
	howTo += " Requires an open Video Editor tab."
	if desc != "" {
		desc = desc + " " + howTo
	} else {
		desc = howTo
	}
	doc := map[string]any{
		"kind":                 "video_command",
		"name":                 cmd.ID,
		"title":                cmd.Label,
		"group":                string(mcpGroupVideo),
		"description":          desc,
		"executionTool":        string(mcpOperationExecute),
		"via_tool":             "video_edit",
		"requires_open_editor": true,
	}
	if cmd.Exclusive {
		doc["exclusive"] = true
	}
	if includeSchema {
		doc["argsSchema"] = cmd.ArgsSchema
	} else {
		doc["schema_omitted"] = true
	}
	return doc
}

func mcpVideoActionDoc(action mcpVideoActionInfo, includeSchema bool) map[string]any {
	desc := strings.TrimSpace(action.Description)
	var howTo string
	if action.RequiresTarget {
		howTo = fmt.Sprintf("Run via video_edit with actions: [{\"kind\": %q, \"target_id\": \"<item_id>\", \"value\": {...}}]. Requires an open Video Editor tab.", action.Kind)
	} else {
		howTo = fmt.Sprintf("Run via video_edit with actions: [{\"kind\": %q, \"value\": {...}}]. Requires an open Video Editor tab.", action.Kind)
	}
	if desc != "" {
		desc = desc + " " + howTo
	} else {
		desc = howTo
	}
	doc := map[string]any{
		"kind":                 "video_action",
		"name":                 action.Kind,
		"title":                action.Title,
		"group":                string(mcpGroupVideo),
		"description":          desc,
		"executionTool":        string(mcpOperationExecute),
		"via_tool":             "video_edit",
		"requires_open_editor": true,
	}
	if includeSchema {
		doc["actionSchema"] = action.Schema
	} else {
		doc["schema_omitted"] = true
	}
	return doc
}

func mcpOperationSearchDoc(operation mcpOperationDefinition, includeInputSchema, includeOutputSchema bool) map[string]any {
	tool := operation.Descriptor
	doc := map[string]any{
		"name":          tool["name"],
		"title":         tool["title"],
		"group":         string(operation.Group),
		"description":   mcpCompactSearchDescription(stringValue(tool["description"])),
		"annotations":   tool["annotations"],
		"executionTool": string(operation.Mode),
	}
	if operation.RequiresEditor {
		doc["requires_open_editor"] = true
	}
	if includeInputSchema {
		doc["inputSchema"] = tool["inputSchema"]
		if includeOutputSchema {
			if out, ok := tool["outputSchema"]; ok && out != nil {
				doc["outputSchema"] = out
			}
		}
	} else {
		doc["schema_omitted"] = true
	}
	return doc
}

func mcpCompactSearchDescription(desc string) string {
	desc = strings.Join(strings.Fields(desc), " ")
	if len(desc) <= 240 {
		return desc
	}
	cutoff := 240
	if idx := strings.LastIndex(desc[:cutoff], ". "); idx > 80 {
		return desc[:idx+1]
	}
	return desc[:cutoff-3] + "..."
}

type mcpSearchableDoc struct {
	order       int
	isCommand   bool
	isAction    bool
	operation   mcpOperationDefinition
	command     mcpVideoCommandInfo
	action      mcpVideoActionInfo
	nameLower   string
	nameTokens  map[string]bool
	titleTokens map[string]bool
	bodyTokens  map[string]bool
	propTokens  map[string]bool
	allTokens   map[string]bool
	fullText    string
}

func mcpBuildSearchableOp(order int, op mcpOperationDefinition) mcpSearchableDoc {
	name := stringValue(op.Descriptor["name"])
	title := stringValue(op.Descriptor["title"])
	desc := stringValue(op.Descriptor["description"])
	keywords := mcpOperationKeywords[name]
	propNames := mcpSchemaPropertyNames(op.Descriptor["inputSchema"])

	d := mcpSearchableDoc{
		order:       order,
		operation:   op,
		nameLower:   strings.ToLower(name),
		nameTokens:  mcpTokenSet(name),
		titleTokens: mcpTokenSet(title),
		bodyTokens:  mcpTokenSet(desc + " " + string(op.Group) + " " + keywords),
		propTokens:  mcpTokenSet(propNames),
		allTokens:   map[string]bool{},
		fullText:    strings.ToLower(name + " " + title + " " + desc + " " + string(op.Group) + " " + keywords + " " + propNames),
	}
	for _, set := range []map[string]bool{d.nameTokens, d.titleTokens, d.bodyTokens, d.propTokens} {
		for tok := range set {
			d.allTokens[tok] = true
		}
	}
	return d
}

func mcpBuildSearchableCmd(order int, cmd mcpVideoCommandInfo) mcpSearchableDoc {
	propNames := mcpSchemaPropertyNames(cmd.ArgsSchema)
	keywords := strings.Join(cmd.Keywords, " ")
	d := mcpSearchableDoc{
		order:       order,
		isCommand:   true,
		command:     cmd,
		nameLower:   strings.ToLower(cmd.ID),
		nameTokens:  mcpTokenSet(cmd.ID),
		titleTokens: mcpTokenSet(cmd.Label),
		bodyTokens:  mcpTokenSet(cmd.Description + " video " + keywords),
		propTokens:  mcpTokenSet(propNames),
		allTokens:   map[string]bool{},
		fullText:    strings.ToLower(cmd.ID + " " + cmd.Label + " " + cmd.Description + " video " + keywords + " " + propNames),
	}
	for _, set := range []map[string]bool{d.nameTokens, d.titleTokens, d.bodyTokens, d.propTokens} {
		for tok := range set {
			d.allTokens[tok] = true
		}
	}
	return d
}

func mcpBuildSearchableAction(order int, action mcpVideoActionInfo) mcpSearchableDoc {
	var valueSchema any
	if props, ok := action.Schema["properties"].(map[string]any); ok {
		valueSchema = props["value"]
	}
	propNames := mcpSchemaPropertyNames(valueSchema)
	d := mcpSearchableDoc{
		order:       order,
		isAction:    true,
		action:      action,
		nameLower:   strings.ToLower(action.Kind),
		nameTokens:  mcpTokenSet(action.Kind),
		titleTokens: mcpTokenSet(action.Title),
		bodyTokens:  mcpTokenSet(action.Description + " video " + action.Keywords),
		propTokens:  mcpTokenSet(propNames),
		allTokens:   map[string]bool{},
		fullText:    strings.ToLower(action.Kind + " " + action.Title + " " + action.Description + " video " + action.Keywords + " " + propNames),
	}
	for _, set := range []map[string]bool{d.nameTokens, d.titleTokens, d.bodyTokens, d.propTokens} {
		for tok := range set {
			d.allTokens[tok] = true
		}
	}
	return d
}

func mcpTokenSet(text string) map[string]bool {
	set := map[string]bool{}
	for _, tok := range mcpTokenizeText(text, false) {
		set[tok] = true
	}
	return set
}

func mcpSchemaPropertyNames(raw any) string {
	schema, ok := raw.(map[string]any)
	if !ok {
		return ""
	}
	props, ok := schema["properties"].(map[string]any)
	if !ok {
		return ""
	}
	names := make([]string, 0, len(props))
	for k := range props {
		names = append(names, k)
	}
	return strings.Join(names, " ")
}

type mcpSearchCandidate struct {
	order       int
	score       float64
	matched     int
	isCommand   bool
	isAction    bool
	operation   mcpOperationDefinition
	command     mcpVideoCommandInfo
	action      mcpVideoActionInfo
	exactTarget bool
}

func mcpSearchQueryRefused(rawQuery string, queryTerms []string) bool {
	// Refuse if any term names a clearly out-of-scope external domain.
	for _, tok := range mcpTokenizeText(rawQuery, false) {
		if mcpOutOfScopeTerms[tok] || mcpOutOfScopeTerms[mcpStemWord(tok)] {
			return true
		}
	}
	// Refuse bare generic action verbs with no OpenPost object (such as "delete").
	if len(queryTerms) == 0 {
		return true
	}
	hasObjectOrIntent := false
	for _, term := range queryTerms {
		if mcpSearchAction(term) == "" && !mcpSearchGenericTerm(term) {
			hasObjectOrIntent = true
			break
		}
		if mcpStandaloneIntentWord(term) {
			hasObjectOrIntent = true
			break
		}
	}
	return !hasObjectOrIntent
}

func mcpQueryRequestsMutation(query string) bool {
	fields := strings.FieldsFunc(query, func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r) && r != '_'
	})
	if len(fields) == 0 {
		return false
	}
	switch mcpSearchAction(fields[0]) {
	case "create", "update", "delete", "reply", "cancel", "hide", "publish", "schedule", "upload":
		return true
	default:
		return false
	}
}

func mcpStandaloneIntentWord(term string) bool {
	switch term {
	case "cut", "trim", "split", "crop", "lut", "grade", "caption", "subtitle",
		"transcribe", "transcript", "undo", "redo", "export", "schedule", "plan",
		"assemble", "slot", "metrics", "analytics", "qr", "scratchpad":
		return true
	default:
		return false
	}
}

type mcpOperationSearchInput struct {
	Query       string `json:"query"`
	Group       string `json:"group"`
	Limit       int    `json:"limit"`
	WorkspaceID string `json:"workspace_id"`
	SessionID   string `json:"session_id"`
}

func parseMCPSearchInput(args map[string]any) (mcpOperationSearchInput, *mcpError) {
	var input mcpOperationSearchInput
	if err := decodeMCPArguments(args, &input); err != nil {
		return input, &mcpError{Code: -32602, Message: "invalid search arguments"}
	}
	input.Query = strings.TrimSpace(input.Query)
	input.Group = strings.ToLower(strings.TrimSpace(input.Group))
	if input.Group != "" && !mcpValidToolGroup(mcpToolGroup(input.Group)) {
		return input, &mcpError{
			Code:    -32602,
			Message: fmt.Sprintf("unknown group %q; valid groups are: %s", input.Group, strings.Join(mcpValidToolGroupNames(), ", ")),
		}
	}
	if input.Limit == 0 {
		input.Limit = 5
	}
	if input.Limit < 1 || input.Limit > 10 {
		return input, &mcpError{Code: -32602, Message: "limit must be between 1 and 10"}
	}
	return input, nil
}

func buildMCPSearchCorpus(input mcpOperationSearchInput, allowedModes []mcpOperationMode) []mcpSearchableDoc {
	catalog := mcpOperationCatalog()
	commands, actions := mcpEmbeddedVideoCatalog()
	corpus := make([]mcpSearchableDoc, 0, len(catalog)+len(commands)+len(actions))
	for idx, op := range catalog {
		if !mcpOperationModeAllowed(op.Mode, allowedModes) {
			continue
		}
		if input.Group != "" && string(op.Group) != input.Group {
			continue
		}
		corpus = append(corpus, mcpBuildSearchableOp(idx, op))
	}
	if mcpOperationModeAllowed(mcpOperationExecute, allowedModes) && (input.Group == "" || input.Group == string(mcpGroupVideo)) {
		baseOrder := len(catalog)
		for idx, cmd := range commands {
			corpus = append(corpus, mcpBuildSearchableCmd(baseOrder+idx, cmd))
		}
		actionBase := baseOrder + len(commands)
		for idx, action := range actions {
			corpus = append(corpus, mcpBuildSearchableAction(actionBase+idx, action))
		}
	}
	return corpus
}

func rankMCPSearchCandidates(query string, queryTerms []string, corpus []mcpSearchableDoc) []mcpSearchCandidate {
	docFreq := map[string]int{}
	for _, doc := range corpus {
		for tok := range doc.allTokens {
			docFreq[tok]++
		}
	}
	corpusN := float64(max(len(corpus), 1))
	idf := func(tok string) float64 {
		df := docFreq[tok]
		if df == 0 {
			return 2.5
		}
		return 1.0 + math.Log((corpusN+1.0)/(float64(df)+0.5))
	}

	aliasTarget := mcpJoinedToolAliases[query]
	candidates := make([]mcpSearchCandidate, 0, 16)
	for _, doc := range corpus {
		score, matched, exact := mcpScoreSearchDoc(query, aliasTarget, queryTerms, doc, idf)
		if score > 0 {
			candidates = append(candidates, mcpSearchCandidate{
				order:       doc.order,
				score:       score,
				matched:     matched,
				isCommand:   doc.isCommand,
				isAction:    doc.isAction,
				operation:   doc.operation,
				command:     doc.command,
				action:      doc.action,
				exactTarget: exact,
			})
		}
	}
	sort.SliceStable(candidates, func(i, j int) bool {
		if candidates[i].score == candidates[j].score {
			return candidates[i].order < candidates[j].order
		}
		return candidates[i].score > candidates[j].score
	})
	return candidates
}

func formatMCPSearchResponse(query string, queryTerms []string, candidates []mcpSearchCandidate, limit int) map[string]any {
	strongThreshold := 4.0
	if len(queryTerms) >= 2 {
		strongThreshold = 5.5
	}
	weakOnly := len(candidates) > 0 && candidates[0].score < strongThreshold && !candidates[0].exactTarget
	maxReturn := limit
	if weakOnly && maxReturn > 3 {
		maxReturn = 3
	}
	if len(candidates) > maxReturn {
		candidates = candidates[:maxReturn]
	}

	operations := mcpBuildBoundedSearchResults(candidates)
	groupList := strings.Join(mcpValidToolGroupNames(), ", ")
	structured := map[string]any{
		"operations": operations,
	}
	var message string
	switch {
	case len(operations) == 0:
		message = fmt.Sprintf("No matching OpenPost operations found for %q. Try 2 to 4 plain words or filter by group (%s).", query, groupList)
	case weakOnly:
		note := fmt.Sprintf("Only close matches found for %q; try 2 to 4 plain words or a group filter (%s).", query, groupList)
		structured["note"] = note
		message = note
	default:
		message = fmt.Sprintf("Found %d OpenPost operation(s) for %q.", len(operations), query)
	}
	return map[string]any{
		"content":           []mcpContent{{Type: "text", Text: message}},
		"structuredContent": structured,
	}
}

func mcpEmptySearchResult(message string) map[string]any {
	return map[string]any{
		"content": []mcpContent{{Type: "text", Text: message}},
		"structuredContent": map[string]any{
			"operations": []map[string]any{},
		},
	}
}

func (h *MCPHandler) searchMCPOperations(_ context.Context, _ string, args map[string]any, allowedModes ...mcpOperationMode) (any, *mcpError) {
	input, rpcErr := parseMCPSearchInput(args)
	if rpcErr != nil {
		return nil, rpcErr
	}
	if input.Group == "" && isMCPGroupListQuery(input.Query) {
		return mcpGroupListResponse(allowedModes), nil
	}
	if input.Query == "" && input.Group != "" {
		return mcpBrowseGroupOperations(mcpToolGroup(input.Group), input.Limit, allowedModes), nil
	}

	query := strings.ToLower(input.Query)
	queryTerms := mcpQueryBaseTerms(query)
	if !mcpOperationModeAllowed(mcpOperationExecute, allowedModes) && mcpQueryRequestsMutation(query) {
		return mcpEmptySearchResult("This connection is read-only (mcp:read) and cannot run state-changing operations."), nil
	}
	if mcpSearchQueryRefused(query, queryTerms) {
		return mcpEmptySearchResult(fmt.Sprintf("No matching OpenPost operations found for %q. Available groups: %s.", input.Query, strings.Join(mcpValidToolGroupNames(), ", "))), nil
	}

	corpus := buildMCPSearchCorpus(input, allowedModes)
	candidates := rankMCPSearchCandidates(query, queryTerms, corpus)
	return formatMCPSearchResponse(input.Query, queryTerms, candidates, input.Limit), nil
}

func mcpQueryBaseTerms(query string) []string {
	parts := strings.FieldsFunc(query, func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r) && r != '_' && r != '.'
	})
	terms := make([]string, 0, len(parts))
	seen := map[string]bool{}
	for _, p := range parts {
		if mcpSearchFillerWords[p] {
			continue
		}
		stem := mcpStemWord(p)
		if stem == "" || mcpSearchFillerWords[stem] {
			continue
		}
		if !seen[stem] {
			seen[stem] = true
			terms = append(terms, stem)
		}
	}
	return terms
}

func mcpScoreSearchDoc(query, aliasTarget string, queryTerms []string, doc mcpSearchableDoc, idf func(string) float64) (float64, int, bool) {
	if query == doc.nameLower {
		return 1000, len(queryTerms), true
	}
	if aliasTarget != "" && doc.nameLower == aliasTarget {
		return 950, len(queryTerms), true
	}

	score := 0.0
	matched := 0
	if len(query) >= 3 && strings.Contains(doc.nameLower, query) {
		score += 40
	}

	for _, term := range queryTerms {
		termScore := mcpScoreTermInDoc(term, doc, idf(term))
		if syns, ok := mcpSearchSynonyms[term]; ok {
			for _, syn := range syns {
				if syn == term {
					continue
				}
				synScore := mcpScoreTermInDoc(syn, doc, idf(syn)) * 0.65
				if synScore > termScore {
					termScore = synScore
				}
			}
		}
		if termScore > 0 {
			matched++
			score += termScore
		}
	}
	if matched == 0 {
		return 0, 0, false
	}
	// Coverage bonus rewards candidates matching more of the query's distinct concepts.
	if len(queryTerms) > 1 {
		coverage := float64(matched) / float64(len(queryTerms))
		score *= 0.6 + 0.8*coverage
	}
	return score, matched, false
}

func mcpScoreTermInDoc(term string, doc mcpSearchableDoc, weight float64) float64 {
	if doc.nameTokens[term] {
		return 6.0 * weight
	}
	if doc.titleTokens[term] {
		return 3.8 * weight
	}
	if doc.bodyTokens[term] {
		return 2.2 * weight
	}
	if doc.propTokens[term] {
		return 1.5 * weight
	}
	// Prefix match for stems like "capabilit" or "remov".
	if len(term) >= 4 {
		for tok := range doc.nameTokens {
			if strings.HasPrefix(tok, term) {
				return 4.5 * weight
			}
		}
		for tok := range doc.titleTokens {
			if strings.HasPrefix(tok, term) {
				return 2.8 * weight
			}
		}
		if strings.Contains(doc.fullText, term) {
			return 1.2 * weight
		}
	}
	return 0
}

func mcpBrowseGroupOperations(group mcpToolGroup, limit int, allowedModes []mcpOperationMode) map[string]any {
	candidates := make([]mcpSearchCandidate, 0, limit)
	for idx, op := range mcpOperationCatalog() {
		if op.Group != group || !mcpOperationModeAllowed(op.Mode, allowedModes) {
			continue
		}
		candidates = append(candidates, mcpSearchCandidate{order: idx, score: 1, operation: op})
		if len(candidates) >= limit {
			break
		}
	}
	operations := mcpBuildBoundedSearchResults(candidates)
	return map[string]any{
		"content": []mcpContent{{Type: "text", Text: fmt.Sprintf("Showing %d operation(s) in group %q.", len(operations), group)}},
		"structuredContent": map[string]any{
			"operations": operations,
		},
	}
}

func mcpSummarizeOversizedSchema(schema map[string]any) map[string]any {
	summary := map[string]any{"type": "object"}
	if req, ok := schema["required"]; ok {
		summary["required"] = req
	}
	props, _ := schema["properties"].(map[string]any)
	compactProps := make(map[string]any, len(props))
	for name, raw := range props {
		propMap, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		entry := map[string]any{}
		if t, ok := propMap["type"]; ok {
			entry["type"] = t
		}
		if d, ok := propMap["description"]; ok {
			entry["description"] = d
		}
		compactProps[name] = entry
	}
	summary["properties"] = compactProps
	return summary
}

func mcpTrimSearchDocsToBudget(docs []map[string]any) {
	sizeOf := func() int {
		raw, _ := json.Marshal(map[string]any{"operations": docs})
		return len(raw)
	}
	for i := len(docs) - 1; i >= 0 && sizeOf() > mcpSearchMaxBytes; i-- {
		delete(docs[i], "outputSchema")
	}
	for i := len(docs) - 1; i >= 1 && sizeOf() > mcpSearchMaxBytes; i-- {
		delete(docs[i], "inputSchema")
		delete(docs[i], "argsSchema")
		delete(docs[i], "actionSchema")
		docs[i]["schema_omitted"] = true
	}
	if len(docs) > 0 && sizeOf() > mcpSearchMaxBytes {
		for _, key := range []string{"inputSchema", "argsSchema", "actionSchema"} {
			if schema, ok := docs[0][key].(map[string]any); ok {
				docs[0][key] = mcpSummarizeOversizedSchema(schema)
				docs[0]["schema_summarized"] = true
				break
			}
		}
	}
}

// mcpBuildBoundedSearchResults includes schemas only for the top few results
// and keeps the serialized search payload under ~2,500 tokens.
func mcpBuildBoundedSearchResults(candidates []mcpSearchCandidate) []map[string]any {
	docs := make([]map[string]any, 0, len(candidates))
	for i, c := range candidates {
		includeSchema := i < mcpSearchSchemaTopN
		includeOutput := i == 0 && c.exactTarget
		if c.isCommand {
			docs = append(docs, mcpVideoCommandDoc(c.command, includeSchema))
			continue
		}
		if c.isAction {
			docs = append(docs, mcpVideoActionDoc(c.action, includeSchema))
			continue
		}
		if includeSchema && !includeOutput {
			if out, ok := c.operation.Descriptor["outputSchema"]; ok && out != nil {
				if raw, err := json.Marshal(out); err == nil && len(raw) <= 1200 {
					includeOutput = true
				}
			}
		}
		docs = append(docs, mcpOperationSearchDoc(c.operation, includeSchema, includeOutput))
	}
	mcpTrimSearchDocsToBudget(docs)
	return docs
}

// mcpListedToolDescriptor prepares a tool descriptor for tools/list, omitting
// large output schemas (kept in search_operations and runtime validation).
func mcpListedToolDescriptor(tool map[string]any) map[string]any {
	cloned := make(map[string]any, len(tool))
	for k, v := range tool {
		cloned[k] = v
	}
	if out, ok := cloned["outputSchema"]; ok && out != nil {
		if raw, err := json.Marshal(out); err == nil && len(raw) > mcpListedOutputSchemaMaxBytes {
			delete(cloned, "outputSchema")
		}
	}
	return cloned
}
