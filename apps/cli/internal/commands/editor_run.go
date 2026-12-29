package commands

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"sort"
	"strings"

	"github.com/spf13/cobra"

	"github.com/openpost/cli/internal/api"
	"github.com/openpost/cli/internal/config"
)

func newEditorCommandsCmd(flags *editorFlags) *cobra.Command {
	var (
		kind   string
		limit  int
		offset int
		all    bool
		full   bool
	)

	cmd := &cobra.Command{
		Use:   "commands [words...]",
		Short: "List editor commands with arguments and descriptions",
		Long:  "Read the live command catalog from the connected editor, filtered by optional search words.",
		RunE: func(cmd *cobra.Command, args []string) error {
			if kind != "image" && kind != "video" {
				return api.NewCLIError(api.ExitUsage, "invalid_kind", "--kind must be video or image", "")
			}
			if limit < 1 || limit > 50 {
				return api.NewCLIError(api.ExitUsage, "invalid_limit", "--limit must be from 1 to 50", "")
			}
			if offset < 0 {
				return api.NewCLIError(api.ExitUsage, "invalid_offset", "--offset cannot be negative", "")
			}
			cfg, client, target, err := editorRuntime(cmd, flags, "", "", "")
			if err != nil {
				return err
			}
			query := strings.Join(args, " ")
			if kind == "image" {
				raw, err := imageActions(cmd, client, target, query, offset, limit, all)
				if err != nil {
					return err
				}
				p := printerFrom(cfg)
				if cfg.AsJSON {
					return p.PrintJSON(raw)
				}
				var ref struct {
					Entries []struct {
						Name   string         `json:"name"`
						Schema map[string]any `json:"schema"`
					} `json:"entries"`
					Total   int  `json:"total"`
					HasMore bool `json:"has_more"`
				}
				if err := json.Unmarshal(raw, &ref); err != nil {
					return fmt.Errorf("decode image actions: %w", err)
				}
				if len(ref.Entries) == 0 {
					p.Printf("No image editor actions matched.")
					return nil
				}
				rows := make([][]string, 0, len(ref.Entries))
				for _, entry := range ref.Entries {
					rows = append(rows, []string{entry.Name, summarizeImageActionArgs(entry.Schema)})
				}
				p.Table([]string{"ACTION", "ARGS"}, rows)
				if ref.HasMore {
					p.Printf("Showing %d of %d actions. Pass --offset %d for more.", len(ref.Entries), ref.Total, offset+len(ref.Entries))
				}
				return nil
			}

			page, err := client.ListEditorCommands(cmd.Context(), target, query, offset, limit)
			if err != nil {
				return err
			}
			if all && page.HasMore {
				collected := append([]api.EditorCommandEntry{}, page.Commands...)
				for page.HasMore {
					if len(page.Commands) == 0 {
						return fmt.Errorf("editor returned an empty page with more commands pending")
					}
					nextOffset := offset + len(collected)
					next, err := client.ListEditorCommands(cmd.Context(), target, query, nextOffset, limit)
					if err != nil {
						return err
					}
					if next.Offset != nextOffset || len(next.Commands) == 0 {
						return fmt.Errorf("editor returned an invalid continuation at offset %d", nextOffset)
					}
					collected = append(collected, next.Commands...)

					page = next
				}
				page.Commands = collected
				page.Offset = offset
				page.HasMore = false
			}

			p := printerFrom(cfg)
			if cfg.AsJSON {
				return p.PrintJSON(page)
			}
			if len(page.Commands) == 0 {
				p.Printf("No editor commands matched %q.", query)
				return nil
			}
			if full {
				for _, entry := range page.Commands {
					p.Printf("%s", entry.ID)
					if entry.Description != "" {
						p.Printf("  %s", entry.Description)
					} else if entry.Label != "" {
						p.Printf("  %s", entry.Label)
					}
					if entry.ArgsSchema != nil {
						encoded, _ := json.MarshalIndent(entry.ArgsSchema, "  ", "  ")
						p.Printf("  args: %s", string(encoded))
					}
				}
				return nil
			}
			rows := make([][]string, 0, len(page.Commands))
			for _, entry := range page.Commands {
				desc := firstSentence(entry.Description)
				if desc == "" {
					desc = entry.Label
				}
				rows = append(rows, []string{
					entry.ID,
					summarizeArgsSchema(entry.ArgsSchema),
					desc,
				})
			}
			p.Table([]string{"COMMAND", "ARGS (* required)", "DESCRIPTION"}, rows)
			if page.HasMore {
				p.Printf("Showing %d of %d commands. Pass --offset %d or --all to see more.", len(page.Commands), page.CommandCount, offset+len(page.Commands))
			}
			return nil
		},
	}

	cmd.Flags().StringVar(&kind, "kind", "video", "editor kind: video or image")
	cmd.Flags().IntVar(&limit, "limit", 50, "maximum commands per page (1 to 50)")
	cmd.Flags().IntVar(&offset, "offset", 0, "number of commands to skip")
	cmd.Flags().BoolVar(&all, "all", false, "fetch every page of matching commands")
	cmd.Flags().BoolVar(&full, "full", false, "print full descriptions and JSON argument schemas")
	_ = cmd.RegisterFlagCompletionFunc("kind", staticCompletions("video", "image"))
	return cmd
}

// Keep the full reference metadata and per-action fields in --json mode.
func imageActions(cmd *cobra.Command, client *api.Client, target api.EditorTarget, query string, offset, limit int, all bool) (json.RawMessage, error) {
	var first map[string]json.RawMessage
	var entries []json.RawMessage
	for {
		next := offset + len(entries)
		raw, err := client.ListEditorReferenceEntries(cmd.Context(), target, "image", "action", query, next, limit)
		if err != nil || !all {
			return raw, err
		}
		var page struct {
			Entries []json.RawMessage `json:"entries"`
			Offset  int               `json:"offset"`
			HasMore bool              `json:"has_more"`
		}
		if err := json.Unmarshal(raw, &page); err != nil {
			return nil, fmt.Errorf("decode image actions: %w", err)
		}
		if first == nil {
			if !page.HasMore {
				return raw, nil
			}
			if err := json.Unmarshal(raw, &first); err != nil {
				return nil, err
			}
		}
		if page.Offset != next || len(page.Entries) == 0 {
			return nil, fmt.Errorf("editor returned an invalid image action page at offset %d", next)
		}
		entries = append(entries, page.Entries...)
		if !page.HasMore {
			break
		}
	}
	data, err := json.Marshal(entries)
	if err != nil {
		return nil, err
	}
	first["entries"] = data
	first["has_more"] = json.RawMessage("false")
	return json.Marshal(first)
}

func newEditorRunCmd(flags *editorFlags) *cobra.Command {
	var (
		fileFlag   string
		dryRunFlag bool
		kindFlag   string
		reqIDFlag  string
	)

	cmd := &cobra.Command{
		Use:   "run [<command>] [--arg value ...]",
		Short: "Run one or many editor commands",
		Long: `Run one editor command with --arg value flags, or a single/batch JSON payload via --json <file|-> or --file <file|->.

Arguments are passed directly to the connected editor and validated against its live schema. Pass --dry-run to check commands that support a non-mutating preflight.`,
		Example: `openpost editor run clip.speed --itemId clip_1 --rate 1.5
openpost editor run timeline.assemble --json plan.json
openpost editor run --json batch.json
cat batch.json | openpost editor run --json -
openpost --json editor run clip.speed --itemId clip_1 --rate 1.5`,
		DisableFlagParsing: true,
		ValidArgsFunction:  completeEditorCommands(flags),
		RunE: func(cmd *cobra.Command, rawArgs []string) error {
			cfg, err := runtimeFrom(cmd)
			if err != nil {
				return err
			}
			parsed, err := parsePassthroughArgs(cmd, cfg, rawArgs, true, map[string]passthroughFlagSpec{
				"file":       {takesValue: true},
				"-f":         {takesValue: true},
				"dry-run":    {takesValue: false},
				"kind":       {takesValue: true},
				"request-id": {takesValue: true},
			})
			if errors.Is(err, errShowHelp) {
				return nil
			}
			if err != nil {
				return err
			}

			_, client, target, err := editorRuntime(cmd, flags, parsed.Session, parsed.Project, parsed.Revision)
			if err != nil {
				return err
			}

			inputSource := parsed.InputJSON
			if f := parsed.Known["file"]; f != "" {
				inputSource = f
			} else if f := parsed.Known["-f"]; f != "" {
				inputSource = f
			}
			requestID := parsed.Known["request-id"]
			editorKind := parsed.Known["kind"]
			dryRun := parsed.KnownBools["dry-run"]

			var actions []map[string]any
			if len(parsed.Positionals) > 1 {
				return api.NewCLIError(api.ExitUsage, "too_many_args", fmt.Sprintf("unexpected extra arguments: %s", strings.Join(parsed.Positionals[1:], " ")), "Pass command parameters as --name value flags or in a JSON file via --json <file|->.")
			}
			if len(parsed.Positionals) == 1 {
				commandID := strings.TrimSpace(parsed.Positionals[0])
				cmdArgs := map[string]any{}
				if inputSource != "" {
					fromFile, err := readJSONObjectInput(cmd, inputSource)
					if err != nil {
						return err
					}
					maps.Copy(cmdArgs, fromFile)
				}
				maps.Copy(cmdArgs, parsed.Extra)
				actions = []map[string]any{
					{"kind": commandID, "args": cmdArgs},
				}
			} else {
				if inputSource == "" {
					return api.NewCLIError(api.ExitUsage, "missing_command", "provide a <command> or pass --json <file|->", "Run `openpost editor commands` to list available commands.")
				}
				if len(parsed.Extra) > 0 {
					return api.NewCLIError(api.ExitUsage, "unexpected_flags", "extra --arg flags require a <command> name", "Pass a command ID before --arg flags, or put all arguments in the JSON file.")
				}
				batch, err := parseBatchJSONInput(cmd, inputSource)
				if err != nil {
					return err
				}
				actions = batch.Actions
				if target.ExpectedRevision == "" && batch.ExpectedRevision != "" {
					target.ExpectedRevision = batch.ExpectedRevision
				}
				if requestID == "" && batch.RequestID != "" {
					requestID = batch.RequestID
				}
			}

			tool := api.MCPToolVideoEdit
			switch strings.ToLower(editorKind) {
			case "image":
				tool = api.MCPToolImageEdit
			case "", "video":
			default:
				return api.NewCLIError(api.ExitUsage, "invalid_kind", "--kind must be video or image", "")
			}
			return executeEditorActions(cmd, cfg, client, target, tool, actions, requestID, dryRun)
		},
	}

	// Register known flags for --help, reference docs, and shell completion.
	cmd.Flags().StringVarP(&fileFlag, "file", "f", "", "JSON arguments or batch file, or - for stdin (also accepted via --json <file|->)")
	cmd.Flags().BoolVar(&dryRunFlag, "dry-run", false, "validate without mutating when the command supports a check mode")
	cmd.Flags().StringVar(&kindFlag, "kind", "video", "editor kind: video or image")
	cmd.Flags().StringVar(&reqIDFlag, "request-id", "", "stable idempotency key for safe retries")
	_ = cmd.RegisterFlagCompletionFunc("kind", staticCompletions("video", "image"))
	return cmd
}

func executeEditorActions(
	cmd *cobra.Command,
	cfg *config.Runtime,
	client *api.Client,
	target api.EditorTarget,
	tool string,
	actions []map[string]any,
	requestID string,
	dryRun bool,
) error {
	if dryRun {
		if tool != api.MCPToolVideoEdit {
			return api.NewCLIError(api.ExitUsage, "dry_run_unsupported", "--dry-run is only supported for Video Editor commands", "")
		}
		var err error
		actions, err = resolveDryRunActions(cmd.Context(), client, target, actions)
		if err != nil {
			return err
		}
	}

	relay, err := client.RunEditorBatch(cmd.Context(), tool, target, actions, requestID)
	if err != nil {
		return err
	}
	return printEditorEditResult(cfg, relay.Result, dryRun)
}

func printEditorEditResult(cfg *config.Runtime, raw json.RawMessage, dryRun bool) error {
	p := printerFrom(cfg)
	if cfg.AsJSON {
		if err := p.PrintJSON(raw); err != nil || !dryRun {
			return err
		}
	}
	var res struct {
		Status         string           `json:"status"`
		BeforeRevision string           `json:"before_revision"`
		AfterRevision  string           `json:"after_revision"`
		ChangedIDs     []string         `json:"changed_ids"`
		Results        []map[string]any `json:"results"`
	}
	if err := json.Unmarshal(raw, &res); err != nil {
		if !cfg.AsJSON {
			p.Printf("%s", string(raw))
		}
		return nil
	}

	if dryRun {
		for _, result := range res.Results {
			if valid, ok := result["valid"].(bool); ok && !valid {
				if !cfg.AsJSON {
					printProblems(p, result["problems"])
				}
				return api.NewCLIError(api.ExitConflict, "invalid_definition", "dry-run validation found problems", "Fix the reported lines and test again.")
			}
		}
	}
	if cfg.AsJSON {
		return nil
	}
	status := res.Status
	if status == "" {
		status = "ok"
	}
	switch {
	case dryRun:
		p.Printf("Dry run (%s).", status)
	case res.AfterRevision != "" && res.BeforeRevision != "" && res.AfterRevision != res.BeforeRevision:
		p.Printf("Applied (%s): revision %s -> %s.", status, shortID(res.BeforeRevision), shortID(res.AfterRevision))
	default:
		p.Printf("Done (%s).", status)
	}
	if len(res.ChangedIDs) > 0 {
		p.Printf("Changed IDs: %s", strings.Join(res.ChangedIDs, ", "))
	}
	for i, item := range res.Results {
		if len(item) == 0 {
			continue
		}
		summary := formatCompactResult(item)
		if summary != "" {
			if len(res.Results) > 1 {
				p.Printf("  [%d] %s", i+1, summary)
			} else {
				p.Printf("%s", summary)
			}
		}
	}
	return nil
}

func formatCompactResult(item map[string]any) string {
	keys := make([]string, 0, len(item))
	for k := range item {
		if k == "image_base64" || k == "audio_base64" {
			continue
		}
		keys = append(keys, k)
	}
	sort.Strings(keys)
	parts := make([]string, 0, len(keys))
	for _, k := range keys {
		v := item[k]
		switch val := v.(type) {
		case string:
			if len(val) > 120 {
				val = val[:117] + "..."
			}
			parts = append(parts, fmt.Sprintf("%s=%s", k, val))
		case float64, bool, int, int64:
			parts = append(parts, fmt.Sprintf("%s=%v", k, val))
		case []any:
			parts = append(parts, fmt.Sprintf("%s=%d items", k, len(val)))
		case map[string]any:
			parts = append(parts, fmt.Sprintf("%s={%d fields}", k, len(val)))
		}
	}
	return strings.Join(parts, "  ")
}

func summarizeArgsSchema(schema map[string]any) string {
	if schema == nil {
		return "-"
	}
	props, _ := schema["properties"].(map[string]any)
	if len(props) == 0 {
		return "-"
	}
	required := map[string]bool{}
	if reqRaw, ok := schema["required"].([]any); ok {
		for _, item := range reqRaw {
			if s, ok := item.(string); ok {
				required[s] = true
			}
		}
	}
	names := make([]string, 0, len(props))
	for name := range props {
		names = append(names, name)
	}
	sort.Slice(names, func(i, j int) bool {
		if required[names[i]] != required[names[j]] {
			return required[names[i]]
		}
		return names[i] < names[j]
	})
	shown := make([]string, 0, min(len(names), 6))
	for _, name := range names[:min(len(names), 6)] {
		if required[name] {
			shown = append(shown, name+"*")
		} else {
			shown = append(shown, name)
		}
	}
	if len(names) > 6 {
		shown = append(shown, fmt.Sprintf("+%d", len(names)-6))
	}
	return strings.Join(shown, ", ")
}

func summarizeImageActionArgs(schema map[string]any) string {
	if schema == nil {
		return "-"
	}
	props, _ := schema["properties"].(map[string]any)
	valSchema, _ := props["value"].(map[string]any)
	return summarizeArgsSchema(valSchema)
}

func firstSentence(text string) string {
	text = strings.TrimSpace(text)
	if text == "" {
		return ""
	}
	if idx := strings.Index(text, ". "); idx > 0 && idx < 110 {
		return text[:idx+1]
	}
	if len(text) > 100 {
		return strings.TrimSpace(text[:97]) + "..."
	}
	return text
}

func extractFirstResult(raw json.RawMessage) map[string]any {
	var env struct {
		Results []map[string]any `json:"results"`
	}
	if json.Unmarshal(raw, &env) == nil && len(env.Results) > 0 && env.Results[0] != nil {
		return env.Results[0]
	}
	var direct map[string]any
	if json.Unmarshal(raw, &direct) == nil && direct != nil {
		return direct
	}
	return map[string]any{}
}

func firstArrayArgName(entry *api.EditorCommandEntry, fallback string) string {
	if entry == nil || entry.ArgsSchema == nil {
		return fallback
	}
	props, _ := entry.ArgsSchema["properties"].(map[string]any)
	if len(props) == 0 {
		return fallback
	}
	for _, candidate := range []string{"itemIds", "clipIds", "mediaIds", "paths", "files"} {
		if prop, ok := props[candidate].(map[string]any); ok {
			if t, _ := prop["type"].(string); t == "array" {
				return candidate
			}
		}
	}
	names := make([]string, 0, len(props))
	for k := range props {
		names = append(names, k)
	}
	slices.Sort(names)
	for _, k := range names {
		if prop, ok := props[k].(map[string]any); ok {
			if t, _ := prop["type"].(string); t == "array" {
				return k
			}
		}
	}
	return fallback
}
