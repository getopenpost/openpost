// Command openpost-mcp-tools prints the public MCP tool reference from the
// descriptors the server advertises, so every documented tool and argument
// exists and carries its real access level.
package main

import (
	"fmt"
	"os"
	"strings"

	"github.com/openpost/backend/internal/api/handlers"
)

type group struct {
	title, intro string
	tools        []string
}

// groups orders the reference by job. Every advertised tool must appear in
// exactly one group, so a new tool fails generation until it is placed.
var groups = []group{
	{"Workspaces and accounts", "Find the workspace, anything in it and the connected accounts a post can target, and check whether each network is ready.", []string{
		"list_workspaces", "list_accounts", "list_provider_catalog", "get_provider_readiness", "resolve_publishing_capabilities", "search_account_publishing_options", "lookup_mentions", "search_workspace",
	}},
	{"Scratchpad and writing", "Workspace editors and admins can save inspiration, write in the right voice and plan a week. A tentative date never schedules a post.", []string{
		"get_content_week", "list_scratchpad", "get_scratchpad_item", "get_writing_context", "create_scratchpad_item", "update_scratchpad_item", "plan_scratchpad", "link_scratchpad_draft", "create_scratchpad_draft",
	}},
	{"Posts", "Create a post, adjust each network's variant, and schedule or publish it.", []string{
		"create_post", "list_posts", "get_post", "update_post", "set_post_variants", "preview_text_card", "validate_post",
		"suggest_next_slot", "schedule_post", "cancel_post", "publish_post_now", "delete_post",
	}},
	{"Delivery and results", "Follow what happened after publishing, retry what failed, and read metrics.", []string{
		"list_jobs", "list_post_events", "retry_failed_variants", "retry_variant", "reply_to_variant", "get_post_metrics",
	}},
	{"Comments and Inbox", "Read and answer comments, mentions and reviews.", []string{
		"list_inbox", "get_inbox_item", "refresh_inbox", "set_inbox_state", "mark_inbox_read", "act_on_inbox_item",
		"list_variant_comments", "reply_to_comment", "hide_comment", "delete_comment",
	}},
	{"Media", "Find, upload, fit and tidy workspace media.", []string{
		"list_media", "get_media", "upload_media_from_url", "upload_media_base64", "prepare_media_image", "update_media", "delete_media",
	}},
	{"Tracked links", "Create short links, connect a domain, download QR codes and read click reports for a workspace or post.", []string{
		"list_tracked_links", "create_tracked_links", "update_tracked_link", "get_tracked_link_qr", "get_link_report", "manage_link_domain",
	}},
	{"Editor sessions and projects", "Work with an Image Editor or Video Editor that is open in the person's browser. See [Edit videos with an agent](/mcp/mcp-guide/video-editing) and [Edit images with an agent](/mcp/mcp-guide/image-editing).", []string{
		"editor_sessions", "editor_context", "editor_reference", "editor_reveal", "project_list", "project_create", "project_open",
		"editor_work_status", "editor_work_cancel", "editor_history_inspect", "editor_history_undo", "editor_history_redo",
	}},
	{"Video editing", "Read the timeline and transcript, change the edit, preview it, and export.", []string{
		"timeline_inspect", "item_inspect", "transcript_inspect", "video_edit", "preview_render", "preview_storyboard", "preview_audio",
		"export_preflight", "export_start", "export_status", "export_cancel",
	}},
	{"Source media analysis", "Transcribe and analyze source footage so an agent can find the right moment.", []string{
		"media_library", "media_inspect", "media_search", "media_analyze", "media_analysis_status", "media_analysis_cancel",
		"media_frame", "media_storyboard", "audio_analyze", "media_parts", "scene_analyze", "scene_analysis_status", "scene_analysis_cancel", "scene_search", "scene_inspect",
	}},
	{"Image editing", "Read and change an open Image Editor design.", []string{"image_inspect", "image_edit"}},
	{"Library, styles and preferences", "Reuse saved items and styles, and remember how the person likes to edit.", []string{
		"library_search", "library_inspect", "library_apply", "library_save", "style_capture", "style_preview",
		"style_list", "style_inspect", "style_save", "style_archive", "preferences_get", "preferences_set", "preferences_remove",
	}},
	{"Help and links", "Point the person at the right page in the app or the docs.", []string{"get_dashboard_link", "search_docs"}},
	{"Compact endpoint and widgets", "The `/mcp/code` endpoint lists only these routing tools, and ChatGPT uses the widgets. `search_operations` finds any tool above, `query_operation` runs the read-only ones and `execute_operation` runs the rest.", []string{
		"search_operations", "query_operation", "execute_operation", "render_scheduler_widget", "render_local_media_upload", "create_local_media_upload_ticket",
	}},
}

func main() {
	document, err := generate(handlers.MCPToolDocs())
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	fmt.Print(document)
}

func generate(tools []handlers.MCPToolDoc) (string, error) {
	byName := map[string]handlers.MCPToolDoc{}
	for _, tool := range tools {
		byName[tool.Name] = tool
	}
	placed := map[string]bool{}
	for _, group := range groups {
		for _, name := range group.tools {
			if _, ok := byName[name]; !ok {
				return "", fmt.Errorf("openpost-mcp-tools lists %q, which the server no longer advertises", name)
			}
			if placed[name] {
				return "", fmt.Errorf("%q appears in two groups", name)
			}
			placed[name] = true
		}
	}
	for _, tool := range tools {
		if !placed[tool.Name] {
			return "", fmt.Errorf("MCP tool %q has no group in apps/server/cmd/openpost-mcp-tools", tool.Name)
		}
	}

	var out strings.Builder
	out.WriteString(`---
title: MCP tool reference
description: Every OpenPost MCP tool, what it does, and the access it needs.
icon: ListTree
---

{/* Generated by apps/server/cmd/openpost-mcp-tools from the MCP tool descriptors. Do not edit by hand; run bun scripts/sync-docs-openapi.mjs. */}

The direct endpoint, ` + "`https://app.openpo.st/mcp`" + `, lists each tool below by name. A read-only connection (` + "`mcp:read`" + `) sees only the tools marked **Read**; tools marked **Full** change something and need ` + "`mcp:full`" + `. **Reaches a network** means the tool talks to a social network or another outside service, so its effect can be public.

Assistants discover the exact input schema from the server, so this page is for people choosing tools and checking access. To connect a client, see [Connect with MCP](/mcp/mcp-guide).

`)
	out.WriteString("| Group | Tools |\n| --- | --- |\n")
	for _, group := range groups {
		fmt.Fprintf(&out, "| [%s](#%s) | %d |\n", group.title, slug(group.title), len(group.tools))
	}
	out.WriteString("\n")

	for _, group := range groups {
		fmt.Fprintf(&out, "## %s\n\n%s\n\n", group.title, group.intro)
		out.WriteString("| Tool | Access | What it does |\n| --- | --- | --- |\n")
		for _, name := range group.tools {
			tool := byName[name]
			fmt.Fprintf(&out, "| [`%s`](#%s) | %s | %s |\n", tool.Name, slug(tool.Name), access(tool), escape(firstSentence(tool.Description)))
		}
		out.WriteString("\n")
		for _, name := range group.tools {
			writeTool(&out, byName[name])
		}
	}
	return strings.TrimRight(out.String(), "\n") + "\n", nil
}

func writeTool(out *strings.Builder, tool handlers.MCPToolDoc) {
	fmt.Fprintf(out, "### %s\n\n", tool.Name)
	if tool.Title != "" {
		fmt.Fprintf(out, "**%s.** ", escape(strings.TrimSuffix(tool.Title, ".")))
	}
	fmt.Fprintf(out, "%s\n\n", escape(strings.Join(strings.Fields(tool.Description), " ")))
	fmt.Fprintf(out, "Access: %s.\n\n", access(tool))
	if len(tool.Arguments) == 0 {
		out.WriteString("No arguments.\n\n")
		return
	}
	out.WriteString("| Argument | Type | Description |\n| --- | --- | --- |\n")
	for _, argument := range tool.Arguments {
		name := "`" + argument.Name + "`"
		if argument.Required {
			name += " (required)"
		}
		description := strings.Join(strings.Fields(argument.Description), " ")
		if len(argument.Enum) > 0 {
			values := make([]string, 0, len(argument.Enum))
			for _, value := range argument.Enum {
				values = append(values, "`"+value+"`")
			}
			description = strings.TrimSpace(description + " One of " + strings.Join(values, ", ") + ".")
		}
		kind := argument.Type
		if kind == "" {
			kind = "any"
		}
		fmt.Fprintf(out, "| %s | %s | %s |\n", name, escape(kind), escape(description))
	}
	out.WriteString("\n")
}

func access(tool handlers.MCPToolDoc) string {
	label := "Read"
	if tool.FullAccess {
		label = "Full"
	}
	if tool.External {
		label += ", reaches a network"
	}
	return label
}

func firstSentence(text string) string {
	text = strings.Join(strings.Fields(text), " ")
	for index := 0; index+1 < len(text); index++ {
		if text[index] == '.' && text[index+1] == ' ' {
			return text[:index+1]
		}
	}
	return text
}

func slug(text string) string {
	var out strings.Builder
	for _, r := range strings.ToLower(text) {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9', r == '_', r == '-':
			out.WriteRune(r)
		case r == ' ':
			out.WriteRune('-')
		}
	}
	return out.String()
}

// escape makes descriptor text safe for MDX prose and table cells while
// leaving code spans as written.
func escape(text string) string {
	var out strings.Builder
	inCode := false
	for _, r := range text {
		switch {
		case r == '`':
			inCode = !inCode
			out.WriteRune(r)
		case r == '|':
			out.WriteString("\\|")
		case inCode:
			out.WriteRune(r)
		case r == '<':
			out.WriteString("&lt;")
		case r == '>':
			out.WriteString("&gt;")
		case r == '{', r == '}', r == '*':
			out.WriteRune('\\')
			out.WriteRune(r)
		default:
			out.WriteRune(r)
		}
	}
	return out.String()
}
