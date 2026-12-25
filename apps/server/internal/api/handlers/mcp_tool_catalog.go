package handlers

import (
	"context"
	"strings"
	"unicode"
)

func mcpAdvertisedTools() []map[string]any {
	return []map[string]any{
		mcpSearchTool(),
		mcpQueryTool(),
		mcpExecuteTool(),
		mcpRenderSchedulerWidgetTool(),
		mcpRenderLocalUploadTool(),
		mcpCreateLocalUploadTicketTool(),
	}
}

// mcpSearchToolsForScope is the progressive-discovery surface: the
// search/query/execute trio plus the Apps widgets.
func mcpSearchToolsForScope(scope string) []map[string]any {
	tools := mcpAdvertisedTools()
	readOnly := mcpScopeIsReadOnly(scope)
	listed := make([]map[string]any, 0, len(tools))
	for _, tool := range tools {
		if readOnly && (tool["name"] == mcpToolExecute || tool["name"] == mcpToolCreateTicket) {
			continue
		}
		listed = append(listed, mcpListedToolDescriptor(tool))
	}
	return listed
}

// mcpOperationsForSelection selects canonical operations matching the parsed
// ?tools=... query and caller scope. Without ?tools= it returns core operations;
// with ?tools=all it returns every canonical operation; with named groups it
// returns core plus every operation in those groups.
func mcpOperationsForSelection(scope string, selection mcpToolsSelection) []map[string]any {
	readOnly := mcpScopeIsReadOnly(scope)
	catalog := mcpOperationCatalog()
	tools := make([]map[string]any, 0, len(catalog))
	for _, operation := range catalog {
		if readOnly && operation.Mode != mcpOperationQuery {
			continue
		}
		include := false
		switch {
		case selection.All:
			include = true
		case selection.Explicit:
			include = operation.Core || selection.Groups[operation.Group]
		default:
			include = operation.Core
		}
		if include {
			tools = append(tools, mcpListedToolDescriptor(operation.Descriptor))
		}
	}
	return tools
}

func (h *MCPHandler) mcpAdvertisedToolsForScope(scope string, mode mcpToolMode) []map[string]any {
	if mode == mcpToolModeSearch {
		return mcpSearchToolsForScope(scope)
	}
	selection := mcpToolsSelection{}
	if mode == mcpToolModeBoth {
		selection = mcpToolsSelection{Explicit: true, All: true}
	}
	tools := mcpOperationsForSelection(scope, selection)
	return append(tools, mcpSearchToolsForScope(scope)...)
}

func (h *MCPHandler) mcpAdvertisedToolsForSelection(scope string, mode mcpToolMode, selection mcpToolsSelection) []map[string]any {
	if !selection.Explicit {
		return h.mcpAdvertisedToolsForScope(scope, mode)
	}
	tools := mcpOperationsForSelection(scope, selection)
	return append(tools, mcpSearchToolsForScope(scope)...)
}

func mcpSearchTool() map[string]any {
	return mcpToolDescriptor(map[string]any{
		"name":  mcpToolSearch,
		"title": "Search OpenPost operations",
		"description": "Search OpenPost operations and connected Video Editor commands (such as timeline.assemble or color.lut). " +
			"Ask 'what groups are there' to list tool groups, filter by group, or search by task. Returns short results with schemas for top matches.",
		"inputSchema": map[string]any{
			"type": "object",
			"properties": map[string]any{
				"query": map[string]any{
					"type":        "string",
					"description": "Plain-language task, operation name, Video Editor command, or 'what groups are there'. Optional when group is set.",
				},
				"group": map[string]any{
					"type":        "string",
					"enum":        mcpValidToolGroupNames(),
					"description": "Optional tool group filter.",
				},
				"limit": map[string]any{
					"type":        "integer",
					"minimum":     1,
					"maximum":     10,
					"description": "Maximum matching results to return. Defaults to 5.",
				},
				"workspace_id": map[string]any{
					"type":        "string",
					"description": "Optional workspace ID for live Video Editor command discovery.",
				},
				"session_id": map[string]any{
					"type":        "string",
					"description": "Optional Video Editor session ID for live command discovery.",
				},
			},
			"additionalProperties": false,
		},
	}, mcpToolSafety{ReadOnly: true, Idempotent: true})
}

func mcpQueryTool() map[string]any {
	return mcpToolDescriptor(map[string]any{
		"name":        mcpToolQuery,
		"title":       "Query OpenPost",
		"description": "Run one guaranteed read-only operation returned by search_operations; use it to inspect OpenPost without changing state. Returns that operation's structured result and rejects every mutation.",
		"inputSchema": mcpDelegatedOperationInputSchema(
			"Exact read-only operation name returned by search_operations.",
			"Arguments matching the read-only operation input schema returned by search_operations.",
		),
	}, mcpToolSafety{ReadOnly: true, OpenWorld: true, Idempotent: true})
}

func mcpExecuteTool() map[string]any {
	return mcpToolDescriptor(map[string]any{
		"name":        mcpToolExecute,
		"title":       "Execute OpenPost mutation",
		"description": "Run one state-changing or external-action operation returned by search_operations; use it only after mutation approval. Returns that operation's structured result and rejects every read-only operation.",
		"inputSchema": mcpDelegatedOperationInputSchema(
			"Exact state-changing operation name returned by search_operations.",
			"Arguments matching the mutation input schema returned by search_operations.",
		),
	}, mcpToolSafety{Destructive: true, OpenWorld: true})
}

func mcpDelegatedOperationInputSchema(operationDescription, argumentsDescription string) map[string]any {
	return map[string]any{
		"type": "object",
		"properties": map[string]any{
			"operation": map[string]any{
				"type":        "string",
				"description": operationDescription,
			},
			"arguments": map[string]any{
				"type":                 "object",
				"description":          argumentsDescription,
				"properties":           map[string]any{},
				"additionalProperties": true,
			},
		},
		"required":             []string{"operation", "arguments"},
		"additionalProperties": false,
	}
}

func mcpPrepareInputSchema(schema map[string]any) {
	mcpPrepareInputSchemaDepth(schema, 0)
}

func mcpPrepareInputSchemaDepth(schema map[string]any, depth int) {
	if schema["type"] != "object" {
		return
	}
	properties, hasProperties := schema["properties"].(map[string]any)
	if !hasProperties {
		return
	}
	if _, ok := schema["required"]; !ok {
		schema["required"] = []string{}
	}
	if _, ok := schema["additionalProperties"]; !ok {
		schema["additionalProperties"] = false
	}
	for _, rawProperty := range properties {
		property, ok := rawProperty.(map[string]any)
		if !ok {
			continue
		}
		mcpPrepareNestedInputSchema(property, depth+1)
	}
}

func mcpPrepareNestedInputSchema(schema map[string]any, depth int) {
	switch schema["type"] {
	case "object":
		mcpPrepareInputSchemaDepth(schema, depth)
	case "array":
		if items, ok := schema["items"].(map[string]any); ok {
			mcpPrepareNestedInputSchema(items, depth)
		}
	}
}

// searchMCPOperations is a package-level helper for tests that run search
// without an active editor session.
func searchMCPOperations(args map[string]any, allowedModes ...mcpOperationMode) (any, *mcpError) {
	return (&MCPHandler{}).searchMCPOperations(context.Background(), "", args, allowedModes...)
}

func mcpOperationModeAllowed(mode mcpOperationMode, allowed []mcpOperationMode) bool {
	if len(allowed) == 0 {
		return true
	}
	for _, candidate := range allowed {
		if mode == candidate {
			return true
		}
	}
	return false
}

func mcpOperationDocument(operation mcpOperationDefinition) map[string]any {
	tool := operation.Descriptor
	return map[string]any{
		"name":          tool["name"],
		"title":         tool["title"],
		"description":   tool["description"],
		"inputSchema":   tool["inputSchema"],
		"outputSchema":  tool["outputSchema"],
		"annotations":   tool["annotations"],
		"executionTool": string(operation.Mode),
	}
}

func mcpSearchTerms(query string) []string {
	stopWords := map[string]bool{
		"a": true, "an": true, "and": true, "for": true, "in": true, "my": true,
		"of": true, "openpost": true, "or": true, "the": true, "to": true, "with": true,
		"all": true, "any": true, "are": true, "be": true, "by": true, "can": true,
		"could": true, "from": true, "is": true, "it": true, "its": true, "me": true,
		"need": true, "on": true, "please": true, "that": true, "this": true,
		"want": true, "would": true,
	}
	parts := strings.FieldsFunc(query, func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r) && r != '_'
	})
	terms := make([]string, 0, len(parts))
	for _, part := range parts {
		if !stopWords[part] {
			terms = append(terms, part)
		}
	}
	if len(terms) == 0 {
		return parts
	}
	return terms
}

func mcpSearchAction(term string) string {
	switch term {
	case "find", "get", "inspect", "list", "read", "review", "search", "show":
		return "read"
	case "create", "make":
		return "create"
	case "edit", "set", "update":
		return "update"
	case "remove", "delete":
		return "delete"
	case "respond", "reply":
		return "reply"
	case "check", "validate":
		return "validate"
	case "recommend", "suggest":
		return "suggest"
	case "cancel", "hide", "publish", "render", "schedule", "upload":
		return term
	default:
		return ""
	}
}

func mcpSearchGenericTerm(term string) bool {
	switch term {
	case "data", "detail", "details", "id", "info", "information", "item", "items",
		"operation", "operations", "result", "results", "status", "tool", "tools":
		return true
	default:
		return false
	}
}
