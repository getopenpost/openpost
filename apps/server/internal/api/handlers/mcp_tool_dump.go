package handlers

import (
	"encoding/json"
	"fmt"
	"strings"
)

// MCPToolDumpOptions selects which MCP tool listing to dump for tests and evals.
type MCPToolDumpOptions struct {
	Mode       string
	ToolsQuery string
	Scope      string
}

// MCPToolStat records the serialized size and approximate token count of one tool.
type MCPToolStat struct {
	Name              string `json:"name"`
	Bytes             int    `json:"bytes"`
	InputSchemaBytes  int    `json:"input_schema_bytes"`
	OutputSchemaBytes int    `json:"output_schema_bytes"`
	ApproxTokens      int    `json:"approx_tokens"`
}

// MCPToolDumpStats summarizes one MCP tools/list payload.
type MCPToolDumpStats struct {
	Mode         string        `json:"mode"`
	ToolsQuery   string        `json:"tools_query,omitempty"`
	Scope        string        `json:"scope"`
	Count        int           `json:"count"`
	TotalBytes   int           `json:"total_bytes"`
	ApproxTokens int           `json:"approx_tokens"`
	Tools        []MCPToolStat `json:"tools"`
}

// MCPToolListing returns the exact tools/list entries for a mode, optional tools
// query, and OAuth scope.
func MCPToolListing(opts MCPToolDumpOptions) ([]map[string]any, error) {
	scope := strings.TrimSpace(opts.Scope)
	if scope == "" {
		scope = mcpScopeFull
	}
	if !mcpScopeAllowed(scope) {
		return nil, fmt.Errorf("unsupported scope %q; use %s or %s", scope, mcpScopeRead, mcpScopeFull)
	}
	h := &MCPHandler{}
	mode := strings.ToLower(strings.TrimSpace(opts.Mode))
	switch mode {
	case "", "direct":
		h.SetToolMode(string(mcpToolModeDirect))
	case "search", "code":
		h.SetToolMode(string(mcpToolModeSearch))
	case "both":
		h.SetToolMode(string(mcpToolModeBoth))
	default:
		return nil, fmt.Errorf("unsupported mode %q; use direct, search, or both", opts.Mode)
	}
	selection, err := parseMCPToolsQuery(opts.ToolsQuery)
	if err != nil {
		return nil, err
	}
	return h.mcpAdvertisedToolsForSelection(scope, h.mcpActiveToolMode(), selection), nil
}

// MCPToolListingJSON encodes the tools/list response object as indented JSON.
func MCPToolListingJSON(opts MCPToolDumpOptions) ([]byte, error) {
	tools, err := MCPToolListing(opts)
	if err != nil {
		return nil, err
	}
	return json.MarshalIndent(map[string]any{"tools": tools}, "", "  ")
}

// MCPToolListingStats measures per-tool and total byte/token size for a listing.
func MCPToolListingStats(opts MCPToolDumpOptions) (MCPToolDumpStats, error) {
	tools, err := MCPToolListing(opts)
	if err != nil {
		return MCPToolDumpStats{}, err
	}
	mode := strings.TrimSpace(opts.Mode)
	if mode == "" {
		mode = "direct"
	}
	scope := strings.TrimSpace(opts.Scope)
	if scope == "" {
		scope = mcpScopeFull
	}
	payload, err := json.Marshal(map[string]any{"tools": tools})
	if err != nil {
		return MCPToolDumpStats{}, err
	}
	stats := MCPToolDumpStats{
		Mode:         mode,
		ToolsQuery:   strings.TrimSpace(opts.ToolsQuery),
		Scope:        scope,
		Count:        len(tools),
		TotalBytes:   len(payload),
		ApproxTokens: approxMCPTokens(len(payload)),
		Tools:        make([]MCPToolStat, 0, len(tools)),
	}
	for _, tool := range tools {
		raw, _ := json.Marshal(tool)
		inRaw, _ := json.Marshal(tool["inputSchema"])
		var outBytes int
		if out, ok := tool["outputSchema"]; ok && out != nil {
			outRaw, _ := json.Marshal(out)
			outBytes = len(outRaw)
		}
		name, _ := tool["name"].(string)
		stats.Tools = append(stats.Tools, MCPToolStat{
			Name:              name,
			Bytes:             len(raw),
			InputSchemaBytes:  len(inRaw),
			OutputSchemaBytes: outBytes,
			ApproxTokens:      approxMCPTokens(len(raw)),
		})
	}
	return stats, nil
}

// approxMCPTokens estimates JSON schema token usage (~4 bytes per token).
func approxMCPTokens(bytes int) int {
	if bytes <= 0 {
		return 0
	}
	return (bytes + 3) / 4
}
