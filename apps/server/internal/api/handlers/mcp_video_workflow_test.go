package handlers

import (
	"encoding/json"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// The page is read by agents that have never seen the editor, so a command or tool that was
// renamed must fail here instead of in someone's video.
func TestMCPVideoWorkflowNamesOnlyRealToolsAndCommands(t *testing.T) {
	t.Parallel()
	commands := map[string]string{}
	videoCommands, _ := mcpEmbeddedEditorCatalogs()
	for _, command := range videoCommands {
		commands[command.ID] = command.Args
	}
	fields := []string{"wait_seconds", "next_step", "next_layer", "workspace_media", "media_id"}

	checked := 0
	for _, match := range regexp.MustCompile("`([a-z]+[._][A-Za-z_]+)`").FindAllStringSubmatch(mcpVideoWorkflow, -1) {
		name := match[1]
		if slices.Contains(fields, name) {
			continue
		}
		checked++
		if strings.Contains(name, ".") {
			require.Contains(t, commands, name)
			continue
		}
		_, exists := mcpOperationByName(name)
		require.True(t, exists || name == mcpToolSearch || name == mcpToolQuery || name == mcpToolExecute, "%s is not a tool", name)
	}
	require.Greater(t, checked, 15)

	// The commands that are written out, with the arguments the page gives them.
	written := regexp.MustCompile(`(?m)^([a-z]+\.[A-Za-z]+) (\{.*\})$`).FindAllStringSubmatch(mcpVideoWorkflow, -1)
	require.Len(t, written, 18)
	for _, line := range written {
		require.Contains(t, commands, line[1])
		for _, argument := range regexp.MustCompile(`([A-Za-z]+): `).FindAllStringSubmatch(line[2], -1) {
			require.Regexp(t, `\b`+argument[1]+`\??: `, commands[line[1]], "%s has no %s", line[1], argument[1])
		}
	}

	// The page names these on their own, so they have to work without arguments.
	for _, name := range []string{"editor_context", "export_start"} {
		require.Contains(t, mcpVideoWorkflow, "`"+name+"`")
		require.Nil(t, validateMCPToolArguments(name, map[string]any{}), name)
	}
	require.Less(t, len(mcpVideoWorkflow), 5_000, "every video pays for this page in every request after it is read")
}

// An agent finds the page with the call the connection instructions give it, or as a prompt.
func TestMCPVideoWorkflowIsFoundFromTheConnection(t *testing.T) {
	t.Parallel()
	var h MCPHandler
	for _, mode := range []mcpToolMode{mcpToolModeDirect, mcpToolModeSearch} {
		_, call, found := strings.Cut(h.mcpInstructions("mcp:full", mode), "editor_reference {")
		require.True(t, found)
		call, _, _ = strings.Cut(call, "}")
		var args map[string]any
		require.NoError(t, json.Unmarshal([]byte("{"+call+"}"), &args))
		entries := editorReferenceResult(t, args)["entries"].([]map[string]any)
		require.Len(t, entries, 1)
		require.Equal(t, mcpVideoWorkflow, entries[0]["page"])
	}

	raw := json.RawMessage(`{"name":"make_video","arguments":{"request":"A launch video"}}`)
	result, rpcErr := mcpGetPrompt(raw)
	require.Nil(t, rpcErr)
	encoded, err := json.Marshal(result)
	require.NoError(t, err)
	require.Contains(t, string(encoded), "review.request")
	require.Contains(t, string(encoded), "A launch video")
	_, rpcErr = mcpGetPrompt(raw, true)
	require.NotNil(t, rpcErr)
}
