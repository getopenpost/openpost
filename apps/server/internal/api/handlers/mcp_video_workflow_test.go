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
	commands := map[string]bool{}
	videoCommands, _ := mcpEmbeddedEditorCatalogs()
	for _, command := range videoCommands {
		commands[command.ID] = true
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
			require.True(t, commands[name], "%s is not a Video Editor command", name)
			continue
		}
		_, exists := mcpOperationByName(name)
		require.True(t, exists || name == mcpToolQuery || name == mcpToolExecute, "%s is not a tool", name)
	}
	require.Greater(t, checked, 15)

	_, example, _ := strings.Cut(mcpVideoWorkflow, "```json\n")
	example, _, _ = strings.Cut(example, "```")
	batches := strings.Split(strings.TrimSpace(example), "\n")
	require.Len(t, batches, 2)
	for _, batch := range batches {
		var call struct {
			Actions []struct {
				Kind string         `json:"kind"`
				Args map[string]any `json:"args"`
			} `json:"actions"`
		}
		require.NoError(t, json.Unmarshal([]byte(batch), &call))
		require.Len(t, call.Actions, 1)
		require.True(t, commands[call.Actions[0].Kind])
	}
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
