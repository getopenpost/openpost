package commands

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image/jpeg"
	"image/png"
	"math"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/spf13/cobra"

	"github.com/openpost/cli/internal/api"
)

// ExportWaitSeconds controls the server-side long-poll duration per status call.
// Tests can set this to 0 so export loops finish immediately.
var ExportWaitSeconds = 5

var exportSignalNotifyContext = signal.NotifyContext

func newEditorFrameCmd(flags *editorFlags) *cobra.Command {
	var (
		outputPath string
		frameFlag  int
		pageID     string
		mediaID    string
	)

	cmd := &cobra.Command{
		Use:   "frame [<time>] -o <file.png|file.jpg>",
		Short: "Render a single composed frame or page to an image file",
		Long: `Render one composed frame from the open Video Editor (preview_render), a source media frame (--media, media_frame), or an Image Editor page (--page).

<time> accepts seconds (12.5 or 12.5s), timecodes (01:30 or 00:01:30.5), or an exact frame number with an 'f' suffix (150f). When -o ends in .png, the JPEG preview is converted to PNG.`,
		Example: `openpost editor frame 12.5 -o frame.png
openpost editor frame 01:30 -o check.png
openpost editor frame 150f -o exact.jpg
openpost editor frame --page page_1 -o cover.png`,
		Args: cobra.MaximumNArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			cfg, client, target, err := editorRuntime(cmd, flags, "", "", "")
			if err != nil {
				return err
			}
			if outputPath == "" && !cfg.AsJSON {
				return api.NewCLIError(api.ExitUsage, "missing_output", "-o <file> is required to save the rendered frame", "Example: `openpost editor frame 12.5 -o frame.png`")
			}

			tool := api.MCPToolPreviewRender
			callArgs := map[string]any{}

			switch {
			case mediaID != "":
				tool = api.MCPToolMediaFrame
				callArgs["media_id"] = mediaID
				sec := 0.0
				if len(args) == 1 {
					parsed, isFrame, err := parseEditorTime(args[0])
					if err != nil {
						return err
					}
					if isFrame {
						return api.NewCLIError(api.ExitUsage, "invalid_time", "--media takes source time in seconds, not a frame suffix", "Example: `openpost editor frame 12.5 --media med_1 -o src.png`")
					}
					sec = parsed
				}
				callArgs["time_seconds"] = sec
			case pageID != "":
				callArgs["page_id"] = pageID
			case cmd.Flags().Changed("frame"):
				if frameFlag < 0 {
					return api.NewCLIError(api.ExitUsage, "invalid_frame", "--frame cannot be negative", "")
				}
				callArgs["frame"] = frameFlag
			case len(args) == 1:
				val, isFrame, err := parseEditorTime(args[0])
				if err != nil {
					return err
				}
				if isFrame {
					callArgs["frame"] = int(val)
				} else {
					ctxInfo, _, err := client.GetEditorContext(cmd.Context(), target, "video")
					if err != nil {
						return err
					}
					if ctxInfo.FPS <= 0 {
						return api.NewCLIError(api.ExitError, "missing_fps", "connected editor did not report a frame rate", "Pass an explicit frame number with `--frame <n>` or `<n>f`.")
					}
					callArgs["frame"] = int(math.Round(val * ctxInfo.FPS))
					if target.ProjectID == "" && ctxInfo.ProjectID != "" {
						target.ProjectID = ctxInfo.ProjectID
					}
				}
			default:
				// Default to the current playhead / active page from editor_context.
				ctxInfo, _, err := client.GetEditorContext(cmd.Context(), target, "")
				if err != nil {
					return err
				}
				if ctxInfo.EditorKind == "image" {
					callArgs["page_id"] = ctxInfo.ActivePageID
				} else {
					callArgs["frame"] = ctxInfo.PlayheadFrame
				}
				if target.ProjectID == "" && ctxInfo.ProjectID != "" {
					target.ProjectID = ctxInfo.ProjectID
				}
			}

			preview, err := client.RenderEditorPreview(cmd.Context(), tool, target, callArgs)
			if err != nil {
				return err
			}
			if outputPath != "" && len(preview.ImageData) == 0 {
				return api.NewCLIError(api.ExitError, "missing_image", "editor preview did not include image data", "")
			}

			writtenMime := preview.MimeType
			writtenBytes := len(preview.ImageData)
			if outputPath != "" {
				outBytes, outMime, err := encodePreviewForPath(outputPath, preview.ImageData, preview.MimeType)
				if err != nil {
					return err
				}
				if err := writeFileSafe(outputPath, outBytes); err != nil {
					return err
				}
				writtenMime = outMime
				writtenBytes = len(outBytes)
			}

			var meta map[string]any
			_ = json.Unmarshal(preview.Metadata, &meta)
			if meta == nil {
				meta = map[string]any{}
			}
			if outputPath != "" {
				meta["output_path"] = outputPath
				meta["mime_type"] = writtenMime
				meta["bytes"] = writtenBytes
			}

			p := printerFrom(cfg)
			if cfg.AsJSON {
				return p.PrintJSON(meta)
			}
			width, _ := meta["width_px"].(float64)
			height, _ := meta["height_px"].(float64)
			if frameVal, ok := meta["frame"].(float64); ok {
				p.Printf("Saved frame %d (%dx%d) to %s.", int(frameVal), int(width), int(height), outputPath)
			} else if pageVal, ok := meta["page_id"].(string); ok && pageVal != "" {
				p.Printf("Saved page %s (%dx%d) to %s.", pageVal, int(width), int(height), outputPath)
			} else {
				p.Printf("Saved frame (%dx%d) to %s.", int(width), int(height), outputPath)
			}
			return nil
		},
	}

	cmd.Flags().StringVarP(&outputPath, "output", "o", "", "output image file path (.png or .jpg)")
	cmd.Flags().IntVar(&frameFlag, "frame", 0, "exact sequence frame number to render")
	cmd.Flags().StringVar(&pageID, "page", "", "Image Editor page ID to render")
	cmd.Flags().StringVar(&mediaID, "media", "", "source media ID to inspect directly instead of the composed timeline")
	return cmd
}

// parseEditorTime parses "12.5", "12.5s", "01:30", "00:01:30.5", or "150f".
// Returns (value, isFrame, error).
func parseEditorTime(raw string) (float64, bool, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return 0, false, api.NewCLIError(api.ExitUsage, "invalid_time", "time value is empty", "")
	}
	if strings.HasSuffix(strings.ToLower(s), "f") {
		numStr := strings.TrimSuffix(strings.ToLower(s), "f")
		f, err := strconv.Atoi(numStr)
		if err != nil || f < 0 {
			return 0, false, api.NewCLIError(api.ExitUsage, "invalid_time", fmt.Sprintf("invalid frame value %q", raw), "Use a non-negative integer followed by 'f', like 150f.")
		}
		return float64(f), true, nil
	}
	if strings.Contains(s, ":") {
		parts := strings.Split(s, ":")
		if len(parts) < 2 || len(parts) > 3 {
			return 0, false, api.NewCLIError(api.ExitUsage, "invalid_time", fmt.Sprintf("invalid timecode %q", raw), "Use MM:SS(.frac) or HH:MM:SS(.frac).")
		}
		total := 0.0
		for i, part := range parts {
			var v float64
			var err error
			if i == len(parts)-1 {
				v, err = strconv.ParseFloat(part, 64)
			} else {
				var iv int
				iv, err = strconv.Atoi(part)
				v = float64(iv)
			}
			if err != nil || v < 0 {
				return 0, false, api.NewCLIError(api.ExitUsage, "invalid_time", fmt.Sprintf("invalid timecode %q", raw), "Use MM:SS(.frac) or HH:MM:SS(.frac).")
			}
			total = total*60 + v
		}
		return total, false, nil
	}
	trimmed := strings.TrimSuffix(strings.ToLower(s), "s")
	sec, err := strconv.ParseFloat(trimmed, 64)
	if err != nil || sec < 0 || math.IsNaN(sec) || math.IsInf(sec, 0) {
		return 0, false, api.NewCLIError(api.ExitUsage, "invalid_time", fmt.Sprintf("invalid time %q", raw), "Use seconds (12.5), timecode (01:30), or frames (150f).")
	}
	return sec, false, nil
}

func encodePreviewForPath(path string, raw []byte, mimeType string) ([]byte, string, error) {
	if strings.EqualFold(filepath.Ext(path), ".png") && (mimeType == "" || mimeType == "image/jpeg") {
		img, err := jpeg.Decode(bytes.NewReader(raw))
		if err != nil {
			return nil, "", fmt.Errorf("decode preview JPEG for PNG output: %w", err)
		}
		var buf bytes.Buffer
		if err := png.Encode(&buf, img); err != nil {
			return nil, "", fmt.Errorf("encode PNG output: %w", err)
		}
		return buf.Bytes(), "image/png", nil
	}
	if mimeType == "" {
		mimeType = "image/jpeg"
	}
	return raw, mimeType, nil
}

func newEditorExportCmd(flags *editorFlags) *cobra.Command {
	var (
		outputPath  string
		format      string
		codec       string
		quality     string
		width       int
		height      int
		startFrame  int
		endFrame    int
		captions    string
		destination string
		pageID      string
		requestID   string
		dryRun      bool
		noWait      bool
	)

	cmd := &cobra.Command{
		Use:   "export [-o video.mp4]",
		Short: "Export the open editor project with progress",
		Long: `Start an export in the connected browser editor (export_start), follow progress through editor_job_status, and download the finished file to -o when requested.

Pass --dry-run to inspect export_preflight blockers, render path, and suggested fixes without exporting.`,
		Example: `openpost editor export -o video.mp4
openpost editor export -o clip.mp4 --quality high --captions sidecar
openpost editor export --dry-run --format mp4
openpost editor export --page page_1 -o cover.png`,
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			cfg, client, target, err := editorRuntime(cmd, flags, "", "", "")
			if err != nil {
				return err
			}

			resolvedFormat := strings.ToLower(strings.TrimSpace(format))
			if resolvedFormat == "" {
				resolvedFormat = inferExportFormat(outputPath)
			}
			isImageFormat := resolvedFormat == "png" || resolvedFormat == "jpeg" || resolvedFormat == "webp"

			if noWait && outputPath != "" {
				return api.NewCLIError(api.ExitUsage, "no_wait_output", "--no-wait returns before there is a file to save to -o", "Drop --no-wait to save the file, or drop -o to only start the export.")
			}

			options := map[string]any{
				"format": resolvedFormat,
			}
			if codec != "" {
				options["codec"] = codec
			}
			if quality != "" {
				options["quality"] = quality
			}
			if width > 0 || height > 0 {
				if width <= 0 || height <= 0 {
					return api.NewCLIError(api.ExitUsage, "invalid_dimensions", "--width and --height must be passed together", "")
				}
				options["width"] = width
				options["height"] = height
			}
			if cmd.Flags().Changed("start-frame") {
				options["start_frame"] = startFrame
			}
			if cmd.Flags().Changed("end-frame") {
				options["end_frame"] = endFrame
			}
			if captions != "" {
				options["captions"] = captions
			}
			if pageID != "" {
				options["page_id"] = pageID
			}

			if dryRun {
				if isImageFormat {
					return api.NewCLIError(api.ExitUsage, "dry_run_unsupported", "export_preflight is only available for video formats (mp4, mov, webm, mkv)", "")
				}
				delete(options, "page_id")
				return runExportPreflightCheck(cmd, cfg, client, target, options)
			}

			if !isImageFormat {
				if destination != "" {
					options["destination"] = destination
				} else if outputPath != "" {
					// Downloading to -o requires the exported artifact to be uploaded to Workspace Media.
					options["destination"] = "workspace_media"
				}
			}
			if strings.TrimSpace(requestID) != "" {
				options["request_id"] = strings.TrimSpace(requestID)
			}

			job, err := client.StartEditorExport(cmd.Context(), target, options)
			if err != nil {
				return err
			}
			if job.ProjectID != "" && target.ProjectID == "" {
				target.ProjectID = job.ProjectID
			}

			if noWait {
				return printerFrom(cfg).Resultf(job, "Started export %s (%s).", job.ExportID, job.Status)
			}

			showProgress := !cfg.AsJSON && !cfg.Quiet
			isTTY := isTerminal(cmd.ErrOrStderr())
			lastLine := ""
			emitProgress := func(j *api.EditorExportJob) {
				if !showProgress {
					return
				}
				pct := int(math.Round(j.Progress * 100))
				line := fmt.Sprintf("Exporting %d%%", pct)
				if j.Phase != "" {
					line += fmt.Sprintf(" (%s)", j.Phase)
				}
				if j.ETASeconds != nil && *j.ETASeconds > 0 {
					line += fmt.Sprintf(" ETA %s", (time.Duration(*j.ETASeconds) * time.Second).String())
				}
				if line == lastLine {
					return
				}
				lastLine = line
				if isTTY {
					_, _ = fmt.Fprintf(cmd.ErrOrStderr(), "\r%s", line)
				} else {
					_, _ = fmt.Fprintln(cmd.ErrOrStderr(), line)
				}
			}

			// Ctrl+C stops the export in the browser too, not only this command.
			ctx, stopListening := exportSignalNotifyContext(cmd.Context(), os.Interrupt, syscall.SIGTERM)
			defer stopListening()

			emitProgress(job)
			for job.Status == "running" || job.Status == "cancelling" {
				next, pollErr := client.EditorExportStatus(ctx, target, job.ExportID, ExportWaitSeconds)
				if pollErr != nil {
					if showProgress && isTTY && lastLine != "" {
						_, _ = fmt.Fprintln(cmd.ErrOrStderr())
					}
					if ctx.Err() == nil {
						return pollErr
					}
					stopListening()
					cancelCtx, done := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
					defer done()
					if err := client.CancelEditorExport(cancelCtx, target, job.ExportID); err != nil {
						return fmt.Errorf("stop export %s: %w", job.ExportID, err)
					}
					return api.NewCLIError(api.ExitError, "export_cancelled", "export was canceled", "")
				}
				job = next
				emitProgress(job)
			}
			if showProgress && isTTY && lastLine != "" {
				_, _ = fmt.Fprintln(cmd.ErrOrStderr())
			}

			if job.Status == "cancelled" {
				return api.NewCLIError(api.ExitError, "export_cancelled", "export was canceled", "")
			}
			if job.Status != "completed" {
				msg := job.Error
				if msg == "" {
					msg = fmt.Sprintf("export ended with status %q", job.Status)
				}
				return api.NewCLIError(api.ExitError, "export_failed", msg, "Run `openpost editor check --export` to check for blockers.")
			}

			var artifact api.EditorExportArtifact
			_ = json.Unmarshal(job.Result, &artifact)

			var downloadedBytes int64
			downloaded := false
			if outputPath != "" {
				if artifact.MediaID == "" {
					return api.NewCLIError(
						api.ExitError,
						"export_not_downloadable",
						fmt.Sprintf("export finished locally at %q with no workspace media_id to download", artifact.SavedPath),
						"Omit `--destination project` so the browser uploads the export for CLI download.",
					)
				}
				if err := ensureParentDir(outputPath); err != nil {
					return err
				}
				f, err := os.CreateTemp(filepath.Dir(outputPath), ".openpost-*.part")
				if err != nil {
					return fmt.Errorf("create output file: %w", err)
				}
				tmpPath := f.Name()
				n, dlErr := client.DownloadMedia(ctx, artifact.MediaID, f)
				closeErr := f.Close()
				if dlErr != nil {
					_ = os.Remove(tmpPath)
					return dlErr
				}
				if closeErr != nil {
					_ = os.Remove(tmpPath)
					return closeErr
				}
				if err := os.Rename(tmpPath, outputPath); err != nil {
					_ = os.Remove(tmpPath)
					return fmt.Errorf("finalize output file: %w", err)
				}
				downloadedBytes = n
				downloaded = true
			}

			p := printerFrom(cfg)
			if cfg.AsJSON {
				out := map[string]any{
					"export_id":   job.ExportID,
					"project_id":  job.ProjectID,
					"revision":    job.Revision,
					"status":      job.Status,
					"result":      artifact,
					"finished_at": job.FinishedAt,
				}
				if downloaded {
					out["output_path"] = outputPath
					out["downloaded_bytes"] = downloadedBytes
				}
				return p.PrintJSON(out)
			}

			switch {
			case downloaded:
				p.Printf("Exported to %s (%d bytes).", outputPath, downloadedBytes)
			case artifact.SavedPath != "":
				p.Printf("Exported to project folder: %s.", artifact.SavedPath)
			case artifact.MediaID != "":
				p.Printf("Exported to Workspace Media: %s.", artifact.MediaID)
			default:
				p.Printf("Export %s completed.", job.ExportID)
			}
			if artifact.RenderPath != "" {
				p.Printf("Render path: %s", artifact.RenderPath)
			}
			if artifact.MediaID != "" {
				p.Printf("Media ID: %s", artifact.MediaID)
			}
			for _, w := range artifact.Warnings {
				p.Printf("Warning: %s", w)
			}
			return nil
		},
	}

	cmd.Flags().StringVarP(&outputPath, "output", "o", "", "download the finished export to this local file path")
	cmd.Flags().StringVar(&format, "format", "", "output format: mp4, mov, webm, mkv, png, jpeg, or webp (inferred from -o or mp4)")
	cmd.Flags().StringVar(&codec, "codec", "", "video codec: avc, hevc, vp9, or av1")
	cmd.Flags().StringVar(&quality, "quality", "", "video quality: draft, standard, or high")
	cmd.Flags().IntVar(&width, "width", 0, "video output width in pixels (pass with --height)")
	cmd.Flags().IntVar(&height, "height", 0, "video output height in pixels (pass with --width)")
	cmd.Flags().IntVar(&startFrame, "start-frame", 0, "first active-sequence frame to export")
	cmd.Flags().IntVar(&endFrame, "end-frame", 0, "exclusive end frame to export")
	cmd.Flags().StringVar(&captions, "captions", "", "caption mode: burn, sidecar, embedded, or none")
	cmd.Flags().StringVar(&destination, "destination", "", "video export destination: project or workspace_media")
	cmd.Flags().StringVar(&pageID, "page", "", "Image Editor page ID to export")
	cmd.Flags().StringVar(&requestID, "request-id", "", "stable idempotency key for safe retries")
	cmd.Flags().BoolVar(&dryRun, "dry-run", false, "run export_preflight without exporting")
	cmd.Flags().BoolVar(&noWait, "no-wait", false, "return immediately after starting the export")

	_ = cmd.RegisterFlagCompletionFunc("format", staticCompletions("mp4", "mov", "webm", "mkv", "png", "jpeg", "webp"))
	_ = cmd.RegisterFlagCompletionFunc("codec", staticCompletions("avc", "hevc", "vp9", "av1"))
	_ = cmd.RegisterFlagCompletionFunc("quality", staticCompletions("draft", "standard", "high"))
	_ = cmd.RegisterFlagCompletionFunc("captions", staticCompletions("burn", "sidecar", "embedded", "none"))
	_ = cmd.RegisterFlagCompletionFunc("destination", staticCompletions("project", "workspace_media"))
	return cmd
}

func inferExportFormat(outputPath string) string {
	switch strings.ToLower(filepath.Ext(outputPath)) {
	case ".mov":
		return "mov"
	case ".webm":
		return "webm"
	case ".mkv":
		return "mkv"
	case ".png":
		return "png"
	case ".jpg", ".jpeg":
		return "jpeg"
	case ".webp":
		return "webp"
	default:
		return "mp4"
	}
}

func normalizeExportOptionKeys(in map[string]any) map[string]any {
	out := make(map[string]any, len(in))
	for k, v := range in {
		switch k {
		case "start-frame":
			out["start_frame"] = v
		case "end-frame":
			out["end_frame"] = v
		default:
			out[k] = v
		}
	}
	return out
}

func printExportPreflight(p interface {
	Printf(string, ...any)
	Table([]string, [][]string)
}, raw json.RawMessage) {
	var pf struct {
		CanExport      bool   `json:"can_export"`
		RenderPath     string `json:"render_path"`
		EstimatedBytes int64  `json:"estimated_bytes"`
		Checks         []struct {
			ID       string `json:"id"`
			Severity string `json:"severity"`
		} `json:"checks"`
		Blockers []map[string]any `json:"blockers"`
		Fixes    []map[string]any `json:"fixes"`
	}
	if err := json.Unmarshal(raw, &pf); err != nil {
		p.Printf("%s", string(raw))
		return
	}
	p.Printf("Can export: %s", yesNo(pf.CanExport))
	if pf.RenderPath != "" {
		p.Printf("Render path: %s", pf.RenderPath)
	}
	if pf.EstimatedBytes > 0 {
		p.Printf("Estimated size: %d bytes", pf.EstimatedBytes)
	}
	if len(pf.Checks) > 0 {
		rows := make([][]string, 0, len(pf.Checks))
		for _, c := range pf.Checks {
			rows = append(rows, []string{c.Severity, c.ID})
		}
		p.Table([]string{"SEVERITY", "CHECK"}, rows)
	}
	if len(pf.Blockers) > 0 {
		rows := make([][]string, 0, len(pf.Blockers))
		for _, b := range pf.Blockers {
			rows = append(rows, []string{
				firstNonEmpty(stringVal(b["code"]), stringVal(b["id"]), "blocker"),
				firstNonEmpty(stringVal(b["message"]), formatCompactResult(b)),
			})
		}
		p.Table([]string{"BLOCKER", "DETAIL"}, rows)
	}
	if len(pf.Fixes) > 0 {
		rows := make([][]string, 0, len(pf.Fixes))
		for _, f := range pf.Fixes {
			rows = append(rows, []string{
				firstNonEmpty(stringVal(f["id"]), stringVal(f["command"]), "fix"),
				formatCompactResult(f),
			})
		}
		p.Table([]string{"FIX", "DETAIL"}, rows)
	}
}

func ensureParentDir(path string) error {
	dir := filepath.Dir(path)
	if dir == "" || dir == "." {
		return nil
	}
	return os.MkdirAll(dir, 0o755)
}
