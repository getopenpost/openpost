package commands

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"strings"

	"github.com/spf13/cobra"

	"github.com/openpost/cli/internal/api"
	"github.com/openpost/cli/internal/config"
)

func newEditorImportCmd(flags *editorFlags) *cobra.Command {
	var (
		wsMedia  []string
		upload   bool
		synced   bool
		cmdFlag  string
		dryRun   bool
		fileFlag string
	)

	cmd := &cobra.Command{
		Use:   "import <files-or-folder>...",
		Short: "Import files or a folder into the open Video Editor",
		Long:  `Import files or subfolders from the editor's connected folder (media.importFolder), add Workspace Media IDs (--workspace-media), upload local files first (--upload), or run synced media import (--synced, media.addSynced).`,
		Example: `openpost editor import day-1
openpost editor import intro.mp4 outro.mp4
openpost editor import --workspace-media med_1,med_2
openpost editor import --upload ./clip.mp4
openpost editor import --synced --json synced.json`,
		DisableFlagParsing: true,
		RunE: func(cmd *cobra.Command, rawArgs []string) error {
			cfg, err := runtimeFrom(cmd)
			if err != nil {
				return err
			}
			parsed, err := parsePassthroughArgs(cmd, cfg, rawArgs, false, map[string]passthroughFlagSpec{
				"workspace-media": {takesValue: true},
				"upload":          {takesValue: false},
				"synced":          {takesValue: false},
				"command":         {takesValue: true},
				"dry-run":         {takesValue: false},
				"file":            {takesValue: true},
				"-f":              {takesValue: true},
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

			isDryRun := parsed.KnownBools["dry-run"]
			inputSource := firstNonEmpty(parsed.Known["file"], parsed.Known["-f"], parsed.InputJSON)
			commandID := strings.TrimSpace(parsed.Known["command"])

			// --synced passes command ID and arguments straight through to media.addSynced.
			if parsed.KnownBools["synced"] || commandID == "media.addSynced" {
				if commandID == "" {
					commandID = "media.addSynced"
				}
				argsMap := map[string]any{}
				if inputSource != "" {
					fromFile, err := readJSONObjectInput(cmd, inputSource)
					if err != nil {
						return err
					}
					maps.Copy(argsMap, fromFile)
				}
				maps.Copy(argsMap, parsed.Extra)
				if len(parsed.Positionals) > 0 {
					key := "paths"
					if page, err := client.ListEditorCommands(cmd.Context(), target, commandID, 0, 10); err == nil {
						for i := range page.Commands {
							if page.Commands[i].ID == commandID {
								key = firstArrayArgName(&page.Commands[i], key)
								break
							}
						}
					}
					if _, exists := argsMap[key]; !exists {
						argsMap[key] = parsed.Positionals
					}
				}
				return executeEditorActions(cmd, cfg, client, target, api.MCPToolVideoEdit, []map[string]any{
					{"kind": commandID, "args": argsMap},
				}, "", isDryRun)
			}

			// --upload uploads local files to Workspace Media and imports their IDs.
			if parsed.KnownBools["upload"] {
				if len(parsed.Positionals) == 0 {
					return api.NewCLIError(api.ExitUsage, "missing_files", "--upload requires at least one local file path", "")
				}
				workspaceID := target.WorkspaceID
				if workspaceID == "" {
					workspaceID, err = activeWorkspaceID(cmd.Context(), cfg, client)
					if err != nil {
						return err
					}
					target.WorkspaceID = workspaceID
				}
				mediaIDs := make([]string, 0, len(parsed.Positionals))
				for _, path := range parsed.Positionals {
					uploaded, err := client.UploadMedia(cmd.Context(), workspaceID, path, "")
					if err != nil {
						return err
					}
					mediaIDs = append(mediaIDs, uploaded.ID)
				}
				return executeEditorActions(cmd, cfg, client, target, api.MCPToolVideoEdit, []map[string]any{
					{"kind": "media.importWorkspace", "args": map[string]any{"mediaIds": mediaIDs}},
				}, "", isDryRun)
			}

			// --workspace-media adds existing Workspace Media IDs.
			if rawIDs := strings.TrimSpace(parsed.Known["workspace-media"]); rawIDs != "" {
				ids := splitCSVNonEmpty(rawIDs)
				if len(ids) == 0 {
					return api.NewCLIError(api.ExitUsage, "missing_media_ids", "--workspace-media requires at least one media ID", "")
				}
				return executeEditorActions(cmd, cfg, client, target, api.MCPToolVideoEdit, []map[string]any{
					{"kind": "media.importWorkspace", "args": map[string]any{"mediaIds": ids}},
				}, "", isDryRun)
			}

			if commandID == "" {
				commandID = "media.importFolder"
			}
			argsMap := map[string]any{}
			if inputSource != "" {
				fromFile, err := readJSONObjectInput(cmd, inputSource)
				if err != nil {
					return err
				}
				maps.Copy(argsMap, fromFile)
			}
			maps.Copy(argsMap, parsed.Extra)
			switch {
			case len(parsed.Positionals) == 1:
				p := parsed.Positionals[0]
				if p == "." {
					p = ""
				}
				argsMap["path"] = p
			case len(parsed.Positionals) > 1:
				paths := make([]string, 0, len(parsed.Positionals))
				for _, p := range parsed.Positionals {
					if p == "." {
						p = ""
					}
					paths = append(paths, p)
				}
				argsMap["paths"] = paths
			case len(argsMap) == 0:
				return api.NewCLIError(api.ExitUsage, "missing_path", "provide one or more file/folder paths, --workspace-media, --upload, or --synced", "Use `.` to import the root of the editor's connected folder.")
			}

			return executeEditorActions(cmd, cfg, client, target, api.MCPToolVideoEdit, []map[string]any{
				{"kind": commandID, "args": argsMap},
			}, "", isDryRun)
		},
	}

	cmd.Flags().StringSliceVar(&wsMedia, "workspace-media", nil, "import existing Workspace Media IDs instead of folder paths")
	cmd.Flags().BoolVar(&upload, "upload", false, "upload local files to Workspace Media and add them to the project")
	cmd.Flags().BoolVar(&synced, "synced", false, "run media.addSynced and pass arguments straight through")
	cmd.Flags().StringVar(&cmdFlag, "command", "", "override the editor command ID (default: media.importFolder)")
	cmd.Flags().BoolVar(&dryRun, "dry-run", false, "check without mutating when supported by the command")
	cmd.Flags().StringVarP(&fileFlag, "file", "f", "", "JSON arguments file or - for stdin")
	return cmd
}

func newEditorBuildCmd(flags *editorFlags) *cobra.Command {
	var (
		place   bool
		command string
		mode    string
		dryRun  bool
	)

	cmd := &cobra.Command{
		Use:   "build <plan.json|->",
		Short: "Build a timeline from a JSON plan",
		Long: `Build a sequence from a JSON plan file (or '-' for stdin) using timeline.assemble by default, or timeline.place with --place or --command timeline.place.

The plan JSON is passed straight through to the connected editor without copying its schema.`,
		Example: `openpost editor build plan.json
openpost editor build plan.json --mode replace
openpost editor build placements.json --place
cat plan.json | openpost editor build -`,
		Args: cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			cfg, client, target, err := editorRuntime(cmd, flags, "", "", "")
			if err != nil {
				return err
			}
			plan, err := readJSONObjectInput(cmd, args[0])
			if err != nil {
				return err
			}
			commandID := strings.TrimSpace(command)
			if commandID == "" {
				if place {
					commandID = "timeline.place"
				} else {
					commandID = "timeline.assemble"
				}
			}
			if cmd.Flags().Changed("mode") {
				plan["mode"] = mode
			}
			return executeEditorActions(cmd, cfg, client, target, api.MCPToolVideoEdit, []map[string]any{
				{"kind": commandID, "args": plan},
			}, "", dryRun)
		},
	}

	cmd.Flags().BoolVar(&place, "place", false, "use timeline.place instead of timeline.assemble")
	cmd.Flags().StringVar(&command, "command", "", "override the build command ID (e.g. timeline.assemble or timeline.place)")
	cmd.Flags().StringVar(&mode, "mode", "", "assembly mode (new, replace, append) when supported by the command")
	cmd.Flags().BoolVar(&dryRun, "dry-run", false, "check the plan without mutating when supported by the command")
	_ = cmd.RegisterFlagCompletionFunc("mode", staticCompletions("new", "replace", "append"))
	_ = cmd.RegisterFlagCompletionFunc("command", staticCompletions("timeline.assemble", "timeline.place"))
	return cmd
}

func newEditorSyncCmd(flags *editorFlags) *cobra.Command {
	var (
		addFlag bool
		cmdFlag string
		dryRun  bool
		file    string
	)

	cmd := &cobra.Command{
		Use:   "sync [item-ids...] [--arg value ...]",
		Short: "Sync clips by sound (clips.syncBySound or media.addSynced)",
		Long: `Align clips by their audio using clips.syncBySound, or add and sync media with --add (media.addSynced).

All --arg value flags and --json <file|-> payloads pass straight through to the connected editor without copying its schema.`,
		Example: `openpost editor sync clip_a clip_b
openpost editor sync --json sync.json
openpost editor sync --add --json synced-media.json`,
		DisableFlagParsing: true,
		RunE: func(cmd *cobra.Command, rawArgs []string) error {
			cfg, err := runtimeFrom(cmd)
			if err != nil {
				return err
			}
			parsed, err := parsePassthroughArgs(cmd, cfg, rawArgs, false, map[string]passthroughFlagSpec{
				"add":     {takesValue: false},
				"command": {takesValue: true},
				"dry-run": {takesValue: false},
				"file":    {takesValue: true},
				"-f":      {takesValue: true},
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

			commandID := strings.TrimSpace(parsed.Known["command"])
			if commandID == "" {
				if parsed.KnownBools["add"] {
					commandID = "media.addSynced"
				} else {
					commandID = "clips.syncBySound"
				}
			}

			argsMap := map[string]any{}
			if inputSource := firstNonEmpty(parsed.Known["file"], parsed.Known["-f"], parsed.InputJSON); inputSource != "" {
				fromFile, err := readJSONObjectInput(cmd, inputSource)
				if err != nil {
					return err
				}
				maps.Copy(argsMap, fromFile)
			}
			maps.Copy(argsMap, parsed.Extra)
			if len(parsed.Positionals) > 0 {
				fallbackKey := "itemIds"
				if commandID == "media.addSynced" {
					fallbackKey = "paths"
				}
				key := fallbackKey
				if page, err := client.ListEditorCommands(cmd.Context(), target, commandID, 0, 10); err == nil {
					for i := range page.Commands {
						if page.Commands[i].ID == commandID {
							key = firstArrayArgName(&page.Commands[i], fallbackKey)
							break
						}
					}
				}
				if _, exists := argsMap[key]; !exists {
					argsMap[key] = parsed.Positionals
				}
			}

			return executeEditorActions(cmd, cfg, client, target, api.MCPToolVideoEdit, []map[string]any{
				{"kind": commandID, "args": argsMap},
			}, "", parsed.KnownBools["dry-run"])
		},
	}

	cmd.Flags().BoolVar(&addFlag, "add", false, "use media.addSynced instead of clips.syncBySound")
	cmd.Flags().StringVar(&cmdFlag, "command", "", "override the sync command ID")
	cmd.Flags().BoolVar(&dryRun, "dry-run", false, "check without mutating when supported by the command")
	cmd.Flags().StringVarP(&file, "file", "f", "", "JSON arguments file or - for stdin")
	_ = cmd.RegisterFlagCompletionFunc("command", staticCompletions("clips.syncBySound", "media.addSynced"))
	return cmd
}

func newEditorSpeedCmd(flags *editorFlags) *cobra.Command {
	var (
		rateFlag   float64
		rippleFlag bool
		rampFile   string
		cmdFlag    string
		dryRun     bool
		file       string
	)

	cmd := &cobra.Command{
		Use:   "speed [<item-id>...] --rate <multiplier> [--ripple=<bool>]",
		Short: "Change clip speed or apply a speed ramp",
		Long: `Change the playback rate of one or more clips (clip.speed), or pass --ramp <file|-> for a variable speed curve (clip.speedRamp).

Extra --arg value flags and --json <file|-> payloads pass straight through to the connected editor.`,
		Example: `openpost editor speed clip_1 --rate 1.5
openpost editor speed clip_1 clip_2 --rate 2 --ripple=false
openpost editor speed clip_1 --ramp ramp.json`,
		DisableFlagParsing: true,
		RunE: func(cmd *cobra.Command, rawArgs []string) error {
			cfg, err := runtimeFrom(cmd)
			if err != nil {
				return err
			}
			parsed, err := parsePassthroughArgs(cmd, cfg, rawArgs, false, map[string]passthroughFlagSpec{
				"ramp":    {takesValue: true},
				"command": {takesValue: true},
				"dry-run": {takesValue: false},
				"file":    {takesValue: true},
				"-f":      {takesValue: true},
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

			commandID := strings.TrimSpace(parsed.Known["command"])
			argsMap := map[string]any{}

			if rampSource := parsed.Known["ramp"]; rampSource != "" {
				if commandID == "" {
					commandID = "clip.speedRamp"
				}
				fromRamp, err := readRampInput(cmd, rampSource)
				if err != nil {
					return err
				}
				maps.Copy(argsMap, fromRamp)
			}
			if inputSource := firstNonEmpty(parsed.Known["file"], parsed.Known["-f"], parsed.InputJSON); inputSource != "" {
				fromFile, err := readJSONObjectInput(cmd, inputSource)
				if err != nil {
					return err
				}
				maps.Copy(argsMap, fromFile)
			}
			maps.Copy(argsMap, parsed.Extra)
			if commandID == "" {
				commandID = "clip.speed"
			}
			if len(parsed.Positionals) == 1 {
				if _, hasID := argsMap["itemId"]; !hasID {
					if _, hasIDs := argsMap["itemIds"]; !hasIDs {
						argsMap["itemId"] = parsed.Positionals[0]
					}
				}
			} else if len(parsed.Positionals) > 1 {
				if _, hasIDs := argsMap["itemIds"]; !hasIDs {
					argsMap["itemIds"] = parsed.Positionals
				}
			}

			return executeEditorActions(cmd, cfg, client, target, api.MCPToolVideoEdit, []map[string]any{
				{"kind": commandID, "args": argsMap},
			}, "", parsed.KnownBools["dry-run"])
		},
	}

	cmd.Flags().Float64Var(&rateFlag, "rate", 0, "constant playback rate multiplier (0.1 to 16)")
	cmd.Flags().BoolVar(&rippleFlag, "ripple", true, "shift later clips and markers when duration changes")
	cmd.Flags().StringVar(&rampFile, "ramp", "", "speed ramp JSON file (or - for stdin) for clip.speedRamp")
	cmd.Flags().StringVar(&cmdFlag, "command", "", "override the speed command ID")
	cmd.Flags().BoolVar(&dryRun, "dry-run", false, "check without mutating when supported by the command")
	cmd.Flags().StringVarP(&file, "file", "f", "", "JSON arguments file or - for stdin")
	return cmd
}

func readRampInput(cmd *cobra.Command, source string) (map[string]any, error) {
	data, err := readEditorInput(cmd, source)
	if err != nil {
		return nil, err
	}
	trimmed := strings.TrimSpace(string(data))
	if strings.HasPrefix(trimmed, "[") {
		var points []any
		if err := json.Unmarshal([]byte(trimmed), &points); err != nil {
			return nil, api.NewCLIError(api.ExitUsage, "invalid_json", fmt.Sprintf("decode ramp points array: %v", err), "")
		}
		return map[string]any{"points": points}, nil
	}
	var obj map[string]any
	if err := json.Unmarshal([]byte(trimmed), &obj); err != nil {
		return nil, api.NewCLIError(api.ExitUsage, "invalid_json", fmt.Sprintf("decode ramp JSON: %v", err), "")
	}
	return obj, nil
}

func newEditorCaptionsCmd(flags *editorFlags) *cobra.Command {
	var (
		outFile  string
		cmdFlag  string
		dryRun   bool
		fileFlag string
	)

	cmd := &cobra.Command{
		Use:   "captions [enable|disable|style|export|transcribe|import] [--arg value ...]",
		Short: "Enable, style, transcribe, import, or export captions",
		Long: `Manage captions in the open Video Editor:
  enable      Turn captions on (captions.enable)
  disable     Turn captions off (captions.enable --enabled=false)
  style       Apply caption preset or styling (captions.style)
  export      Export SRT or VTT captions (captions.export)
  transcribe  Transcribe clips and generate captions (speech.transcribe)
  import      Import an SRT file (captions.import_srt)

Extra --arg value flags and --json <file|-> payloads pass straight through to the connected editor.`,
		Example: `openpost editor captions enable
openpost editor captions style --preset tiktok --highlight karaoke
openpost editor captions export --format srt -o captions.srt
openpost editor captions transcribe --language en`,
		DisableFlagParsing: true,
		ValidArgs:          []string{"enable", "disable", "style", "export", "transcribe", "import"},
		RunE: func(cmd *cobra.Command, rawArgs []string) error {
			cfg, err := runtimeFrom(cmd)
			if err != nil {
				return err
			}
			parsed, err := parsePassthroughArgs(cmd, cfg, rawArgs, false, map[string]passthroughFlagSpec{
				"output":  {takesValue: true},
				"-o":      {takesValue: true},
				"command": {takesValue: true},
				"dry-run": {takesValue: false},
				"file":    {takesValue: true},
				"-f":      {takesValue: true},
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

			outputPath := firstNonEmpty(parsed.Known["output"], parsed.Known["-o"])
			commandID := strings.TrimSpace(parsed.Known["command"])
			isDryRun := parsed.KnownBools["dry-run"]

			action := ""
			restPos := parsed.Positionals
			if len(restPos) > 0 {
				switch restPos[0] {
				case "enable", "disable", "style", "export", "transcribe", "import":
					action = restPos[0]
					restPos = restPos[1:]
				}
			}
			if action == "" && commandID == "" {
				switch {
				case outputPath != "":
					action = "export"
				case hasCaptionStyleArg(parsed.Extra):
					action = "style"
				default:
					action = "enable"
				}
			}

			// Special case: import an SRT file via original action captions.import_srt.
			if action == "import" && commandID == "" {
				if len(restPos) != 1 {
					return api.NewCLIError(api.ExitUsage, "missing_srt", "provide an SRT file path (or '-' for stdin)", "Example: `openpost editor captions import captions.srt`")
				}
				srtData, err := readEditorInput(cmd, restPos[0])
				if err != nil {
					return err
				}
				return executeEditorActions(cmd, cfg, client, target, api.MCPToolVideoEdit, []map[string]any{
					{"kind": "captions.import_srt", "value": map[string]any{"srt": string(srtData)}},
				}, "", isDryRun)
			}

			argsMap := map[string]any{}
			if inputSource := firstNonEmpty(parsed.Known["file"], parsed.Known["-f"], parsed.InputJSON); inputSource != "" {
				fromFile, err := readJSONObjectInput(cmd, inputSource)
				if err != nil {
					return err
				}
				maps.Copy(argsMap, fromFile)
			}
			maps.Copy(argsMap, parsed.Extra)
			if len(restPos) > 0 {
				if _, hasIDs := argsMap["itemIds"]; !hasIDs {
					argsMap["itemIds"] = restPos
				}
			}

			if commandID == "" {
				switch action {
				case "enable":
					commandID = "captions.enable"
					if _, exists := argsMap["enabled"]; !exists {
						argsMap["enabled"] = true
					}
				case "disable":
					commandID = "captions.enable"
					argsMap["enabled"] = false
				case "style":
					commandID = "captions.style"
				case "export":
					commandID = "captions.export"
					if _, exists := argsMap["format"]; !exists && strings.EqualFold(filepath.Ext(outputPath), ".vtt") {
						argsMap["format"] = "vtt"
					}
				case "transcribe":
					commandID = "speech.transcribe"
					if _, exists := argsMap["captions"]; !exists {
						argsMap["captions"] = true
					}
				}
			}

			if commandID == "captions.export" {
				relay, err := client.RunEditorBatch(cmd.Context(), api.MCPToolVideoEdit, target, []map[string]any{
					{"kind": commandID, "args": argsMap},
				}, "")
				if err != nil {
					return err
				}
				first := extractFirstResult(relay.Result)
				content, _ := first["content"].(string)
				if outputPath != "" {
					if err := writeFileSafe(outputPath, []byte(content)); err != nil {
						return err
					}
					return printerFrom(cfg).Resultf(
						map[string]any{"output_path": outputPath, "bytes": len(content), "result": first},
						"Saved captions to %s (%d bytes).",
						outputPath,
						len(content),
					)
				}
				if cfg.AsJSON {
					return printerFrom(cfg).PrintJSON(relay.Result)
				}
				_, _ = fmt.Fprint(cfg.Stdout, content)
				if !strings.HasSuffix(content, "\n") {
					_, _ = fmt.Fprintln(cfg.Stdout)
				}
				return nil
			}

			return executeEditorActions(cmd, cfg, client, target, api.MCPToolVideoEdit, []map[string]any{
				{"kind": commandID, "args": argsMap},
			}, "", isDryRun)
		},
	}

	cmd.Flags().StringVarP(&outFile, "output", "o", "", "write exported captions to this file path")
	cmd.Flags().StringVar(&cmdFlag, "command", "", "override the caption command ID")
	cmd.Flags().BoolVar(&dryRun, "dry-run", false, "check without mutating when supported by the command")
	cmd.Flags().StringVarP(&fileFlag, "file", "f", "", "JSON arguments file or - for stdin")
	return cmd
}

func hasCaptionStyleArg(extra map[string]any) bool {
	for _, key := range []string{"preset", "wordsPerLine", "maxLines", "highlight", "activeColor", "activeBackground"} {
		if _, ok := extra[key]; ok {
			return true
		}
	}
	return false
}

func newEditorCheckCmd(flags *editorFlags) *cobra.Command {
	var (
		exportCheck bool
		cmdFlag     string
		fileFlag    string
	)

	cmd := &cobra.Command{
		Use:   "check [--export] [--arg value ...]",
		Short: "Check the timeline or preflight an export",
		Long: `Check the active sequence with timeline.check (passing arguments straight through with no copied schema), or run export_preflight with --export.

Exits with status 5 when checks report errors or blockers.`,
		Example: `openpost editor check
openpost editor check --export --format mp4 --codec avc
openpost --json editor check`,
		DisableFlagParsing: true,
		RunE: func(cmd *cobra.Command, rawArgs []string) error {
			cfg, err := runtimeFrom(cmd)
			if err != nil {
				return err
			}
			parsed, err := parsePassthroughArgs(cmd, cfg, rawArgs, false, map[string]passthroughFlagSpec{
				"export":  {takesValue: false},
				"command": {takesValue: true},
				"file":    {takesValue: true},
				"-f":      {takesValue: true},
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

			argsMap := map[string]any{}
			if inputSource := firstNonEmpty(parsed.Known["file"], parsed.Known["-f"], parsed.InputJSON); inputSource != "" {
				fromFile, err := readJSONObjectInput(cmd, inputSource)
				if err != nil {
					return err
				}
				maps.Copy(argsMap, fromFile)
			}
			maps.Copy(argsMap, parsed.Extra)

			if parsed.KnownBools["export"] {
				return runExportPreflightCheck(cmd, cfg, client, target, argsMap)
			}

			commandID := strings.TrimSpace(parsed.Known["command"])
			explicitCommand := commandID != ""
			if commandID == "" {
				commandID = "timeline.check"
			}

			relay, err := client.RunEditorBatch(cmd.Context(), api.MCPToolVideoEdit, target, []map[string]any{
				{"kind": commandID, "args": argsMap},
			}, "")
			if err != nil {
				var cliErr *api.CLIError
				// Fall back to export_preflight only when timeline.check is not in the connected browser yet and no custom args were passed.
				if !explicitCommand && len(argsMap) == 0 && errors.As(err, &cliErr) && cliErr.Code == "unknown_command" {
					return runExportPreflightCheck(cmd, cfg, client, target, map[string]any{})
				}
				return err
			}

			first := extractFirstResult(relay.Result)
			p := printerFrom(cfg)
			if cfg.AsJSON {
				if err := p.PrintJSON(relay.Result); err != nil {
					return err
				}
			} else {
				printTimelineCheckResult(p, first)
			}
			if checkResultHasErrors(first) {
				return api.NewCLIError(api.ExitConflict, "check_failed", "editor check found issues", "Review the reported problems above and fix them before exporting.")
			}
			return nil
		},
	}

	cmd.Flags().BoolVar(&exportCheck, "export", false, "run export_preflight instead of timeline.check")
	cmd.Flags().StringVar(&cmdFlag, "command", "", "override the check command ID (default: timeline.check)")
	cmd.Flags().StringVarP(&fileFlag, "file", "f", "", "JSON arguments file or - for stdin")
	return cmd
}

func runExportPreflightCheck(
	cmd *cobra.Command,
	cfg *config.Runtime,
	client *api.Client,
	target api.EditorTarget,
	options map[string]any,
) error {
	raw, err := client.PreflightEditorExport(cmd.Context(), target, normalizeExportOptionKeys(options))
	if err != nil {
		return err
	}
	p := printerFrom(cfg)
	if cfg.AsJSON {
		if err := p.PrintJSON(raw); err != nil {
			return err
		}
	} else {
		printExportPreflight(p, raw)
	}
	var status struct {
		CanExport *bool `json:"can_export"`
	}
	if json.Unmarshal(raw, &status) == nil && status.CanExport != nil && !*status.CanExport {
		return api.NewCLIError(api.ExitConflict, "export_blocked", "export preflight reported blockers", "Apply the suggested fixes and run `openpost editor check --export` again.")
	}
	return nil
}

func printTimelineCheckResult(p interface {
	Printf(string, ...any)
	Table([]string, [][]string)
}, first map[string]any) {
	if checkResultHasErrors(first) {
		p.Printf("Timeline check found issues.")
	} else {
		p.Printf("Timeline check passed.")
	}
	for _, listKey := range []string{"errors", "blockers", "issues", "problems", "warnings", "checks"} {
		rawList, ok := first[listKey].([]any)
		if !ok || len(rawList) == 0 {
			continue
		}
		rows := make([][]string, 0, len(rawList))
		for _, entry := range rawList {
			switch item := entry.(type) {
			case string:
				rows = append(rows, []string{listKey, item})
			case map[string]any:
				sev := firstNonEmpty(stringVal(item["severity"]), stringVal(item["code"]), stringVal(item["kind"]), listKey)
				msg := firstNonEmpty(stringVal(item["message"]), stringVal(item["detail"]), stringVal(item["id"]), formatCompactResult(item))
				rows = append(rows, []string{sev, msg})
			}
		}
		if len(rows) > 0 {
			p.Table([]string{"SEVERITY", "DETAIL"}, rows)
		}
	}
}

func checkResultHasErrors(first map[string]any) bool {
	if len(first) == 0 {
		return false
	}
	for _, key := range []string{"ok", "valid", "passed", "can_export"} {
		if b, ok := first[key].(bool); ok && !b {
			return true
		}
	}
	for _, key := range []string{"errors", "blockers"} {
		if list, ok := first[key].([]any); ok && len(list) > 0 {
			return true
		}
	}
	for _, key := range []string{"issues", "problems", "checks"} {
		if list, ok := first[key].([]any); ok {
			for _, raw := range list {
				if item, ok := raw.(map[string]any); ok {
					sev := strings.ToLower(stringVal(item["severity"]))
					if sev == "error" || sev == "blocker" || sev == "fail" {
						return true
					}
				}
			}
		}
	}
	return false
}

func newEditorUndoCmd(flags *editorFlags) *cobra.Command {
	return newEditorHistoryCmd(flags, "undo", "Undo the latest agent/CLI edit in the open editor")
}

func newEditorRedoCmd(flags *editorFlags) *cobra.Command {
	return newEditorHistoryCmd(flags, "redo", "Redo the latest undone agent/CLI edit in the open editor")
}

func newEditorHistoryCmd(flags *editorFlags, action, short string) *cobra.Command {
	var requestID string
	cmd := &cobra.Command{
		Use:   action,
		Short: short,
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			cfg, client, target, err := editorRuntime(cmd, flags, "", "", "")
			if err != nil {
				return err
			}
			relay, err := client.EditorHistory(cmd.Context(), target, action, requestID)
			if err != nil {
				return err
			}
			p := printerFrom(cfg)
			if cfg.AsJSON {
				return p.PrintJSON(relay.Result)
			}
			var res struct {
				Status         string `json:"status"`
				BeforeRevision string `json:"before_revision"`
				AfterRevision  string `json:"after_revision"`
			}
			if err := json.Unmarshal(relay.Result, &res); err != nil {
				p.Printf("%s", string(relay.Result))
				return nil
			}
			verb := "Undid"
			if action == "redo" {
				verb = "Redid"
			}
			if res.BeforeRevision != "" && res.AfterRevision != "" {
				p.Printf("%s latest editor edit (revision %s -> %s).", verb, shortID(res.BeforeRevision), shortID(res.AfterRevision))
			} else {
				p.Printf("%s latest editor edit (%s).", verb, res.Status)
			}
			return nil
		},
	}
	cmd.Flags().StringVar(&requestID, "request-id", "", "stable idempotency key for safe retries")
	return cmd
}

func splitCSVNonEmpty(raw string) []string {
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if trimmed := strings.TrimSpace(p); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

func stringVal(v any) string {
	s, _ := v.(string)
	return s
}

func writeFileSafe(path string, data []byte) error {
	if dir := filepath.Dir(path); dir != "" && dir != "." {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return fmt.Errorf("create output directory: %w", err)
		}
	}
	if err := os.WriteFile(path, data, 0o644); err != nil {
		return fmt.Errorf("write %s: %w", path, err)
	}
	return nil
}
