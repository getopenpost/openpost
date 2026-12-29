package commands

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/zalando/go-keyring"

	"github.com/openpost/cli/internal/api"
)

type recordedMCPCall struct {
	Tool string
	Args map[string]any
}

type fakeEditorRelay struct {
	mu      sync.Mutex
	calls   []recordedMCPCall
	handler func(tool string, args map[string]any) (any, []map[string]any, error)
	media   map[string][]byte
	uploads int
}

func newFakeEditorServer(t *testing.T, relay *fakeEditorRelay) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/mcp":
			var rpc struct {
				ID     any `json:"id"`
				Method string
				Params struct {
					Name      string         `json:"name"`
					Arguments map[string]any `json:"arguments"`
				} `json:"params"`
			}
			if err := json.NewDecoder(r.Body).Decode(&rpc); err != nil {
				t.Fatalf("decode /mcp body: %v", err)
			}
			relay.mu.Lock()
			relay.calls = append(relay.calls, recordedMCPCall{Tool: rpc.Params.Name, Args: rpc.Params.Arguments})
			relay.mu.Unlock()

			structured, content, callErr := relay.handler(rpc.Params.Name, rpc.Params.Arguments)
			w.Header().Set("Content-Type", "application/json")
			if callErr != nil {
				_ = json.NewEncoder(w).Encode(map[string]any{
					"jsonrpc": "2.0",
					"id":      rpc.ID,
					"error":   map[string]any{"code": -32602, "message": callErr.Error()},
				})
				return
			}
			if content == nil {
				content = []map[string]any{{"type": "text", "text": "ok"}}
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"jsonrpc": "2.0",
				"id":      rpc.ID,
				"result": map[string]any{
					"content":           content,
					"structuredContent": structured,
				},
			})
		case strings.HasPrefix(r.URL.Path, "/media/"):
			id := strings.TrimPrefix(r.URL.Path, "/media/")
			relay.mu.Lock()
			data, ok := relay.media[id]
			relay.mu.Unlock()
			if !ok {
				http.NotFound(w, r)
				return
			}
			w.Header().Set("Content-Type", "video/mp4")
			_, _ = w.Write(data)
		case r.URL.Path == "/api/v1/workspaces":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`[{"id":"ws-1","name":"Studio"}]`))
		case r.URL.Path == "/api/v1/media/upload-session":
			relay.mu.Lock()
			relay.uploads++
			id := "med_up_" + string(rune('0'+relay.uploads))
			relay.mu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"media_id": id,
				"deduped":  true,
			})
		default:
			http.NotFound(w, r)
		}
	}))
}

func relayCompleted(result any) map[string]any {
	return map[string]any{
		"request": map[string]any{
			"id":     "req-1",
			"status": "completed",
			"result": result,
		},
	}
}

func relayFailed(code, message string) map[string]any {
	return map[string]any{
		"request": map[string]any{
			"id":     "req-1",
			"status": "failed",
			"error":  map[string]any{"code": code, "message": message},
		},
	}
}

func runRootInConfigDir(t *testing.T, configDir string, stdin string, args ...string) (string, string, error) {
	t.Helper()
	t.Setenv("OPENPOST_CONFIG_DIR", configDir)
	keyring.MockInit()
	var stdout, stderr bytes.Buffer
	root := NewRoot("test")
	root.SetOut(&stdout)
	root.SetErr(&stderr)
	if stdin != "" {
		root.SetIn(strings.NewReader(stdin))
	}
	root.SetArgs(args)
	err := root.Execute()
	return stdout.String(), stderr.String(), err
}

func tinyJPEGBytes(t *testing.T) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 8, 6))
	for y := 0; y < 6; y++ {
		for x := 0; x < 8; x++ {
			img.Set(x, y, color.RGBA{R: 40, G: 120, B: 200, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 85}); err != nil {
		t.Fatalf("encode jpeg: %v", err)
	}
	return buf.Bytes()
}

func TestEditorListUseAndStatus(t *testing.T) {
	relay := &fakeEditorRelay{
		handler: func(tool string, args map[string]any) (any, []map[string]any, error) {
			switch tool {
			case api.MCPToolEditorSessions:
				return map[string]any{
					"sessions": []map[string]any{
						{
							"id":           "sess_video_001",
							"workspace_id": "ws-1",
							"project_id":   "proj_1",
							"project_name": "Launch Demo",
							"editor_kind":  "video",
							"storage":      "local",
							"revision":     "abcdef1234567890",
						},
						{
							"id":           "sess_image_002",
							"workspace_id": "ws-1",
							"project_id":   "proj_2",
							"project_name": "Thumbnail",
							"editor_kind":  "image",
							"storage":      "cloud",
							"revision":     "998877665544",
						},
					},
				}, nil, nil
			case api.MCPToolEditorContext:
				if args["session_id"] != "sess_video_001" {
					t.Errorf("editor_context session_id = %v, want sess_video_001", args["session_id"])
				}
				return relayCompleted(map[string]any{
					"project_id":         "proj_1",
					"project_name":       "Launch Demo",
					"storage":            "local",
					"editor_kind":        "video",
					"revision":           "abcdef1234567890",
					"active_sequence_id": "seq_main",
					"canvas":             map[string]any{"width": 1920, "height": 1080},
					"fps":                30,
					"duration_frames":    900,
					"playhead_frame":     150,
					"save_state":         "saved",
				}), nil, nil
			default:
				t.Fatalf("unexpected tool %s", tool)
				return nil, nil, nil
			}
		},
	}
	srv := newFakeEditorServer(t, relay)
	defer srv.Close()

	cfgDir := t.TempDir()
	base := []string{"--instance", srv.URL, "--token", "op_cli_tok"}

	out, _, err := runRootInConfigDir(t, cfgDir, "", append(base, "editor", "list")...)
	if err != nil {
		t.Fatalf("editor list: %v", err)
	}
	if !strings.Contains(out, "sess_video_001") || !strings.Contains(out, "Launch Demo") {
		t.Fatalf("editor list output = %q", out)
	}

	// Select by unique prefix and verify persistence across subsequent calls.
	out, _, err = runRootInConfigDir(t, cfgDir, "", append(base, "editor", "use", "sess_video")...)
	if err != nil {
		t.Fatalf("editor use: %v", err)
	}
	if !strings.Contains(out, "sess_video_001") {
		t.Fatalf("editor use output = %q", out)
	}

	out, _, err = runRootInConfigDir(t, cfgDir, "", append(base, "editor", "status")...)
	if err != nil {
		t.Fatalf("editor status: %v", err)
	}
	if !strings.Contains(out, "1920x1080") || !strings.Contains(out, "Launch Demo") {
		t.Fatalf("editor status output = %q", out)
	}

	// JSON mode returns the raw context object.
	out, _, err = runRootInConfigDir(t, cfgDir, "", append(base, "--json", "editor", "status")...)
	if err != nil {
		t.Fatalf("editor status --json: %v", err)
	}
	var ctxJSON map[string]any
	if err := json.Unmarshal([]byte(out), &ctxJSON); err != nil || ctxJSON["project_id"] != "proj_1" {
		t.Fatalf("status json = %q, err=%v", out, err)
	}

	// Clear saved session.
	out, _, err = runRootInConfigDir(t, cfgDir, "", append(base, "editor", "use", "--clear")...)
	if err != nil || !strings.Contains(out, "Cleared") {
		t.Fatalf("editor use --clear: out=%q err=%v", out, err)
	}
}

func TestEditorCommandsAndRunSingleBatchDryRun(t *testing.T) {
	relay := &fakeEditorRelay{
		handler: func(tool string, args map[string]any) (any, []map[string]any, error) {
			switch tool {
			case api.MCPToolEditorReference:
				return relayCompleted(map[string]any{
					"revision":      "rev-1",
					"command_count": 2,
					"offset":        0,
					"has_more":      false,
					"commands": []map[string]any{
						{
							"id":          "clip.speed",
							"label":       "Speed",
							"scope":       "timeline",
							"description": "Change the constant playback rate of clips. Ripple shifts later clips.",
							"exclusive":   false,
							"args_schema": map[string]any{
								"type":     "object",
								"required": []string{"rate"},
								"properties": map[string]any{
									"itemId": map[string]any{"type": "string"},
									"rate":   map[string]any{"type": "number"},
									"ripple": map[string]any{"type": "boolean"},
								},
							},
						},
						{
							"id":          "timeline.place",
							"label":       "Place",
							"scope":       "timeline",
							"description": "Place clips onto tracks.",
							"exclusive":   false,
							"args_schema": map[string]any{
								"type": "object",
								"properties": map[string]any{
									"items":  map[string]any{"type": "array"},
									"dryRun": map[string]any{"type": "boolean"},
								},
							},
						},
					},
				}), nil, nil
			case api.MCPToolVideoEdit:
				actions, _ := args["actions"].([]any)
				return relayCompleted(map[string]any{
					"status":          "committed",
					"before_revision": "rev-1",
					"after_revision":  "rev-2",
					"changed_ids":     []string{"clip_1"},
					"results":         []map[string]any{{"actionCount": len(actions)}},
				}), nil, nil
			default:
				t.Fatalf("unexpected tool %s", tool)
				return nil, nil, nil
			}
		},
	}
	srv := newFakeEditorServer(t, relay)
	defer srv.Close()

	cfgDir := t.TempDir()
	base := []string{"--instance", srv.URL, "--token", "op_cli_tok"}

	// editor commands [words]
	out, _, err := runRootInConfigDir(t, cfgDir, "", append(base, "editor", "commands", "clip", "speed")...)
	if err != nil {
		t.Fatalf("editor commands: %v", err)
	}
	if !strings.Contains(out, "clip.speed") || !strings.Contains(out, "rate*") {
		t.Fatalf("editor commands output = %q", out)
	}

	// editor run <command> --arg value
	out, _, err = runRootInConfigDir(t, cfgDir, "", append(base, "editor", "run", "clip.speed", "--itemId", "007", "--rate", "1.5", "--ripple=false")...)
	if err != nil {
		t.Fatalf("editor run single: %v", err)
	}
	if !strings.Contains(out, "rev-1 -> rev-2") {
		t.Fatalf("editor run output = %q", out)
	}
	last := relay.calls[len(relay.calls)-1]
	actions := last.Args["actions"].([]any)
	firstAction := actions[0].(map[string]any)
	firstArgs := firstAction["args"].(map[string]any)
	if firstAction["kind"] != "clip.speed" || firstArgs["itemId"] != "007" || firstArgs["rate"] != float64(1.5) || firstArgs["ripple"] != false {
		t.Fatalf("unexpected action payload: %#v", firstAction)
	}

	// editor run --json - (batch from stdin) with --json output on root
	batchStdin := `[{"kind":"text.add","args":{"text":"Hi","frame":0},"ref":"t1"},{"kind":"text.style","args":{"itemId":"$t1.id","color":"#ffffff"}}]`
	out, _, err = runRootInConfigDir(t, cfgDir, batchStdin, append(base, "--json", "editor", "run", "--json", "-")...)
	if err != nil {
		t.Fatalf("editor run --json -: %v", err)
	}
	var editJSON map[string]any
	if err := json.Unmarshal([]byte(out), &editJSON); err != nil || editJSON["status"] != "committed" {
		t.Fatalf("batch json out = %q, err=%v", out, err)
	}
	last = relay.calls[len(relay.calls)-1]
	if len(last.Args["actions"].([]any)) != 2 {
		t.Fatalf("expected 2 batch actions, got %#v", last.Args["actions"])
	}

	// --dry-run discovers dryRun from live editor_reference for timeline.place
	_, _, err = runRootInConfigDir(t, cfgDir, "", append(base, "editor", "run", "timeline.place", "--dry-run", "--items", `[{"id":"a"}]`)...)
	if err != nil {
		t.Fatalf("editor run --dry-run on supported command: %v", err)
	}
	last = relay.calls[len(relay.calls)-1]
	dryAction := last.Args["actions"].([]any)[0].(map[string]any)
	if dryAction["args"].(map[string]any)["dryRun"] != true {
		t.Fatalf("expected dryRun:true injected from live schema, got %#v", dryAction)
	}

	// --dry-run refuses to mutate a command with no dry-run property
	beforeCalls := len(relay.calls)
	_, _, err = runRootInConfigDir(t, cfgDir, "", append(base, "editor", "run", "clip.speed", "--rate", "2", "--dry-run")...)
	if err == nil {
		t.Fatal("expected error when --dry-run is unsupported")
	}
	if api.ExitCodeFor(err) != api.ExitUsage {
		t.Fatalf("exit code = %d, want %d", api.ExitCodeFor(err), api.ExitUsage)
	}
	// Ensure no video_edit was dispatched for the unsupported dry-run.
	for _, c := range relay.calls[beforeCalls:] {
		if c.Tool == api.MCPToolVideoEdit {
			t.Fatalf("dry-run should not have called video_edit: %#v", c)
		}
	}
}

func TestEditorShortFormsPassthroughNoCopiedSchema(t *testing.T) {
	var checkShouldFail bool
	var undoShouldConflict bool
	relay := &fakeEditorRelay{
		handler: func(tool string, args map[string]any) (any, []map[string]any, error) {
			switch tool {
			case api.MCPToolEditorReference:
				return relayCompleted(map[string]any{"commands": []any{}}), nil, nil
			case api.MCPToolVideoEdit:
				actions := args["actions"].([]any)
				first := actions[0].(map[string]any)
				kind, _ := first["kind"].(string)
				switch kind {
				case "captions.export":
					return relayCompleted(map[string]any{
						"status":  "no_change",
						"results": []map[string]any{{"content": "1\n00:00:00,000 --> 00:00:02,000\nHello\n"}},
					}), nil, nil
				case "timeline.check":
					if checkShouldFail {
						return relayCompleted(map[string]any{
							"status": "no_change",
							"results": []map[string]any{{
								"checked": []string{"gaps"},
								"count":   1,
								"findings": []map[string]any{{
									"check": "gaps", "frame": 360, "time_seconds": 12, "timecode": "00:00:12:00",
									"item_ids": []string{}, "message": "0.5 s gap on V1.",
									"fix": map[string]any{"command": "gap.close", "args": map[string]any{"frame": 360, "trackId": "v1"}},
								}},
								"skipped": []map[string]any{{"check": "mid_word_cuts", "reason": "2 clips have no transcript."}},
							}},
						}), nil, nil
					}
					return relayCompleted(map[string]any{
						"status":  "no_change",
						"results": []map[string]any{{"checked": []string{"gaps"}, "count": 0, "findings": []any{}, "skipped": []any{}}},
					}), nil, nil
				default:
					return relayCompleted(map[string]any{
						"status":          "committed",
						"before_revision": "r1",
						"after_revision":  "r2",
						"results":         []map[string]any{{"ok": true}},
					}), nil, nil
				}
			case api.MCPToolExportPreflight:
				return relayCompleted(map[string]any{
					"can_export":  false,
					"render_path": "render",
					"blockers":    []map[string]any{{"code": "missing_media", "message": "offline source"}},
				}), nil, nil
			case api.MCPToolEditorHistory:
				if undoShouldConflict {
					return relayFailed("history_conflict", "A later change prevents this agent history operation"), nil, nil
				}
				return relayCompleted(map[string]any{
					"status":          "undone",
					"before_revision": "r2",
					"after_revision":  "r1",
				}), nil, nil
			default:
				t.Fatalf("unexpected tool %s", tool)
				return nil, nil, nil
			}
		},
	}
	srv := newFakeEditorServer(t, relay)
	defer srv.Close()

	cfgDir := t.TempDir()
	base := []string{"--instance", srv.URL, "--token", "op_cli_tok"}

	lastAction := func() map[string]any {
		t.Helper()
		c := relay.calls[len(relay.calls)-1]
		if c.Tool != api.MCPToolVideoEdit {
			t.Fatalf("last tool = %s, want video_edit", c.Tool)
		}
		return c.Args["actions"].([]any)[0].(map[string]any)
	}

	// 1. import folder, multiple files, upload, and --synced (media.addSynced)
	if _, _, err := runRootInConfigDir(t, cfgDir, "", append(base, "editor", "import", "day-1")...); err != nil {
		t.Fatalf("editor import folder: %v", err)
	}
	act := lastAction()
	if act["kind"] != "media.importFolder" || act["args"].(map[string]any)["path"] != "day-1" {
		t.Fatalf("import folder action = %#v", act)
	}

	if _, _, err := runRootInConfigDir(t, cfgDir, "", append(base, "editor", "import", "a.mp4", "b.mp4")...); err != nil {
		t.Fatalf("editor import files: %v", err)
	}
	act = lastAction()
	if act["kind"] != "media.importFolder" || len(act["args"].(map[string]any)["paths"].([]any)) != 2 {
		t.Fatalf("import files action = %#v", act)
	}

	localFile := filepath.Join(t.TempDir(), "local.mp4")
	_ = os.WriteFile(localFile, []byte("vid"), 0o600)
	if _, _, err := runRootInConfigDir(t, cfgDir, "", append(base, "--workspace", "Studio", "editor", "import", "--upload", localFile)...); err != nil {
		t.Fatalf("editor import --upload: %v", err)
	}
	act = lastAction()
	if act["kind"] != "media.importWorkspace" {
		t.Fatalf("import --upload action = %#v", act)
	}

	if _, _, err := runRootInConfigDir(t, cfgDir, "", append(base, "editor", "import", "--synced", "--camera", "a-cam.mp4", "--audio", "mic.wav", "--maxOffsetSeconds", "15")...); err != nil {
		t.Fatalf("editor import --synced: %v", err)
	}
	act = lastAction()
	if act["kind"] != "media.addSynced" || act["args"].(map[string]any)["camera"] != "a-cam.mp4" || act["args"].(map[string]any)["maxOffsetSeconds"] != float64(15) {
		t.Fatalf("import --synced action = %#v", act)
	}

	// 2. build (timeline.assemble and --place -> timeline.place with arbitrary uncopied fields)
	planFile := filepath.Join(t.TempDir(), "plan.json")
	_ = os.WriteFile(planFile, []byte(`{"segments":[{"media":"intro.mp4","seconds":5}]}`), 0o600)
	if _, _, err := runRootInConfigDir(t, cfgDir, "", append(base, "editor", "build", planFile, "--mode", "replace")...); err != nil {
		t.Fatalf("editor build: %v", err)
	}
	act = lastAction()
	if act["kind"] != "timeline.assemble" || act["args"].(map[string]any)["mode"] != "replace" {
		t.Fatalf("build action = %#v", act)
	}

	placeFile := filepath.Join(t.TempDir(), "place.json")
	_ = os.WriteFile(placeFile, []byte(`{"placements":[{"clip":"a.mp4","at":0,"futureField":"preserved"}]}`), 0o600)
	if _, _, err := runRootInConfigDir(t, cfgDir, "", append(base, "editor", "build", placeFile, "--place")...); err != nil {
		t.Fatalf("editor build --place: %v", err)
	}
	act = lastAction()
	if act["kind"] != "timeline.place" {
		t.Fatalf("build --place action = %#v", act)
	}
	placements := act["args"].(map[string]any)["placements"].([]any)
	if placements[0].(map[string]any)["futureField"] != "preserved" {
		t.Fatalf("timeline.place args should pass through untouched: %#v", act)
	}

	// 3. sync (clips.syncBySound and --add -> media.addSynced with arbitrary args)
	if _, _, err := runRootInConfigDir(t, cfgDir, "", append(base, "editor", "sync", "clip_a", "clip_b", "--reference", "clip_a", "--lockTracks=true")...); err != nil {
		t.Fatalf("editor sync: %v", err)
	}
	act = lastAction()
	if act["kind"] != "clips.syncBySound" || act["args"].(map[string]any)["reference"] != "clip_a" || act["args"].(map[string]any)["lockTracks"] != true {
		t.Fatalf("sync action = %#v", act)
	}

	if _, _, err := runRootInConfigDir(t, cfgDir, "", append(base, "editor", "sync", "--add", "--sources", `["cam.mp4","rec.wav"]`)...); err != nil {
		t.Fatalf("editor sync --add: %v", err)
	}
	act = lastAction()
	if act["kind"] != "media.addSynced" {
		t.Fatalf("sync --add action = %#v", act)
	}

	// 4. speed (clip.speed and --ramp -> clip.speedRamp)
	if _, _, err := runRootInConfigDir(t, cfgDir, "", append(base, "editor", "speed", "clip_1", "--rate", "1.75", "--ripple=false")...); err != nil {
		t.Fatalf("editor speed: %v", err)
	}
	act = lastAction()
	if act["kind"] != "clip.speed" || act["args"].(map[string]any)["itemId"] != "clip_1" || act["args"].(map[string]any)["rate"] != float64(1.75) {
		t.Fatalf("speed action = %#v", act)
	}

	rampFile := filepath.Join(t.TempDir(), "ramp.json")
	_ = os.WriteFile(rampFile, []byte(`[{"clipSeconds":0,"rate":1},{"clipSeconds":2,"rate":3}]`), 0o600)
	if _, _, err := runRootInConfigDir(t, cfgDir, "", append(base, "editor", "speed", "clip_1", "--ramp", rampFile)...); err != nil {
		t.Fatalf("editor speed --ramp: %v", err)
	}
	act = lastAction()
	if act["kind"] != "clip.speedRamp" || len(act["args"].(map[string]any)["points"].([]any)) != 2 {
		t.Fatalf("speed --ramp action = %#v", act)
	}

	// 5. captions (style + export -o)
	if _, _, err := runRootInConfigDir(t, cfgDir, "", append(base, "editor", "captions", "style", "--preset", "tiktok", "--highlight", "karaoke")...); err != nil {
		t.Fatalf("editor captions style: %v", err)
	}
	act = lastAction()
	if act["kind"] != "captions.style" || act["args"].(map[string]any)["preset"] != "tiktok" {
		t.Fatalf("captions style action = %#v", act)
	}

	srtOut := filepath.Join(t.TempDir(), "out.srt")
	if _, _, err := runRootInConfigDir(t, cfgDir, "", append(base, "editor", "captions", "export", "-o", srtOut)...); err != nil {
		t.Fatalf("editor captions export: %v", err)
	}
	srtBytes, err := os.ReadFile(srtOut)
	if err != nil || !strings.Contains(string(srtBytes), "Hello") {
		t.Fatalf("exported captions = %q, err=%v", string(srtBytes), err)
	}

	// 6. check (timeline.check pass -> exit 0, fail -> exit 5, --export -> export_preflight exit 5)
	if _, _, err := runRootInConfigDir(t, cfgDir, "", append(base, "editor", "check", "--strict=true")...); err != nil {
		t.Fatalf("editor check passing: %v", err)
	}
	act = lastAction()
	if act["kind"] != "timeline.check" || act["args"].(map[string]any)["strict"] != true {
		t.Fatalf("check action = %#v", act)
	}

	checkShouldFail = true
	out, _, err := runRootInConfigDir(t, cfgDir, "", append(base, "editor", "check")...)
	if err == nil || api.ExitCodeFor(err) != api.ExitConflict {
		t.Fatalf("failing check err = %v (exit %d), want exit %d", err, api.ExitCodeFor(err), api.ExitConflict)
	}
	for _, want := range []string{"00:00:12:00", "0.5 s gap on V1.", "gap.close", "2 clips have no transcript."} {
		if !strings.Contains(out, want) {
			t.Fatalf("check output = %q, want %q", out, want)
		}
	}

	out, _, err = runRootInConfigDir(t, cfgDir, "", append(base, "editor", "check", "--export", "--format", "mp4")...)
	if err == nil || api.ExitCodeFor(err) != api.ExitConflict {
		t.Fatalf("blocked export_preflight err = %v (exit %d), want exit %d", err, api.ExitCodeFor(err), api.ExitConflict)
	}
	if !strings.Contains(out, "missing_media") {
		t.Fatalf("preflight output = %q", out)
	}

	// 7. undo uses joined editor_history with action=undo
	out, _, err = runRootInConfigDir(t, cfgDir, "", append(base, "editor", "undo")...)
	if err != nil {
		t.Fatalf("editor undo: %v", err)
	}
	lastCall := relay.calls[len(relay.calls)-1]
	if lastCall.Tool != api.MCPToolEditorHistory || lastCall.Args["action"] != "undo" {
		t.Fatalf("undo call = %#v, want editor_history action=undo", lastCall)
	}
	if !strings.Contains(out, "Undid") {
		t.Fatalf("undo output = %q", out)
	}

	undoShouldConflict = true
	_, _, err = runRootInConfigDir(t, cfgDir, "", append(base, "editor", "undo")...)
	if err == nil || api.ExitCodeFor(err) != api.ExitConflict {
		t.Fatalf("undo history_conflict err = %v (exit %d), want exit %d", err, api.ExitCodeFor(err), api.ExitConflict)
	}
}

func TestEditorFrameAndExportWithProgress(t *testing.T) {
	oldWait := ExportWaitSeconds
	ExportWaitSeconds = 0
	t.Cleanup(func() { ExportWaitSeconds = oldWait })

	jpegData := tinyJPEGBytes(t)
	jpegB64 := base64.StdEncoding.EncodeToString(jpegData)

	statusPolls := 0
	relay := &fakeEditorRelay{
		media: map[string][]byte{"med_exp_1": []byte("exported-mp4-content")},
		handler: func(tool string, args map[string]any) (any, []map[string]any, error) {
			switch tool {
			case api.MCPToolEditorContext:
				return relayCompleted(map[string]any{
					"project_id":  "proj_1",
					"editor_kind": "video",
					"revision":    "rev-1",
					"fps":         30,
				}), nil, nil
			case api.MCPToolPreviewRender:
				if args["frame"] != float64(45) {
					t.Errorf("preview_render frame = %v, want 45 (1.5s at 30fps)", args["frame"])
				}
				return relayCompleted(map[string]any{
					"project_id": "proj_1",
					"revision":   "rev-1",
					"frame":      45,
					"width_px":   8,
					"height_px":  6,
					"mime_type":  "image/jpeg",
				}), []map[string]any{
					{"type": "text", "text": "ok"},
					{"type": "image", "data": jpegB64, "mimeType": "image/jpeg"},
				}, nil
			case api.MCPToolExportStart:
				if args["format"] != "mp4" || args["destination"] != "workspace_media" {
					t.Errorf("export_start args = %#v", args)
				}
				return relayCompleted(map[string]any{
					"export_id":  "exp_1",
					"project_id": "proj_1",
					"revision":   "rev-1",
					"status":     "running",
					"progress":   0.0,
				}), nil, nil
			case api.MCPToolEditorJobStatus:
				statusPolls++
				if args["export_id"] != "exp_1" {
					t.Errorf("editor_job_status export_id = %v, want exp_1", args["export_id"])
				}
				if statusPolls == 1 {
					return relayCompleted(map[string]any{
						"export_id":   "exp_1",
						"project_id":  "proj_1",
						"status":      "running",
						"progress":    0.5,
						"phase":       "encoding",
						"eta_seconds": 4,
					}), nil, nil
				}
				return relayCompleted(map[string]any{
					"export_id":  "exp_1",
					"project_id": "proj_1",
					"revision":   "rev-1",
					"status":     "completed",
					"progress":   1.0,
					"result": map[string]any{
						"media_id":    "med_exp_1",
						"file_name":   "launch.mp4",
						"file_size":   20,
						"render_path": "instant",
					},
				}), nil, nil
			default:
				t.Fatalf("unexpected tool %s", tool)
				return nil, nil, nil
			}
		},
	}
	srv := newFakeEditorServer(t, relay)
	defer srv.Close()

	cfgDir := t.TempDir()
	outDir := t.TempDir()
	base := []string{"--instance", srv.URL, "--token", "op_cli_tok"}

	// editor frame 1.5 -o frame.png -> converts JPEG preview to valid PNG
	framePath := filepath.Join(outDir, "frame.png")
	out, _, err := runRootInConfigDir(t, cfgDir, "", append(base, "editor", "frame", "1.5", "-o", framePath)...)
	if err != nil {
		t.Fatalf("editor frame: %v", err)
	}
	if !strings.Contains(out, "Saved frame 45") {
		t.Fatalf("frame output = %q", out)
	}
	rawPNG, err := os.ReadFile(framePath)
	if err != nil {
		t.Fatalf("read frame.png: %v", err)
	}
	decoded, err := png.Decode(bytes.NewReader(rawPNG))
	if err != nil {
		t.Fatalf("frame.png is not valid PNG: %v", err)
	}
	if decoded.Bounds().Dx() != 8 || decoded.Bounds().Dy() != 6 {
		t.Fatalf("PNG bounds = %v, want 8x6", decoded.Bounds())
	}

	// editor export -o video.mp4 -> polls editor_job_status, prints progress on stderr, downloads /media/med_exp_1
	videoPath := filepath.Join(outDir, "video.mp4")
	out, stderr, err := runRootInConfigDir(t, cfgDir, "", append(base, "editor", "export", "-o", videoPath)...)
	if err != nil {
		t.Fatalf("editor export: %v", err)
	}
	if !strings.Contains(stderr, "Exporting 50% (encoding)") {
		t.Fatalf("expected progress on stderr, got %q", stderr)
	}
	if !strings.Contains(out, "Exported to "+videoPath) || !strings.Contains(out, "instant") {
		t.Fatalf("export output = %q", out)
	}
	gotVideo, err := os.ReadFile(videoPath)
	if err != nil || string(gotVideo) != "exported-mp4-content" {
		t.Fatalf("downloaded video = %q, err=%v", string(gotVideo), err)
	}
}

func TestEditorExportStopsInTheBrowserWhenInterrupted(t *testing.T) {
	oldWait := ExportWaitSeconds
	ExportWaitSeconds = 0
	t.Cleanup(func() { ExportWaitSeconds = oldWait })

	ctx, interrupt := context.WithCancel(context.Background())
	defer interrupt()
	canceled := make(chan any, 1)
	relay := &fakeEditorRelay{
		handler: func(tool string, args map[string]any) (any, []map[string]any, error) {
			if tool == api.MCPToolEditorJobCancel {
				canceled <- args["export_id"]
				return relayCompleted(map[string]any{"export_id": "exp_1", "status": "cancelled"}), nil, nil
			}
			if tool == api.MCPToolEditorJobStatus {
				interrupt()
			}
			return relayCompleted(map[string]any{"export_id": "exp_1", "project_id": "proj_1", "status": "running"}), nil, nil
		},
	}
	srv := newFakeEditorServer(t, relay)
	defer srv.Close()

	t.Setenv("OPENPOST_CONFIG_DIR", t.TempDir())
	keyring.MockInit()
	root := NewRoot("test")
	root.SetOut(io.Discard)
	root.SetErr(io.Discard)
	root.SetArgs([]string{"--instance", srv.URL, "--token", "op_cli_tok", "editor", "export"})
	err := root.ExecuteContext(ctx)
	if err == nil || !strings.Contains(err.Error(), "canceled") {
		t.Fatalf("interrupted export err = %v", err)
	}
	select {
	case id := <-canceled:
		if id != "exp_1" {
			t.Fatalf("canceled export = %v, want exp_1", id)
		}
	default:
		t.Fatal("the export kept running in the browser")
	}
}

func TestEditorExportDownloadUsesSignalContext(t *testing.T) {
	oldWait := ExportWaitSeconds
	ExportWaitSeconds = 0
	t.Cleanup(func() { ExportWaitSeconds = oldWait })

	var cancelSignal context.CancelFunc
	oldNotify := exportSignalNotifyContext
	exportSignalNotifyContext = func(parent context.Context, _ ...os.Signal) (context.Context, context.CancelFunc) {
		ctx, cancel := context.WithCancel(parent)
		cancelSignal = cancel
		return ctx, cancel
	}
	t.Cleanup(func() { exportSignalNotifyContext = oldNotify })

	downloadStarted := make(chan struct{})
	downloadCanceled := make(chan struct{})

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/mcp":
			var rpc struct {
				ID any `json:"id"`
			}
			_ = json.NewDecoder(r.Body).Decode(&rpc)
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"jsonrpc": "2.0",
				"id":      rpc.ID,
				"result": map[string]any{
					"content": []map[string]any{{"type": "text", "text": "ok"}},
					"structuredContent": relayCompleted(map[string]any{
						"export_id":  "exp_1",
						"project_id": "proj_1",
						"revision":   "rev-1",
						"status":     "completed",
						"progress":   1.0,
						"result": map[string]any{
							"media_id": "med_exp_slow",
						},
					}),
				},
			})
		case "/media/med_exp_slow":
			w.Header().Set("Content-Type", "video/mp4")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("partial-"))
			if flusher, ok := w.(http.Flusher); ok {
				flusher.Flush()
			}
			close(downloadStarted)
			<-r.Context().Done()
			close(downloadCanceled)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	t.Setenv("OPENPOST_CONFIG_DIR", t.TempDir())
	keyring.MockInit()
	outDir := t.TempDir()
	outPath := filepath.Join(outDir, "video.mp4")
	if err := os.WriteFile(outPath+".part", []byte("other download"), 0600); err != nil {
		t.Fatal(err)
	}

	root := NewRoot("test")
	root.SetOut(io.Discard)
	root.SetErr(io.Discard)
	root.SetArgs([]string{"--instance", srv.URL, "--token", "op_cli_tok", "editor", "export", "-o", outPath})

	errCh := make(chan error, 1)
	go func() {
		// Deliberately keep cmd.Context() uncanceled so only signal ctx cancels the download.
		errCh <- root.ExecuteContext(context.Background())
	}()

	select {
	case <-downloadStarted:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for export download to start")
	}

	cancelSignal()

	select {
	case err := <-errCh:
		if err == nil {
			t.Fatal("expected error when export download is canceled by signal")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("export download did not abort after signal context cancellation")
	}

	select {
	case <-downloadCanceled:
	case <-time.After(5 * time.Second):
		t.Fatal("server did not observe download request cancellation")
	}

	if _, err := os.Stat(outPath); !os.IsNotExist(err) {
		t.Fatalf("final output file should not exist after canceled download: %v", err)
	}
	if data, err := os.ReadFile(outPath + ".part"); err != nil || string(data) != "other download" {
		t.Fatalf("unrelated partial download changed: %q, %v", data, err)
	}
	if files, err := os.ReadDir(outDir); err != nil || len(files) != 1 {
		t.Fatalf("unexpected files after cancellation: %v, %v", files, err)
	}
}

func TestWriteFileSafeAtomic(t *testing.T) {
	dir := t.TempDir()
	nested := filepath.Join(dir, "sub", "captions.srt")

	if err := writeFileSafe(nested, []byte("first version")); err != nil {
		t.Fatalf("writeFileSafe create: %v", err)
	}
	got, err := os.ReadFile(nested)
	if err != nil || string(got) != "first version" {
		t.Fatalf("read created file = (%q, %v), want first version", string(got), err)
	}
	info, err := os.Stat(nested)
	if err != nil {
		t.Fatalf("stat created file: %v", err)
	}
	if info.Mode().Perm() != 0o644 {
		t.Fatalf("file mode = %o, want 0644", info.Mode().Perm())
	}

	if err := writeFileSafe(nested, []byte("second version")); err != nil {
		t.Fatalf("writeFileSafe overwrite: %v", err)
	}
	got, err = os.ReadFile(nested)
	if err != nil || string(got) != "second version" {
		t.Fatalf("read overwritten file = (%q, %v), want second version", string(got), err)
	}

	entries, err := os.ReadDir(filepath.Dir(nested))
	if err != nil {
		t.Fatalf("ReadDir: %v", err)
	}
	if len(entries) != 1 || entries[0].Name() != "captions.srt" {
		t.Fatalf("unexpected temp files left after writeFileSafe: %v", entries)
	}

	// Force rename failure by targeting an existing directory.
	blockingDir := filepath.Join(dir, "existing-dir")
	if err := os.Mkdir(blockingDir, 0o755); err != nil {
		t.Fatalf("mkdir blockingDir: %v", err)
	}
	if err := writeFileSafe(blockingDir, []byte("should fail")); err == nil {
		t.Fatal("writeFileSafe succeeded against a directory path, want error")
	}
	rootEntries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("ReadDir root: %v", err)
	}
	for _, entry := range rootEntries {
		if strings.HasPrefix(entry.Name(), ".openpost-") {
			t.Fatalf("temp file left behind after failed writeFileSafe: %s", entry.Name())
		}
	}
}

func TestEditorDefineAndDefinitionsLifecycle(t *testing.T) {
	relay := &fakeEditorRelay{
		handler: func(tool string, args map[string]any) (any, []map[string]any, error) {
			if tool != api.MCPToolVideoEdit {
				t.Fatalf("unexpected tool %s", tool)
			}
			first := args["actions"].([]any)[0].(map[string]any)
			kind, _ := first["kind"].(string)
			cmdArgs, _ := first["args"].(map[string]any)
			switch kind {
			case "transition.define":
				return relayCompleted(map[string]any{
					"status": "committed",
					"results": []map[string]any{{
						"definitionId": "diag-wipe",
						"version":      1,
						"reference":    "custom:diag-wipe@1",
						"parameters":   cmdArgs["parameters"],
					}},
				}), nil, nil
			case "effect.define":
				return relayCompleted(map[string]any{
					"status": "committed",
					"results": []map[string]any{{
						"definitionId": "film-grain",
						"version":      1,
						"reference":    "custom:film-grain@1",
					}},
				}), nil, nil
			case "definition.test":
				return relayCompleted(map[string]any{
					"status": "no_change",
					"results": []map[string]any{{
						"valid":    false,
						"problems": []map[string]any{{"line": 3, "message": "undeclared identifier 'foo'"}},
					}},
				}), nil, nil
			case "definition.list":
				return relayCompleted(map[string]any{
					"status": "no_change",
					"results": []map[string]any{{
						"definitions": []map[string]any{{
							"definitionId": "diag-wipe",
							"name":         "Diagonal Wipe",
							"kind":         "shader-transition",
							"version":      1,
							"reference":    "custom:diag-wipe@1",
							"containsCode": true,
							"inUse":        true,
						}},
					}},
				}), nil, nil
			case "definition.get":
				return relayCompleted(map[string]any{
					"status": "no_change",
					"results": []map[string]any{{
						"reference": "custom:diag-wipe@1",
						"definition": map[string]any{
							"id":         "diag-wipe",
							"name":       "Diagonal Wipe",
							"kind":       "shader-transition",
							"version":    1,
							"source":     "vec4 transition(vec2 uv) { return mix(getFromColor(uv), getToColor(uv), progress); }",
							"parameters": []map[string]any{{"type": "number", "name": "angle", "default": 45, "min": 0, "max": 360}},
						},
					}},
				}), nil, nil
			case "definition.remove":
				return relayCompleted(map[string]any{
					"status":  "committed",
					"results": []map[string]any{{"definitionId": cmdArgs["definitionId"], "changed": true}},
				}), nil, nil
			default:
				t.Fatalf("unexpected command %s", kind)
				return nil, nil, nil
			}
		},
	}
	srv := newFakeEditorServer(t, relay)
	defer srv.Close()

	cfgDir := t.TempDir()
	workDir := t.TempDir()
	base := []string{"--instance", srv.URL, "--token", "op_cli_tok"}

	glslPath := filepath.Join(workDir, "wipe.glsl")
	paramsPath := filepath.Join(workDir, "wipe.params.json")
	_ = os.WriteFile(glslPath, []byte("vec4 transition(vec2 uv) { return mix(getFromColor(uv), getToColor(uv), progress); }\n"), 0o600)
	_ = os.WriteFile(paramsPath, []byte(`[{"type":"number","name":"angle","default":45,"min":0,"max":360}]`), 0o600)

	out, _, err := runRootInConfigDir(t, cfgDir, "", append(base, "editor", "define", "transition", glslPath, "--name", "Diagonal Wipe", "--params", paramsPath)...)
	if err != nil {
		t.Fatalf("define transition: %v", err)
	}
	if !strings.Contains(out, "custom:diag-wipe@1") {
		t.Fatalf("define transition output = %q", out)
	}

	// Effect with inline params and --per-pixel
	effectPath := filepath.Join(workDir, "grain.glsl")
	_ = os.WriteFile(effectPath, []byte("vec4 effect(vec2 uv) { return getColor(uv); }\n"), 0o600)
	out, _, err = runRootInConfigDir(t, cfgDir, "", append(base, "editor", "define", "effect", effectPath, "--name", "Film Grain", "--per-pixel", "--params", `[{"type":"number","name":"amount","default":0.2,"min":0,"max":1}]`)...)
	if err != nil {
		t.Fatalf("define effect: %v", err)
	}
	if !strings.Contains(out, "custom:film-grain@1") {
		t.Fatalf("define effect output = %q", out)
	}

	// --dry-run reports shader compile line error and exits with code 5
	out, _, err = runRootInConfigDir(t, cfgDir, "", append(base, "editor", "define", "effect", effectPath, "--name", "Bad", "--dry-run")...)
	if err == nil || api.ExitCodeFor(err) != api.ExitConflict {
		t.Fatalf("define --dry-run err = %v (exit %d), want exit %d", err, api.ExitCodeFor(err), api.ExitConflict)
	}
	if !strings.Contains(out, "Line 3") {
		t.Fatalf("expected line error in output, got %q", out)
	}

	// definitions list
	out, _, err = runRootInConfigDir(t, cfgDir, "", append(base, "editor", "definitions", "list")...)
	if err != nil || !strings.Contains(out, "diag-wipe") {
		t.Fatalf("definitions list: out=%q err=%v", out, err)
	}

	// definitions get --source-out --params-out
	exportedGLSL := filepath.Join(workDir, "exported.glsl")
	exportedParams := filepath.Join(workDir, "exported.params.json")
	if _, _, err := runRootInConfigDir(t, cfgDir, "", append(base, "editor", "definitions", "get", "diag-wipe", "--source-out", exportedGLSL, "--params-out", exportedParams)...); err != nil {
		t.Fatalf("definitions get: %v", err)
	}
	if raw, err := os.ReadFile(exportedGLSL); err != nil || !strings.Contains(string(raw), "transition(vec2 uv)") {
		t.Fatalf("exported glsl = %q, err=%v", string(raw), err)
	}
	if raw, err := os.ReadFile(exportedParams); err != nil || !strings.Contains(string(raw), `"angle"`) {
		t.Fatalf("exported params = %q, err=%v", string(raw), err)
	}

	// definitions remove --yes
	out, _, err = runRootInConfigDir(t, cfgDir, "", append(base, "--yes", "editor", "definitions", "remove", "diag-wipe")...)
	if err != nil || !strings.Contains(out, "Removed definition diag-wipe") {
		t.Fatalf("definitions remove: out=%q err=%v", out, err)
	}
}

func TestEditorShellCompletionIncludesSubcommands(t *testing.T) {
	for _, shell := range []string{"bash", "zsh", "fish", "powershell"} {
		t.Run(shell, func(t *testing.T) {
			out, err := executeRootCaptureStdout(t, "completion", shell)
			if err != nil {
				t.Fatalf("completion %s: %v", shell, err)
			}
			if shell == "bash" {
				for _, want := range []string{"editor", "definitions", "define"} {
					if !strings.Contains(out, want) {
						t.Fatalf("completion bash missing %q", want)
					}
				}
			} else if !strings.Contains(out, "__complete") {
				t.Fatalf("completion %s missing dynamic __complete hook", shell)
			}
		})
	}

	// Verify Cobra __complete returns all editor subcommands and static sub-verbs.
	out, err := executeRootCaptureStdout(t, "__complete", "editor", "")
	if err != nil {
		t.Fatalf("__complete editor: %v", err)
	}
	for _, sub := range []string{"list", "use", "status", "commands", "run", "import", "build", "sync", "speed", "captions", "check", "frame", "export", "undo", "redo", "define", "definitions"} {
		if !strings.Contains(out, sub+"\t") {
			t.Fatalf("__complete editor missing %q:\n%s", sub, out)
		}
	}

	out, err = executeRootCaptureStdout(t, "__complete", "editor", "define", "")
	if err != nil || !strings.Contains(out, "transition\t") || !strings.Contains(out, "effect\t") {
		t.Fatalf("__complete editor define = %q, err=%v", out, err)
	}

	out, err = executeRootCaptureStdout(t, "__complete", "editor", "definitions", "")
	if err != nil || !strings.Contains(out, "list\t") || !strings.Contains(out, "get\t") || !strings.Contains(out, "remove\t") {
		t.Fatalf("__complete editor definitions = %q, err=%v", out, err)
	}

	// Verify dynamic completion for `editor use` queries open sessions.
	relay := &fakeEditorRelay{
		handler: func(tool string, _ map[string]any) (any, []map[string]any, error) {
			if tool == api.MCPToolEditorSessions {
				return map[string]any{
					"sessions": []map[string]any{
						{"id": "sess_live_99", "project_name": "Demo", "editor_kind": "video"},
					},
				}, nil, nil
			}
			return map[string]any{}, nil, nil
		},
	}
	srv := newFakeEditorServer(t, relay)
	defer srv.Close()

	out, err = executeRootCaptureStdout(t, "__complete", "editor", "use", "--instance", srv.URL, "--token", "op_cli_tok", "")
	if err != nil || !strings.Contains(out, "sess_live_99\tDemo (video)") {
		t.Fatalf("dynamic __complete editor use = %q, err=%v", out, err)
	}
}

func TestParseEditorTime(t *testing.T) {
	tests := []struct {
		in      string
		wantVal float64
		wantFrm bool
		wantErr bool
	}{
		{"12.5", 12.5, false, false},
		{"12.5s", 12.5, false, false},
		{"01:30", 90, false, false},
		{"00:01:30.5", 90.5, false, false},
		{"150f", 150, true, false},
		{"-1", 0, false, true},
		{"bad", 0, false, true},
	}
	for _, tc := range tests {
		val, isFrm, err := parseEditorTime(tc.in)
		if tc.wantErr {
			if err == nil {
				t.Errorf("parseEditorTime(%q) succeeded, want error", tc.in)
			}
			continue
		}
		if err != nil || val != tc.wantVal || isFrm != tc.wantFrm {
			t.Errorf("parseEditorTime(%q) = (%v, %v, %v), want (%v, %v, nil)", tc.in, val, isFrm, err, tc.wantVal, tc.wantFrm)
		}
	}
}

func TestEditorImageCommandsAll(t *testing.T) {
	relay := &fakeEditorRelay{handler: func(tool string, args map[string]any) (any, []map[string]any, error) {
		offset, _ := args["offset"].(float64)
		if tool != "editor_reference" || args["editor_kind"] != "image" || args["kind"] != "action" || args["limit"] != float64(1) || offset > 1 {
			return nil, nil, errors.New("unexpected reference query")
		}
		name := "move"
		if offset == 1 {
			name = "rotate"
		}
		return map[string]any{"total": 2, "has_more": offset == 0, "offset": offset, "entries": []any{map[string]any{"name": name, "description": "original"}}}, nil, nil
	}}
	srv := newFakeEditorServer(t, relay)
	defer srv.Close()
	out, err := executeRootCaptureStdout(t, "--instance", srv.URL, "--token", "op_cli_test", "--json", "editor", "commands", "--kind", "image", "--limit", "1", "--all")
	if err != nil {
		t.Fatal(err)
	}
	var result struct {
		Entries []struct{ Name, Description string }
		HasMore bool `json:"has_more"`
		Offset  int
	}
	if json.Unmarshal([]byte(out), &result) != nil || len(result.Entries) != 2 || result.Entries[0].Name != "move" || result.Entries[1].Name != "rotate" || result.Entries[1].Description != "original" || result.HasMore || result.Offset != 0 {
		t.Fatalf("incomplete catalog: %s", out)
	}
}

func TestEditorJSONDryRunFailure(t *testing.T) {
	relay := &fakeEditorRelay{handler: func(tool string, _ map[string]any) (any, []map[string]any, error) {
		if tool != "video_edit" {
			return nil, nil, errors.New("unexpected tool")
		}
		return relayCompleted(map[string]any{"results": []any{map[string]any{"valid": false, "problems": []string{"bad shader"}}}}), nil, nil
	}}
	srv := newFakeEditorServer(t, relay)
	defer srv.Close()
	out, err := executeRootCaptureStdout(t, "--instance", srv.URL, "--token", "op_cli_test", "--json", "editor", "run", "definition.test", "--dry-run")
	if api.ExitCodeFor(err) != api.ExitConflict || !json.Valid([]byte(out)) || !strings.Contains(out, "bad shader") {
		t.Fatalf("expected JSON diagnostics with exit 5, got %q and %v", out, err)
	}
}
