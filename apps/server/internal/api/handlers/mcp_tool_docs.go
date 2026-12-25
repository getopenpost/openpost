package handlers

import (
	"fmt"
	"sort"
	"strings"
)

// MCPToolDoc is the public description of one MCP tool, used to generate the
// docs tool reference from the same descriptors clients receive.
type MCPToolDoc struct {
	Name        string
	Title       string
	Description string
	// FullAccess is true when the tool changes state and needs mcp:full.
	FullAccess bool
	// External is true when the tool reaches a social network or another
	// outside service.
	External  bool
	Group     string
	Core      bool
	Arguments []MCPToolArgumentDoc
	// Compact is true for the routing and widget tools of /mcp/code.
	Compact bool
}

// MCPToolGroupDoc describes one MCP tool group for docs generation.
type MCPToolGroupDoc struct {
	Name               string
	Label              string
	Description        string
	RequiresOpenEditor bool
}

// MCPToolGroupDocs returns the ordered list of MCP tool groups.
func MCPToolGroupDocs() []MCPToolGroupDoc {
	out := make([]MCPToolGroupDoc, 0, len(mcpToolGroups))
	for _, g := range mcpToolGroups {
		out = append(out, MCPToolGroupDoc{
			Name:               string(g.Name),
			Label:              g.Label,
			Description:        g.Description,
			RequiresOpenEditor: g.RequiresOpenEditor,
		})
	}
	return out
}

// MCPToolArgumentDoc describes one top-level input property.
type MCPToolArgumentDoc struct {
	Name        string
	Type        string
	Required    bool
	Description string
	Enum        []string
}

// MCPToolDocs lists every canonical operation tool, then the routing and
// widget tools.
func MCPToolDocs() []MCPToolDoc {
	docs := make([]MCPToolDoc, 0, len(mcpOperationCatalog())+6)
	for _, operation := range mcpOperationCatalog() {
		doc := mcpToolDocFrom(operation.Descriptor, operation.Mode == mcpOperationExecute, false)
		doc.Group = string(operation.Group)
		doc.Core = operation.Core
		docs = append(docs, doc)
	}
	for _, tool := range mcpAdvertisedTools() {
		name, _ := tool["name"].(string)
		full := name == mcpToolExecute || name == mcpToolCreateTicket
		docs = append(docs, mcpToolDocFrom(tool, full, true))
	}
	return docs
}

func mcpToolDocFrom(tool map[string]any, fullAccess, compact bool) MCPToolDoc {
	doc := MCPToolDoc{
		Name:        stringValue(tool["name"]),
		Title:       stringValue(tool["title"]),
		Description: stringValue(tool["description"]),
		FullAccess:  fullAccess,
		Compact:     compact,
	}
	if annotations, ok := tool["annotations"].(map[string]any); ok {
		doc.External, _ = annotations["openWorldHint"].(bool)
	}
	schema, _ := tool["inputSchema"].(map[string]any)
	properties, _ := schema["properties"].(map[string]any)
	required := map[string]bool{}
	switch values := schema["required"].(type) {
	case []string:
		for _, value := range values {
			required[value] = true
		}
	case []any:
		for _, value := range values {
			required[stringValue(value)] = true
		}
	}
	for name, raw := range properties {
		property, _ := raw.(map[string]any)
		doc.Arguments = append(doc.Arguments, MCPToolArgumentDoc{
			Name:        name,
			Type:        mcpSchemaTypeLabel(property),
			Required:    required[name],
			Description: stringValue(property["description"]),
			Enum:        mcpSchemaEnum(property),
		})
	}
	sort.Slice(doc.Arguments, func(i, j int) bool {
		if doc.Arguments[i].Required != doc.Arguments[j].Required {
			return doc.Arguments[i].Required
		}
		return doc.Arguments[i].Name < doc.Arguments[j].Name
	})
	return doc
}

func stringValue(value any) string {
	text, _ := value.(string)
	return text
}

func mcpSchemaTypeLabel(property map[string]any) string {
	switch kind := property["type"].(type) {
	case string:
		if kind == "array" {
			if items, ok := property["items"].(map[string]any); ok {
				if inner := mcpSchemaTypeLabel(items); inner != "" {
					return inner + "[]"
				}
			}
		}
		return kind
	case []string:
		return strings.Join(kind, " or ")
	case []any:
		parts := make([]string, 0, len(kind))
		for _, part := range kind {
			parts = append(parts, fmt.Sprint(part))
		}
		return strings.Join(parts, " or ")
	}
	if _, ok := property["oneOf"]; ok {
		return "one of several shapes"
	}
	if _, ok := property["anyOf"]; ok {
		return "one of several shapes"
	}
	return ""
}

func mcpSchemaEnum(property map[string]any) []string {
	switch values := property["enum"].(type) {
	case []string:
		return append([]string(nil), values...)
	case []any:
		out := make([]string, 0, len(values))
		for _, value := range values {
			out = append(out, fmt.Sprint(value))
		}
		return out
	}
	return nil
}
