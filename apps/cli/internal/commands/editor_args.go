package commands

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"strconv"
	"strings"

	"github.com/spf13/cobra"

	"github.com/openpost/cli/internal/api"
	"github.com/openpost/cli/internal/config"
)

var errShowHelp = errors.New("show help")

type passthroughFlagSpec struct {
	takesValue bool
}

type parsedPassthrough struct {
	Positionals []string
	Known       map[string]string
	KnownBools  map[string]bool
	Extra       map[string]any
	InputJSON   string
	OutputJSON  bool
	Session     string
	Project     string
	Revision    string
}

// parsePassthroughArgs parses arbitrary --arg value flags without a hardcoded
// command schema while still recognizing global CLI flags, editor targeting
// flags, and command-specific flags.
func parsePassthroughArgs(
	cmd *cobra.Command,
	cfg *config.Runtime,
	raw []string,
	allowPositionalCommand bool,
	specs map[string]passthroughFlagSpec,
) (*parsedPassthrough, error) {
	out := &parsedPassthrough{
		Known:      map[string]string{},
		KnownBools: map[string]bool{},
		Extra:      map[string]any{},
	}
	if specs == nil {
		specs = map[string]passthroughFlagSpec{}
	}

	readValue := func(i int, hasEq bool, eqVal, name string) (string, int, error) {
		if hasEq {
			return eqVal, i, nil
		}
		if i+1 >= len(raw) {
			return "", i, api.NewCLIError(api.ExitUsage, "missing_flag_value", fmt.Sprintf("flag %s requires a value", name), "")
		}
		return raw[i+1], i + 1, nil
	}

	for i := 0; i < len(raw); i++ {
		tok := raw[i]
		if tok == "--" {
			out.Positionals = append(out.Positionals, raw[i+1:]...)
			break
		}
		if tok == "-h" || tok == "--help" {
			_ = cmd.Help()
			return nil, errShowHelp
		}
		if !strings.HasPrefix(tok, "-") || tok == "-" {
			out.Positionals = append(out.Positionals, tok)
			continue
		}

		// Handle short flags declared in specs (for example -f, -o).
		if !strings.HasPrefix(tok, "--") {
			short := strings.TrimPrefix(tok, "-")
			name, eqVal, hasEq := strings.Cut(short, "=")
			spec, ok := specs["-"+name]
			if !ok {
				return nil, api.NewCLIError(api.ExitUsage, "unknown_flag", fmt.Sprintf("unknown shorthand flag %q", tok), "Use long flags like --rate 1.5 for editor command arguments.")
			}
			if spec.takesValue {
				val, nextI, err := readValue(i, hasEq, eqVal, "-"+name)
				if err != nil {
					return nil, err
				}
				i = nextI
				out.Known["-"+name] = val
			} else {
				out.KnownBools["-"+name] = !hasEq || parseBoolOrTrue(eqVal)
			}
			continue
		}

		body := strings.TrimPrefix(tok, "--")
		name, eqVal, hasEq := strings.Cut(body, "=")
		if name == "" {
			return nil, api.NewCLIError(api.ExitUsage, "invalid_flag", "empty flag name", "")
		}

		// Global and persistent editor flags placed after the subcommand.
		switch name {
		case "profile":
			val, nextI, err := readValue(i, hasEq, eqVal, "--profile")
			if err != nil {
				return nil, err
			}
			i = nextI
			cfg.ProfileName = val
			continue
		case "instance":
			val, nextI, err := readValue(i, hasEq, eqVal, "--instance")
			if err != nil {
				return nil, err
			}
			i = nextI
			cfg.Instance = normalizeInstanceURL(val)
			continue
		case "workspace":
			val, nextI, err := readValue(i, hasEq, eqVal, "--workspace")
			if err != nil {
				return nil, err
			}
			i = nextI
			cfg.Workspace = val
			continue
		case "token":
			val, nextI, err := readValue(i, hasEq, eqVal, "--token")
			if err != nil {
				return nil, err
			}
			i = nextI
			cfg.Token = val
			continue
		case "session":
			val, nextI, err := readValue(i, hasEq, eqVal, "--session")
			if err != nil {
				return nil, err
			}
			i = nextI
			out.Session = val
			continue
		case "project":
			val, nextI, err := readValue(i, hasEq, eqVal, "--project")
			if err != nil {
				return nil, err
			}
			i = nextI
			out.Project = val
			continue
		case "revision":
			val, nextI, err := readValue(i, hasEq, eqVal, "--revision")
			if err != nil {
				return nil, err
			}
			i = nextI
			out.Revision = val
			continue
		case "quiet":
			cfg.Quiet = !hasEq || parseBoolOrTrue(eqVal)
			continue
		case "yes":
			cfg.Yes = !hasEq || parseBoolOrTrue(eqVal)
			continue
		case "no-color":
			cfg.NoColor = !hasEq || parseBoolOrTrue(eqVal)
			continue
		case "json":
			if hasEq {
				if b, err := strconv.ParseBool(eqVal); err == nil {
					cfg.AsJSON = b
					out.OutputJSON = b
				} else {
					out.InputJSON = eqVal
				}
				continue
			}
			if out.InputJSON == "" && i+1 < len(raw) && looksLikeJSONInputArg(raw[i+1], allowPositionalCommand && len(out.Positionals) == 0) {
				i++
				out.InputJSON = raw[i]
				continue
			}
			cfg.AsJSON = true
			out.OutputJSON = true
			continue
		}

		if spec, ok := specs[name]; ok {
			if spec.takesValue {
				val, nextI, err := readValue(i, hasEq, eqVal, "--"+name)
				if err != nil {
					return nil, err
				}
				i = nextI
				out.Known[name] = val
			} else {
				out.KnownBools[name] = !hasEq || parseBoolOrTrue(eqVal)
			}
			continue
		}

		// Arbitrary pass-through command argument.
		var rawVal string
		hasVal := false
		if hasEq {
			rawVal = eqVal
			hasVal = true
		} else if i+1 < len(raw) && isFlagValueToken(raw[i+1]) {
			i++
			rawVal = raw[i]
			hasVal = true
		}
		if !hasVal {
			setExtraArg(out.Extra, name, true)
		} else {
			setExtraArg(out.Extra, name, coerceDynamicValue(name, rawVal))
		}
	}

	return out, nil
}

func parseBoolOrTrue(raw string) bool {
	b, err := strconv.ParseBool(strings.TrimSpace(raw))
	if err != nil {
		return true
	}
	return b
}

// looksLikeJSONInputArg decides whether the token following `--json` is a
// JSON input file/stdin (`-`, `plan.json`, inline JSON, existing file) rather
// than a boolean output flag followed by a positional command name.
func looksLikeJSONInputArg(next string, expectingCommand bool) bool {
	if next == "-" {
		return true
	}
	if strings.HasPrefix(next, "-") {
		return false
	}
	trimmed := strings.TrimSpace(next)
	if strings.HasPrefix(trimmed, "{") || strings.HasPrefix(trimmed, "[") {
		return true
	}
	lower := strings.ToLower(trimmed)
	if strings.HasSuffix(lower, ".json") || strings.HasSuffix(lower, ".ndjson") {
		return true
	}
	if strings.ContainsAny(trimmed, `/\`) {
		return true
	}
	if _, err := os.Stat(trimmed); err == nil {
		return true
	}
	return !expectingCommand
}

// isFlagValueToken reports whether tok is a value rather than another flag.
// Negative numbers like -1.5 count as values.
func isFlagValueToken(tok string) bool {
	if !strings.HasPrefix(tok, "-") || tok == "-" {
		return true
	}
	_, err := strconv.ParseFloat(tok, 64)
	return err == nil
}

func isArrayArgName(name string) bool {
	switch name {
	case "itemIds", "mediaIds", "wordIds", "candidateIds", "clipIds", "target_ids", "paths", "files", "ids":
		return true
	default:
		return strings.HasSuffix(name, "Ids") || strings.HasSuffix(name, "_ids")
	}
}

func isStringArgName(name string) bool {
	switch name {
	case "itemId", "trackId", "mediaId", "definitionId", "compositionId", "markerId",
		"name", "text", "label", "description", "color", "activeColor", "activeBackground",
		"preset", "highlight", "path", "from", "to", "source", "language", "model", "query",
		"mode", "scope", "format", "presentation", "kind", "id", "media", "background":
		return true
	default:
		return strings.HasSuffix(name, "Id") || strings.HasSuffix(name, "_id")
	}
}

func coerceDynamicValue(name, raw string) any {
	trimmed := strings.TrimSpace(raw)
	if strings.HasPrefix(trimmed, "{") || strings.HasPrefix(trimmed, "[") {
		var decoded any
		if json.Unmarshal([]byte(trimmed), &decoded) == nil {
			return decoded
		}
	}
	if isArrayArgName(name) {
		parts := strings.Split(raw, ",")
		items := make([]any, 0, len(parts))
		for _, part := range parts {
			p := strings.TrimSpace(part)
			if p != "" {
				items = append(items, p)
			}
		}
		return items
	}
	if isStringArgName(name) {
		return raw
	}
	switch trimmed {
	case "true":
		return true
	case "false":
		return false
	case "null":
		return nil
	}
	if iv, err := strconv.ParseInt(trimmed, 10, 64); err == nil {
		return iv
	}
	if fv, err := strconv.ParseFloat(trimmed, 64); err == nil {
		return fv
	}
	return raw
}

func setExtraArg(dst map[string]any, name string, value any) {
	existing, exists := dst[name]
	if !exists {
		dst[name] = value
		return
	}
	// Repeating a flag turns it into an array (or appends to an existing array).
	var list []any
	if prev, ok := existing.([]any); ok {
		list = prev
	} else {
		list = []any{existing}
	}
	if add, ok := value.([]any); ok {
		list = append(list, add...)
	} else {
		list = append(list, value)
	}
	dst[name] = list
}

func readEditorInput(cmd *cobra.Command, source string) ([]byte, error) {
	data, err := readFileOrStdin(cmd, source)
	if err != nil {
		if source == "-" {
			return nil, api.NewCLIError(api.ExitUsage, "read_stdin", fmt.Sprintf("read stdin: %v", err), "")
		}
		return nil, api.NewCLIError(api.ExitUsage, "read_file", fmt.Sprintf("read %s: %v", source, err), "Check that the file path exists and is readable.")
	}
	return data, nil
}

// readJSONObjectInput reads a JSON object from an inline JSON string, file path, or stdin (-).
func readJSONObjectInput(cmd *cobra.Command, source string) (map[string]any, error) {
	var data []byte
	trimmed := strings.TrimSpace(source)
	if strings.HasPrefix(trimmed, "{") {
		data = []byte(trimmed)
	} else {
		var err error
		data, err = readEditorInput(cmd, source)
		if err != nil {
			return nil, err
		}
	}
	var obj map[string]any
	if err := json.Unmarshal(data, &obj); err != nil {
		return nil, api.NewCLIError(api.ExitUsage, "invalid_json", fmt.Sprintf("decode JSON object from %s: %v", source, err), "Pass a valid JSON object file or '-' for stdin.")
	}
	if obj == nil {
		obj = map[string]any{}
	}
	return obj, nil
}

type parsedBatchInput struct {
	Actions          []map[string]any
	ExpectedRevision string
	RequestID        string
}

// parseBatchJSONInput decodes a batch from a JSON array of actions, an object
// with {"actions": [...]}, a single action object, or newline-delimited JSON objects.
func parseBatchJSONInput(cmd *cobra.Command, source string) (*parsedBatchInput, error) {
	var data []byte
	trimmed := strings.TrimSpace(source)
	if strings.HasPrefix(trimmed, "{") || strings.HasPrefix(trimmed, "[") {
		data = []byte(trimmed)
	} else {
		var err error
		data, err = readEditorInput(cmd, source)
		if err != nil {
			return nil, err
		}
	}
	data = bytes.TrimSpace(data)
	if len(data) == 0 {
		return nil, api.NewCLIError(api.ExitUsage, "empty_input", "JSON input is empty", "Provide at least one editor action.")
	}

	var list []map[string]any
	if data[0] == '[' {
		if err := json.Unmarshal(data, &list); err != nil {
			return nil, api.NewCLIError(api.ExitUsage, "invalid_json", fmt.Sprintf("decode actions array: %v", err), "")
		}
		normalized, err := normalizeBatchActions(list)
		if err != nil {
			return nil, err
		}
		return &parsedBatchInput{Actions: normalized}, nil
	}

	var obj map[string]any
	if err := json.Unmarshal(data, &obj); err == nil {
		if rawActions, ok := obj["actions"]; ok {
			enc, _ := json.Marshal(rawActions)
			if err := json.Unmarshal(enc, &list); err != nil {
				return nil, api.NewCLIError(api.ExitUsage, "invalid_json", fmt.Sprintf("decode actions field: %v", err), "")
			}
			normalized, err := normalizeBatchActions(list)
			if err != nil {
				return nil, err
			}
			res := &parsedBatchInput{Actions: normalized}
			if rev, _ := obj["expected_revision"].(string); rev != "" {
				res.ExpectedRevision = rev
			}
			if reqID, _ := obj["request_id"].(string); reqID != "" {
				res.RequestID = reqID
			}
			return res, nil
		}
		normalized, err := normalizeBatchActions([]map[string]any{obj})
		if err != nil {
			return nil, err
		}
		return &parsedBatchInput{Actions: normalized}, nil
	}

	// Fall back to newline-delimited JSON action objects.
	lines := strings.Split(string(data), "\n")
	for idx, line := range lines {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		var item map[string]any
		if err := json.Unmarshal([]byte(line), &item); err != nil {
			return nil, api.NewCLIError(api.ExitUsage, "invalid_json", fmt.Sprintf("decode JSON on line %d: %v", idx+1, err), "")
		}
		list = append(list, item)
	}
	normalized, err := normalizeBatchActions(list)
	if err != nil {
		return nil, err
	}
	return &parsedBatchInput{Actions: normalized}, nil
}

func normalizeBatchActions(raw []map[string]any) ([]map[string]any, error) {
	if len(raw) == 0 {
		return nil, api.NewCLIError(api.ExitUsage, "empty_batch", "batch contains no actions", "Include at least one action with a `kind` (or `command`) field.")
	}
	out := make([]map[string]any, 0, len(raw))
	for i, item := range raw {
		action := maps.Clone(item)
		if _, hasKind := action["kind"]; !hasKind {
			if cmdName, ok := action["command"].(string); ok && strings.TrimSpace(cmdName) != "" {
				action["kind"] = strings.TrimSpace(cmdName)
				delete(action, "command")
			}
		}
		kind, _ := action["kind"].(string)
		if strings.TrimSpace(kind) == "" {
			return nil, api.NewCLIError(api.ExitUsage, "invalid_action", fmt.Sprintf("action[%d] is missing `kind`", i), "Each action must set `kind` to an editor command ID.")
		}
		if _, hasArgs := action["args"]; !hasArgs {
			if _, hasVal := action["value"]; !hasVal {
				action["args"] = map[string]any{}
			}
		}
		out = append(out, action)
	}
	return out, nil
}

// resolveDryRunActions rewrites actions that support a check-first mode using
// the live command schema from the connected editor, refusing to mutate
// commands that do not support dry-run.
func resolveDryRunActions(ctx context.Context, client *api.Client, target api.EditorTarget, actions []map[string]any) ([]map[string]any, error) {
	rewritten := make([]map[string]any, 0, len(actions))
	schemaCache := map[string]*api.EditorCommandEntry{}

	lookupCommand := func(id string) (*api.EditorCommandEntry, error) {
		if entry, ok := schemaCache[id]; ok {
			return entry, nil
		}
		page, err := client.ListEditorCommands(ctx, target, id, 0, 50)
		if err != nil {
			return nil, err
		}
		for i := range page.Commands {
			if page.Commands[i].ID == id {
				entry := page.Commands[i]
				schemaCache[id] = &entry
				return &entry, nil
			}
		}
		schemaCache[id] = nil
		return nil, nil
	}

	for _, orig := range actions {
		action := maps.Clone(orig)
		kind, _ := action["kind"].(string)
		argsMap, _ := action["args"].(map[string]any)
		if argsMap == nil {
			argsMap = map[string]any{}
		} else {
			argsMap = maps.Clone(argsMap)
		}

		// Built-in check-first command for custom transitions and effects.
		switch kind {
		case "transition.define":
			rewritten = append(rewritten, map[string]any{
				"kind": "definition.test",
				"args": map[string]any{"transition": argsMap},
			})
			continue
		case "effect.define":
			rewritten = append(rewritten, map[string]any{
				"kind": "definition.test",
				"args": map[string]any{"effect": argsMap},
			})
			continue
		case "definition.test", "definition.list", "definition.get", "media.listFolder", "speech.suggestCleanup", "speech.copyText", "captions.export", "timeline.check":
			action["args"] = argsMap
			rewritten = append(rewritten, action)
			continue
		}

		entry, err := lookupCommand(kind)
		if err != nil {
			return nil, err
		}
		dryField := dryRunFieldName(entry)
		if dryField == "" {
			return nil, api.NewCLIError(
				api.ExitUsage,
				"dry_run_unsupported",
				fmt.Sprintf("command %q does not support --dry-run", kind),
				"Run without --dry-run to apply it, then use `openpost editor undo` to revert if needed.",
			)
		}
		argsMap[dryField] = true
		action["args"] = argsMap
		rewritten = append(rewritten, action)
	}
	return rewritten, nil
}

func dryRunFieldName(entry *api.EditorCommandEntry) string {
	if entry == nil || entry.ArgsSchema == nil {
		return ""
	}
	props, _ := entry.ArgsSchema["properties"].(map[string]any)
	if props == nil {
		return ""
	}
	for _, key := range []string{"dryRun", "dry_run", "checkOnly", "check_only"} {
		if _, ok := props[key]; ok {
			return key
		}
	}
	return ""
}
