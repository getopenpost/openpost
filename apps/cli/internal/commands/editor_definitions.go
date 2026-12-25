package commands

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/spf13/cobra"

	"github.com/openpost/cli/internal/api"
)

func newEditorDefineCmd(flags *editorFlags) *cobra.Command {
	cmd := &cobra.Command{
		Use:   "define",
		Short: "Define custom GLSL transitions and effects from files",
		Long:  "Register or test custom GLSL transitions (transition.define) and effects (effect.define) from files tracked in git.",
	}
	cmd.AddCommand(newEditorDefineKindCmd(flags, "transition"))
	cmd.AddCommand(newEditorDefineKindCmd(flags, "effect"))
	return cmd
}

func newEditorDefineKindCmd(flags *editorFlags, kind string) *cobra.Command {
	var (
		name        string
		description string
		paramsRaw   string
		perPixel    bool
		updateID    string
		updateClips bool
		dryRun      bool
	)

	short := "Define a custom GLSL transition from a shader file"
	example := `openpost editor define transition ./wipe.glsl --name "Diagonal Wipe" --params ./wipe.params.json
openpost editor define transition ./wipe.glsl --name "Diagonal Wipe" --dry-run`
	if kind == "effect" {
		short = "Define a custom GLSL effect from a shader file"
		example = `openpost editor define effect ./grain.glsl --name "Film Grain" --params '[{"type":"number","name":"amount","default":0.2,"min":0,"max":1}]'
openpost editor define effect ./grain.glsl --name "Film Grain" --per-pixel --dry-run`
	}

	cmd := &cobra.Command{
		Use:     kind + " <file.glsl|->",
		Short:   short,
		Example: example,
		Args:    cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			cfg, client, target, err := editorRuntime(cmd, flags, "", "", "")
			if err != nil {
				return err
			}
			sourceBytes, err := readEditorInput(cmd, args[0])
			if err != nil {
				return err
			}
			source := strings.TrimSpace(string(sourceBytes))
			if source == "" {
				return api.NewCLIError(api.ExitUsage, "empty_shader", "shader source file is empty", "")
			}

			defName := strings.TrimSpace(name)
			if defName == "" && updateID == "" {
				if args[0] == "-" {
					return api.NewCLIError(api.ExitUsage, "missing_name", "--name is required when reading shader source from stdin", "")
				}
				base := filepath.Base(args[0])
				defName = strings.TrimSuffix(base, filepath.Ext(base))
			}

			defArgs := map[string]any{
				"source": source,
			}
			if defName != "" {
				defArgs["name"] = defName
			}
			if cmd.Flags().Changed("description") {
				defArgs["description"] = description
			}
			if strings.TrimSpace(paramsRaw) != "" {
				params, err := loadDefinitionParams(cmd, paramsRaw)
				if err != nil {
					return err
				}
				defArgs["parameters"] = params
			}
			if kind == "effect" && cmd.Flags().Changed("per-pixel") {
				defArgs["perPixel"] = perPixel
			}

			if dryRun {
				testArgs := map[string]any{kind: defArgs}
				relay, err := client.RunEditorBatch(cmd.Context(), api.MCPToolVideoEdit, target, []map[string]any{
					{"kind": "definition.test", "args": testArgs},
				}, "")
				if err != nil {
					return err
				}
				first := extractFirstResult(relay.Result)
				p := printerFrom(cfg)
				if cfg.AsJSON {
					if err := p.PrintJSON(first); err != nil {
						return err
					}
				} else if valid, _ := first["valid"].(bool); valid {
					p.Printf("Shader %q compiled cleanly.", firstNonEmpty(defName, args[0]))
				} else {
					printProblems(p, first["problems"])
				}
				if valid, ok := first["valid"].(bool); ok && !valid {
					return api.NewCLIError(api.ExitConflict, "invalid_definition", "shader validation failed", "Fix the reported shader lines and run again.")
				}
				return nil
			}

			commandID := kind + ".define"
			if updateID != "" {
				commandID = "definition.update"
				defArgs["definitionId"] = updateID
				if cmd.Flags().Changed("update-clips") {
					defArgs["updateClips"] = updateClips
				}
			}

			relay, err := client.RunEditorBatch(cmd.Context(), api.MCPToolVideoEdit, target, []map[string]any{
				{"kind": commandID, "args": defArgs},
			}, "")
			if err != nil {
				return err
			}
			first := extractFirstResult(relay.Result)
			p := printerFrom(cfg)
			if cfg.AsJSON {
				return p.PrintJSON(first)
			}
			ref := stringVal(first["reference"])
			defID := stringVal(first["definitionId"])
			ver, _ := first["version"].(float64)
			p.Printf("Saved %s %s (v%d): reference %s", kind, defID, int(ver), ref)
			if kind == "transition" && ref != "" {
				p.Printf("Apply with: openpost editor run transition.apply --presentation %s", ref)
			} else if kind == "effect" && ref != "" {
				p.Printf("Apply with: openpost editor run effect.add --kind %s --itemId <clip-id>", ref)
			}
			return nil
		},
	}

	cmd.Flags().StringVar(&name, "name", "", "display name for the "+kind+" (defaults to the shader filename)")
	cmd.Flags().StringVar(&description, "description", "", "short description of the "+kind)
	cmd.Flags().StringVar(&paramsRaw, "params", "", "parameter definitions as inline JSON array or path to a JSON file")
	cmd.Flags().StringVar(&updateID, "update", "", "save a new version of an existing definition ID instead of creating a new one")
	cmd.Flags().BoolVar(&updateClips, "update-clips", false, "with --update, move clips on the active sequence to the new version")
	cmd.Flags().BoolVar(&dryRun, "dry-run", false, "compile and test the shader via definition.test without saving")
	if kind == "effect" {
		cmd.Flags().BoolVar(&perPixel, "per-pixel", false, "mark effect as reading only getColor(uv) at the current pixel")
	}
	return cmd
}

func loadDefinitionParams(cmd *cobra.Command, raw string) ([]any, error) {
	trimmed := strings.TrimSpace(raw)
	var data []byte
	if strings.HasPrefix(trimmed, "[") {
		data = []byte(trimmed)
	} else {
		path := strings.TrimPrefix(trimmed, "@")
		var err error
		data, err = readEditorInput(cmd, path)
		if err != nil {
			return nil, err
		}
	}
	var params []any
	if err := json.Unmarshal(data, &params); err != nil {
		return nil, api.NewCLIError(api.ExitUsage, "invalid_params", fmt.Sprintf("decode --params JSON array: %v", err), "Pass a JSON array of parameter objects, or a file containing one.")
	}
	return params, nil
}

func printProblems(p interface{ Printf(string, ...any) }, raw any) {
	list, ok := raw.([]any)
	if !ok || len(list) == 0 {
		return
	}
	for _, entry := range list {
		item, ok := entry.(map[string]any)
		if !ok {
			p.Printf("Problem: %v", entry)
			continue
		}
		msg := stringVal(item["message"])
		if line, ok := item["line"].(float64); ok && line > 0 {
			p.Printf("Line %d: %s", int(line), msg)
		} else {
			p.Printf("Problem: %s", msg)
		}
	}
}

func newEditorDefinitionsCmd(flags *editorFlags) *cobra.Command {
	cmd := &cobra.Command{
		Use:   "definitions",
		Short: "List, inspect, and remove custom transitions and effects",
	}
	cmd.AddCommand(newEditorDefinitionsListCmd(flags))
	cmd.AddCommand(newEditorDefinitionsGetCmd(flags))
	cmd.AddCommand(newEditorDefinitionsRemoveCmd(flags))
	return cmd
}

func newEditorDefinitionsListCmd(flags *editorFlags) *cobra.Command {
	return &cobra.Command{
		Use:   "list",
		Short: "List custom transitions and effects in the open project",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			cfg, client, target, err := editorRuntime(cmd, flags, "", "", "")
			if err != nil {
				return err
			}
			relay, err := client.RunEditorBatch(cmd.Context(), api.MCPToolVideoEdit, target, []map[string]any{
				{"kind": "definition.list", "args": map[string]any{}},
			}, "")
			if err != nil {
				return err
			}
			first := extractFirstResult(relay.Result)
			enc, _ := json.Marshal(first["definitions"])
			var defs []struct {
				DefinitionID string `json:"definitionId"`
				Name         string `json:"name"`
				Kind         string `json:"kind"`
				Version      int    `json:"version"`
				Reference    string `json:"reference"`
				ContainsCode bool   `json:"containsCode"`
				InUse        bool   `json:"inUse"`
			}
			_ = json.Unmarshal(enc, &defs)
			if defs == nil {
				defs = defs[:0]
			}
			return printList(
				cfg,
				defs,
				[]string{"ID", "NAME", "KIND", "VERSION", "REFERENCE", "IN USE"},
				"No custom transitions or effects in this project.",
				func(d struct {
					DefinitionID string `json:"definitionId"`
					Name         string `json:"name"`
					Kind         string `json:"kind"`
					Version      int    `json:"version"`
					Reference    string `json:"reference"`
					ContainsCode bool   `json:"containsCode"`
					InUse        bool   `json:"inUse"`
				}) []string {
					return []string{
						d.DefinitionID,
						d.Name,
						d.Kind,
						"v" + strconv.Itoa(d.Version),
						d.Reference,
						yesNo(d.InUse),
					}
				},
			)
		},
	}
}

func newEditorDefinitionsGetCmd(flags *editorFlags) *cobra.Command {
	var (
		version   int
		sourceOut string
		paramsOut string
	)

	cmd := &cobra.Command{
		Use:               "get <definition-id>",
		Short:             "Read one custom transition or effect definition",
		Args:              cobra.ExactArgs(1),
		ValidArgsFunction: completeEditorDefinitions(flags),
		RunE: func(cmd *cobra.Command, args []string) error {
			cfg, client, target, err := editorRuntime(cmd, flags, "", "", "")
			if err != nil {
				return err
			}
			getArgs := map[string]any{"definitionId": args[0]}
			if cmd.Flags().Changed("version") {
				if version < 1 {
					return api.NewCLIError(api.ExitUsage, "invalid_version", "--version must be >= 1", "")
				}
				getArgs["version"] = version
			}
			relay, err := client.RunEditorBatch(cmd.Context(), api.MCPToolVideoEdit, target, []map[string]any{
				{"kind": "definition.get", "args": getArgs},
			}, "")
			if err != nil {
				return err
			}
			first := extractFirstResult(relay.Result)
			defObj, _ := first["definition"].(map[string]any)

			if sourceOut != "" {
				src := stringVal(defObj["source"])
				if src == "" {
					return api.NewCLIError(api.ExitUsage, "no_shader_source", "this definition has no GLSL source code", "")
				}
				if err := writeFileSafe(sourceOut, []byte(src+"\n")); err != nil {
					return err
				}
			}
			if paramsOut != "" {
				paramsData, err := json.MarshalIndent(defObj["parameters"], "", "  ")
				if err != nil {
					return err
				}
				if err := writeFileSafe(paramsOut, append(paramsData, '\n')); err != nil {
					return err
				}
			}

			p := printerFrom(cfg)
			if cfg.AsJSON {
				return p.PrintJSON(first)
			}
			rows := [][]string{
				{"ID", emptyDash(stringVal(defObj["id"]))},
				{"NAME", emptyDash(stringVal(defObj["name"]))},
				{"KIND", emptyDash(stringVal(defObj["kind"]))},
				{"REFERENCE", emptyDash(stringVal(first["reference"]))},
			}
			if v, ok := defObj["version"].(float64); ok {
				rows = append(rows, []string{"VERSION", "v" + strconv.Itoa(int(v))})
			}
			if desc := stringVal(defObj["description"]); desc != "" {
				rows = append(rows, []string{"DESCRIPTION", desc})
			}
			if params, ok := defObj["parameters"].([]any); ok {
				rows = append(rows, []string{"PARAMETERS", strconv.Itoa(len(params))})
			}
			p.Table([]string{"FIELD", "VALUE"}, rows)
			if src := stringVal(defObj["source"]); src != "" && sourceOut == "" {
				p.Printf("\n%s", src)
			}
			if sourceOut != "" {
				p.Printf("Wrote shader source to %s.", sourceOut)
			}
			if paramsOut != "" {
				p.Printf("Wrote parameters to %s.", paramsOut)
			}
			return nil
		},
	}

	cmd.Flags().IntVar(&version, "version", 0, "specific version number to read (default: newest)")
	cmd.Flags().StringVar(&sourceOut, "source-out", "", "write the GLSL source to this file")
	cmd.Flags().StringVar(&paramsOut, "params-out", "", "write the parameters JSON array to this file")
	return cmd
}

func newEditorDefinitionsRemoveCmd(flags *editorFlags) *cobra.Command {
	return &cobra.Command{
		Use:               "remove <definition-id>",
		Short:             "Remove a custom transition or effect from the project gallery",
		Args:              cobra.ExactArgs(1),
		ValidArgsFunction: completeEditorDefinitions(flags),
		RunE: func(cmd *cobra.Command, args []string) error {
			cfg, err := runtimeFrom(cmd)
			if err != nil {
				return err
			}
			ok, err := confirmMutation(cfg, fmt.Sprintf("Remove definition %s from the gallery?", args[0]))
			if err != nil {
				return err
			}
			if !ok {
				printerFrom(cfg).Printf("Canceled.")
				return nil
			}
			_, client, target, err := editorRuntime(cmd, flags, "", "", "")
			if err != nil {
				return err
			}
			relay, err := client.RunEditorBatch(cmd.Context(), api.MCPToolVideoEdit, target, []map[string]any{
				{"kind": "definition.remove", "args": map[string]any{"definitionId": args[0]}},
			}, "")
			if err != nil {
				return err
			}
			first := extractFirstResult(relay.Result)
			return printerFrom(cfg).Resultf(
				first,
				"Removed definition %s. Clips that already use it keep working.",
				args[0],
			)
		},
	}
}

func completeEditorDefinitions(flags *editorFlags) func(*cobra.Command, []string, string) ([]string, cobra.ShellCompDirective) {
	return func(cmd *cobra.Command, args []string, toComplete string) ([]string, cobra.ShellCompDirective) {
		if len(args) > 0 {
			return nil, cobra.ShellCompDirectiveNoFileComp
		}
		ctx, client, target, err := completionEditorRuntime(cmd, flags)
		if err != nil {
			return nil, cobra.ShellCompDirectiveNoFileComp
		}
		relay, err := client.RunEditorBatch(ctx, api.MCPToolVideoEdit, target, []map[string]any{
			{"kind": "definition.list", "args": map[string]any{}},
		}, "")
		if err != nil {
			return nil, cobra.ShellCompDirectiveNoFileComp
		}
		first := extractFirstResult(relay.Result)
		list, _ := first["definitions"].([]any)
		out := make([]string, 0, len(list))
		for _, raw := range list {
			item, ok := raw.(map[string]any)
			if !ok {
				continue
			}
			id := stringVal(item["definitionId"])
			if id == "" || !strings.HasPrefix(id, toComplete) {
				continue
			}
			out = append(out, fmt.Sprintf("%s\t%s (%s)", id, stringVal(item["name"]), stringVal(item["kind"])))
		}
		return out, cobra.ShellCompDirectiveNoFileComp
	}
}
