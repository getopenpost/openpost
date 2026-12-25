package commands

import (
	"cmp"
	"context"
	"fmt"
	"strings"

	"github.com/spf13/cobra"

	"github.com/openpost/cli/internal/api"
	"github.com/openpost/cli/internal/config"
)

type editorFlags struct {
	session  string
	project  string
	revision string
}

func newEditorCmd() *cobra.Command {
	var flags editorFlags

	cmd := &cobra.Command{
		Use:   "editor",
		Short: "Control open Video and Image Editors from the terminal",
		Long: `Control a connected browser Video or Image Editor through the shared OpenPost MCP contract.

Keep the project open in your browser. When one editor tab is open, commands target it automatically. When several tabs are open, pick one with 'openpost editor use <session>' or pass '--session <id>'.

Exit codes:
  0  Success
  1  General error
  2  Invalid arguments, flags, or input JSON
  3  Authentication or permission error
  4  No open editor session or ambiguous session
  5  Conflict (stale revision, wrong project, history conflict, blocked export, or failed check)`,
	}

	pf := cmd.PersistentFlags()
	pf.StringVar(&flags.session, "session", "", "connected editor session ID (default: saved by editor use, $OPENPOST_EDITOR_SESSION, or the only open editor)")
	pf.StringVar(&flags.project, "project", "", "expected project ID; rejects the edit if the tab switched projects")
	pf.StringVar(&flags.revision, "revision", "", "expected authored revision; rejects stale edits")

	cmd.AddCommand(newEditorListCmd(&flags))
	cmd.AddCommand(newEditorUseCmd(&flags))
	cmd.AddCommand(newEditorStatusCmd(&flags))
	cmd.AddCommand(newEditorCommandsCmd(&flags))
	cmd.AddCommand(newEditorRunCmd(&flags))
	cmd.AddCommand(newEditorImportCmd(&flags))
	cmd.AddCommand(newEditorBuildCmd(&flags))
	cmd.AddCommand(newEditorSyncCmd(&flags))
	cmd.AddCommand(newEditorSpeedCmd(&flags))
	cmd.AddCommand(newEditorCaptionsCmd(&flags))
	cmd.AddCommand(newEditorCheckCmd(&flags))
	cmd.AddCommand(newEditorFrameCmd(&flags))
	cmd.AddCommand(newEditorExportCmd(&flags))
	cmd.AddCommand(newEditorUndoCmd(&flags))
	cmd.AddCommand(newEditorRedoCmd(&flags))
	cmd.AddCommand(newEditorDefineCmd(&flags))
	cmd.AddCommand(newEditorDefinitionsCmd(&flags))

	return cmd
}

func editorRuntime(cmd *cobra.Command, flags *editorFlags, overrideSession, overrideProject, overrideRevision string) (*config.Runtime, *api.Client, api.EditorTarget, error) {
	cfg, client, err := authenticatedRuntime(cmd)
	if err != nil {
		return nil, nil, api.EditorTarget{}, err
	}
	workspaceID, err := optionalWorkspaceID(cmd.Context(), cfg, client)
	if err != nil {
		return nil, nil, api.EditorTarget{}, err
	}
	target := api.EditorTarget{
		WorkspaceID:      workspaceID,
		SessionID:        cmp.Or(overrideSession, flags.session, cfg.EditorSession),
		ProjectID:        cmp.Or(overrideProject, flags.project),
		ExpectedRevision: cmp.Or(overrideRevision, flags.revision),
	}
	return cfg, client, target, nil
}

// optionalWorkspaceID resolves the workspace ID only when the user configured
// one, letting the server infer the workspace when a single editor is open.
func optionalWorkspaceID(ctx context.Context, cfg *config.Runtime, client *api.Client) (string, error) {
	if cfg.Workspace == "" {
		return "", nil
	}
	if cfg.Profile.WorkspaceID != "" && (cfg.Workspace == cfg.Profile.WorkspaceID || cfg.Workspace == cfg.Profile.WorkspaceName) {
		return cfg.Profile.WorkspaceID, nil
	}
	return resolveWorkspaceID(ctx, client, cfg.Workspace)
}

func newEditorListCmd(flags *editorFlags) *cobra.Command {
	return &cobra.Command{
		Use:   "list",
		Short: "List connected browser editor sessions",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			cfg, client, target, err := editorRuntime(cmd, flags, "", "", "")
			if err != nil {
				return err
			}
			sessions, err := client.ListEditorSessions(cmd.Context(), target.WorkspaceID)
			if err != nil {
				return err
			}
			activeSession := target.SessionID
			return printList(
				cfg,
				sessions,
				[]string{"CURRENT", "SESSION", "KIND", "PROJECT", "STORAGE", "REVISION"},
				"No open editor sessions. Open a Video or Image Editor in your browser and keep the tab open.",
				func(s api.EditorSession) []string {
					current := ""
					if activeSession != "" && s.ID == activeSession {
						current = "*"
					}
					project := emptyDash(s.ProjectName)
					if s.ProjectID != "" && project != s.ProjectID {
						if project == "-" {
							project = s.ProjectID
						} else {
							project = fmt.Sprintf("%s (%s)", project, shortID(s.ProjectID))
						}
					}
					return []string{
						current,
						s.ID,
						emptyDash(s.EditorKind),
						project,
						emptyDash(s.Storage),
						shortID(s.Revision),
					}
				},
			)
		},
	}
}

func newEditorUseCmd(flags *editorFlags) *cobra.Command {
	var clear bool
	cmd := &cobra.Command{
		Use:               "use <session>",
		Short:             "Select the default editor session for this profile",
		Args:              cobra.MaximumNArgs(1),
		ValidArgsFunction: completeEditorSessions(flags),
		RunE: func(cmd *cobra.Command, args []string) error {
			cfg, err := runtimeFrom(cmd)
			if err != nil {
				return err
			}
			if clear {
				if err := updateProfile(cfg.ProfileName, func(prof *config.Profile) {
					prof.EditorSession = ""
				}); err != nil {
					return err
				}
				return printerFrom(cfg).Resultf(
					map[string]string{"session_id": "", "status": "cleared"},
					"Cleared saved editor session; commands will auto-select when one editor is open.",
				)
			}
			if len(args) != 1 || strings.TrimSpace(args[0]) == "" {
				return api.NewCLIError(api.ExitUsage, "missing_session", "a session ID is required (or pass --clear)", "Run `openpost editor list` to see open sessions.")
			}
			_, client, target, err := editorRuntime(cmd, flags, "", "", "")
			if err != nil {
				return err
			}
			sessions, err := client.ListEditorSessions(cmd.Context(), target.WorkspaceID)
			if err != nil {
				return err
			}
			selected, err := matchEditorSession(sessions, args[0])
			if err != nil {
				return err
			}
			if err := updateProfile(cfg.ProfileName, func(prof *config.Profile) {
				prof.EditorSession = selected.ID
			}); err != nil {
				return err
			}
			name := selected.ProjectName
			if name == "" {
				name = selected.ProjectID
			}
			return printerFrom(cfg).Resultf(
				selected,
				"Using editor session %s (%s, %s).",
				selected.ID,
				name,
				selected.EditorKind,
			)
		},
	}
	cmd.Flags().BoolVar(&clear, "clear", false, "clear the saved editor session and return to automatic selection")
	return cmd
}

func matchEditorSession(sessions []api.EditorSession, selector string) (*api.EditorSession, error) {
	selector = strings.TrimSpace(selector)
	if len(sessions) == 0 {
		return nil, api.NewCLIError(api.ExitNoEditor, "no_editor", "no open editor sessions found", "Open a project in the OpenPost editor and keep that browser tab open.")
	}
	// Exact session ID match wins first.
	for i := range sessions {
		if sessions[i].ID == selector {
			return &sessions[i], nil
		}
	}
	// Then unique prefix or project ID / name match.
	var matches []api.EditorSession
	for _, s := range sessions {
		if strings.HasPrefix(s.ID, selector) || s.ProjectID == selector || strings.EqualFold(s.ProjectName, selector) {
			matches = append(matches, s)
		}
	}
	if len(matches) == 1 {
		return &matches[0], nil
	}
	if len(matches) > 1 {
		ids := make([]string, 0, len(matches))
		for _, m := range matches {
			ids = append(ids, m.ID)
		}
		return nil, api.NewCLIError(api.ExitNoEditor, "ambiguous_session", fmt.Sprintf("selector %q matches several sessions: %s", selector, strings.Join(ids, ", ")), "Pass the full session ID from `openpost editor list`.")
	}
	return nil, api.NewCLIError(api.ExitNoEditor, "session_not_found", fmt.Sprintf("editor session %q not found", selector), "Run `openpost editor list` to see active sessions.")
}

func newEditorStatusCmd(flags *editorFlags) *cobra.Command {
	var kind string
	cmd := &cobra.Command{
		Use:   "status",
		Short: "Show the open editor project, revision, sequence, and playhead",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			cfg, client, target, err := editorRuntime(cmd, flags, "", "", "")
			if err != nil {
				return err
			}
			ctxInfo, raw, err := client.GetEditorContext(cmd.Context(), target, kind)
			if err != nil {
				return err
			}
			p := printerFrom(cfg)
			if cfg.AsJSON {
				return p.PrintJSON(raw)
			}
			rows := [][]string{
				{"PROJECT", formatProjectLabel(ctxInfo.ProjectName, ctxInfo.ProjectID)},
				{"KIND", emptyDash(ctxInfo.EditorKind)},
				{"STORAGE", emptyDash(ctxInfo.Storage)},
				{"REVISION", emptyDash(ctxInfo.Revision)},
				{"SAVE STATE", emptyDash(ctxInfo.SaveState)},
			}
			if ctxInfo.EditorKind == "image" {
				rows = append(rows, []string{"ACTIVE PAGE", emptyDash(ctxInfo.ActivePageID)})
				if len(ctxInfo.SelectedLayerIDs) > 0 {
					rows = append(rows, []string{"SELECTED LAYERS", strings.Join(ctxInfo.SelectedLayerIDs, ", ")})
				}
			} else {
				rows = append(rows, []string{"SEQUENCE", emptyDash(ctxInfo.ActiveSequenceID)})
				if ctxInfo.Canvas != nil {
					rows = append(rows, []string{"CANVAS", fmt.Sprintf("%dx%d", ctxInfo.Canvas.Width, ctxInfo.Canvas.Height)})
				}
				if ctxInfo.FPS > 0 {
					rows = append(rows, []string{"FPS", fmt.Sprintf("%g", ctxInfo.FPS)})
					rows = append(rows, []string{"DURATION", fmt.Sprintf("%.2fs (%d frames)", float64(ctxInfo.DurationFrames)/ctxInfo.FPS, ctxInfo.DurationFrames)})
					rows = append(rows, []string{"PLAYHEAD", fmt.Sprintf("%.2fs (frame %d)", float64(ctxInfo.PlayheadFrame)/ctxInfo.FPS, ctxInfo.PlayheadFrame)})
				} else {
					rows = append(rows, []string{"DURATION", fmt.Sprintf("%d frames", ctxInfo.DurationFrames)})
					rows = append(rows, []string{"PLAYHEAD", fmt.Sprintf("frame %d", ctxInfo.PlayheadFrame)})
				}
				if len(ctxInfo.Sequences) > 0 {
					rows = append(rows, []string{"SEQUENCES", fmt.Sprintf("%d", len(ctxInfo.Sequences))})
				}
			}
			p.Table([]string{"FIELD", "VALUE"}, rows)
			return nil
		},
	}
	cmd.Flags().StringVar(&kind, "kind", "", "narrow to video or image when both editors are open")
	_ = cmd.RegisterFlagCompletionFunc("kind", staticCompletions("video", "image"))
	return cmd
}

func formatProjectLabel(name, id string) string {
	if name == "" {
		return emptyDash(id)
	}
	if id == "" || name == id {
		return name
	}
	return fmt.Sprintf("%s (%s)", name, id)
}

func shortID(id string) string {
	id = strings.TrimSpace(id)
	if id == "" {
		return "-"
	}
	if len(id) > 12 {
		return id[:12]
	}
	return id
}

func staticCompletions(values ...string) func(*cobra.Command, []string, string) ([]string, cobra.ShellCompDirective) {
	return func(_ *cobra.Command, _ []string, toComplete string) ([]string, cobra.ShellCompDirective) {
		matches := make([]string, 0, len(values))
		for _, v := range values {
			if strings.HasPrefix(v, toComplete) {
				matches = append(matches, v)
			}
		}
		return matches, cobra.ShellCompDirectiveNoFileComp
	}
}

func completionEditorRuntime(cmd *cobra.Command, flags *editorFlags) (context.Context, *api.Client, api.EditorTarget, error) {
	ctx := cmd.Context()
	if ctx == nil {
		ctx = context.Background()
	}
	getStr := func(name string) string {
		if f := cmd.Flag(name); f != nil {
			return f.Value.String()
		}
		return ""
	}
	// Cobra runs root PersistentPreRunE on __complete before parsing target flags,
	// so reload config using the target command's parsed flags.
	cfg, err := config.Load(config.FlagOverrides{
		Profile:   getStr("profile"),
		Instance:  getStr("instance"),
		Workspace: getStr("workspace"),
		Token:     getStr("token"),
	})
	if err != nil {
		return ctx, nil, api.EditorTarget{}, err
	}
	client, err := clientFrom(cfg)
	if err != nil {
		return ctx, nil, api.EditorTarget{}, err
	}
	workspaceID, err := optionalWorkspaceID(ctx, cfg, client)
	if err != nil {
		return ctx, nil, api.EditorTarget{}, err
	}
	target := api.EditorTarget{
		WorkspaceID: workspaceID,
		SessionID:   cmp.Or(flags.session, cfg.EditorSession),
	}
	return ctx, client, target, nil
}

func completeEditorSessions(flags *editorFlags) func(*cobra.Command, []string, string) ([]string, cobra.ShellCompDirective) {
	return func(cmd *cobra.Command, args []string, toComplete string) ([]string, cobra.ShellCompDirective) {
		if len(args) > 0 {
			return nil, cobra.ShellCompDirectiveNoFileComp
		}
		ctx, client, target, err := completionEditorRuntime(cmd, flags)
		if err != nil {
			return nil, cobra.ShellCompDirectiveNoFileComp
		}
		sessions, err := client.ListEditorSessions(ctx, target.WorkspaceID)
		if err != nil {
			return nil, cobra.ShellCompDirectiveNoFileComp
		}
		out := make([]string, 0, len(sessions))
		for _, s := range sessions {
			if !strings.HasPrefix(s.ID, toComplete) {
				continue
			}
			desc := strings.TrimSpace(s.ProjectName)
			if desc == "" {
				desc = s.ProjectID
			}
			out = append(out, fmt.Sprintf("%s\t%s (%s)", s.ID, desc, s.EditorKind))
		}
		return out, cobra.ShellCompDirectiveNoFileComp
	}
}

func completeEditorCommands(flags *editorFlags) func(*cobra.Command, []string, string) ([]string, cobra.ShellCompDirective) {
	return func(cmd *cobra.Command, args []string, toComplete string) ([]string, cobra.ShellCompDirective) {
		if len(args) > 0 {
			return nil, cobra.ShellCompDirectiveNoFileComp
		}
		ctx, client, target, err := completionEditorRuntime(cmd, flags)
		if err != nil {
			return nil, cobra.ShellCompDirectiveNoFileComp
		}
		page, err := client.ListEditorCommands(ctx, target, toComplete, 0, 50)
		if err != nil {
			return nil, cobra.ShellCompDirectiveNoFileComp
		}
		out := make([]string, 0, len(page.Commands))
		for _, entry := range page.Commands {
			if toComplete != "" && !strings.HasPrefix(entry.ID, toComplete) {
				continue
			}
			desc := firstSentence(entry.Description)
			if desc == "" {
				desc = entry.Label
			}
			out = append(out, fmt.Sprintf("%s\t%s", entry.ID, desc))
		}
		return out, cobra.ShellCompDirectiveNoFileComp
	}
}
