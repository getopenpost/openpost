package handlers

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/editoragent"
	"github.com/openpost/backend/internal/services/editorpreferences"
	"github.com/openpost/backend/internal/services/publicurl"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

// editorStoryboardMaxSamples matches MAX_STORYBOARD_SAMPLES in the connected editor.
const editorStoryboardMaxSamples = 48

// editorStoryboardMaxRanges matches MAX_STORYBOARD_RANGES in the connected editor.
const editorStoryboardMaxRanges = 10

// editorExportMaxWaitSeconds stays below the 60 second tool timeout common in MCP clients.
const editorExportMaxWaitSeconds = 50

// editorRequestWait is how long a call waits for the browser before it says the work goes on.
const editorRequestWait = 12 * time.Second

// editorEditWait is that for an edit, which can hold slow commands such as a transcription.
const editorEditWait = editorExportMaxWaitSeconds * time.Second

// editorAnalysisWait leaves room for the last browser reply within that timeout.
const editorAnalysisWait = 35 * time.Second

// editorJobPollInterval bounds the backoff when a browser replies "running"
// without holding the call open (for example, legacy tabs or instant mocks).
var editorJobPollInterval = 500 * time.Millisecond

// editorJobLongPollSlice caps each browser-side status wait slice to 2s so
// legacy single-flight tabs stay responsive and concurrent tabs still wake
// immediately when an export settles.
const editorJobLongPollSlice = 2 * time.Second

func editorAgentSchema(fields map[string]any, required ...string) map[string]any {
	properties := map[string]any{
		"workspace_id": map[string]any{"type": "string", "minLength": 1},
	}
	for key, value := range fields {
		properties[key] = value
	}
	if _, hasSession := properties["session_id"]; hasSession {
		if _, hasProject := properties["project_id"]; !hasProject {
			properties["project_id"] = map[string]any{"type": "string", "minLength": 1}
		}
	}
	for _, field := range editorAgentTargetFields {
		// A required target is a choice the caller must make, such as the project to open.
		if schema, ok := properties[field]; ok && !slices.Contains(required, field) {
			properties[field] = describeEditorAgentTarget(field, schema)
		}
	}
	return map[string]any{"type": "object", "properties": properties, "required": append([]string{}, required...), "additionalProperties": false}
}

func editorAgentSessionField() map[string]any {
	return map[string]any{"session_id": map[string]any{"type": "string", "minLength": 1}}
}

func editorAgentTool(name, title, description string, mode mcpOperationMode, fields map[string]any, required ...string) mcpOperationDefinition {
	return mcpOperationDescriptor(map[string]any{
		"name": name, "title": title, "description": description,
		"inputSchema": editorAgentSchema(fields, required...),
	}, mode, false, false)
}

func mcpEditorSessionsTool() mcpOperationDefinition {
	return editorAgentTool("editor_sessions", "Connected editors",
		"List your connected browser Image and Video Editors in this Workspace. A local project is available only while its browser remains open.",
		mcpOperationQuery, nil)
}

func mcpEditorContextTool() mcpOperationDefinition {
	fields := editorAgentSessionField()
	fields["editor_kind"] = map[string]any{"type": "string", "enum": []string{"video", "image"}, "description": "Optional when both a Video and Image Editor are open."}
	return editorAgentTool("editor_context", "Editor context",
		"Read the connected project's authored revision, active sequence or page, selected IDs, playhead and save state without moving the view.",
		mcpOperationQuery, fields)
}

func mcpTimelineInspectTool() mcpOperationDefinition {
	fields := editorAgentSessionField()
	fields["offset"] = map[string]any{"type": "integer", "minimum": 0}
	fields["limit"] = map[string]any{"type": "integer", "minimum": 1, "maximum": 500}
	fields["item_id"] = map[string]any{"type": "string", "minLength": 1}
	fields["from_frame"] = map[string]any{"type": "integer", "minimum": 0}
	fields["to_frame"] = map[string]any{"type": "integer", "minimum": 1}
	fields["from_seconds"] = map[string]any{"type": "number", "minimum": 0}
	fields["to_seconds"] = map[string]any{"type": "number", "exclusiveMinimum": 0}
	fields["track"] = map[string]any{"type": "string", "minLength": 1, "description": "Track badge (V1, A1), id or name."}
	fields["type"] = map[string]any{"type": "string", "enum": []string{"video", "audio", "image", "lottie", "text", "subtitle", "shape", "adjustment", "controller", "composition", "background"}}
	fields["compact"] = map[string]any{"type": "boolean", "default": false, "description": "One short line per clip (up to 500/page)."}
	return editorAgentTool("timeline_inspect", "Inspect video timeline",
		"Read active sequence item/track IDs, ranges, locks and links. Filter by from_frame/to_frame or from_seconds/to_seconds, track or type. Use compact: true on long edits (up to 500 one-line clips). Tracks run top to bottom (V1 bottom video, A1 first audio). Pass item_id for one full item. Example: {\"compact\":true,\"track\":\"V1\",\"from_seconds\":60,\"to_seconds\":180}.",
		mcpOperationQuery, fields)
}

func mcpImageInspectTool() mcpOperationDefinition {
	fields := editorAgentSessionField()
	fields["page_id"] = map[string]any{"type": "string", "minLength": 1}
	fields["layer_id"] = map[string]any{"type": "string", "minLength": 1}
	fields["view"] = map[string]any{"type": "string", "enum": []string{"compact", "layers"}, "default": "layers", "description": "compact: every page, one line per layer with id, name, position, size, text, font, colors and which layers it covers. Best first look."}
	fields["offset"] = map[string]any{"type": "integer", "minimum": 0}
	fields["limit"] = map[string]any{"type": "integer", "minimum": 1, "maximum": 100}
	return editorAgentTool("image_inspect", "Inspect image document",
		"Read the open Image Editor design. Start with view compact: the whole design, one line per layer. Without it, returns a bounded page of layers of the named or active page plus page summaries; layer_id returns one full layer. Positions are page pixels from the top left. Layers are listed back to front.",
		mcpOperationQuery, fields)
}

func mcpMediaSearchEditorTool() mcpOperationDefinition {
	fields := editorAgentSessionField()
	fields["query"] = map[string]any{"type": "string", "minLength": 1, "maxLength": 200}
	return editorAgentTool("media_search", "Search source speech",
		"Search available transcripts across all project media, including sources not on the timeline. Map each spoken phrase to every occurrence in the active sequence; unplaced source matches have no item ID or sequence frames. Returns source seconds, analysis versions, and explicit transcript coverage gaps. Empty results with gaps do not prove absence.",
		mcpOperationQuery, fields, "query")
}

func mcpMediaInspectEditorTool() mcpOperationDefinition {
	fields := editorAgentSessionField()
	fields["media_id"] = map[string]any{"type": "string", "minLength": 1}
	fields["offset"] = map[string]any{"type": "integer", "minimum": 0}
	fields["limit"] = map[string]any{"type": "integer", "minimum": 1, "maximum": 200}
	return editorAgentTool("media_inspect", "Inspect source media",
		"Read one source's metadata and a bounded page of available source transcript words. Reports whether analysis is unavailable. This is source evidence, not proof of final composited video.",
		mcpOperationQuery, fields, "media_id")
}

func mcpMediaLibraryTool() mcpOperationDefinition {
	fields := editorAgentSessionField()
	fields["offset"] = map[string]any{"type": "integer", "minimum": 0}
	fields["limit"] = map[string]any{"type": "integer", "minimum": 1, "maximum": 100}
	return editorAgentTool("media_library", "Project media library",
		"List all imported source media in the connected Video Project, including assets not yet on the timeline. Returns stable media IDs, metadata, preparation state, and active-sequence usage in bounded pages. Files in the user's connected folder that are not imported yet are listed by the video_edit command media.listFolder.",
		mcpOperationQuery, fields)
}

func mcpMediaFrameTool() mcpOperationDefinition {
	fields := editorAgentSessionField()
	fields["media_id"] = map[string]any{"type": "string", "minLength": 1}
	fields["time_seconds"] = map[string]any{"type": "number", "minimum": 0}
	return editorAgentTool("media_frame", "View a source frame",
		"Decode one bounded JPEG frame from source media before timeline effects and composition. Returns source identity, exact source time, and image content. Use preview_render to inspect the edited output.",
		mcpOperationQuery, fields, "media_id", "time_seconds")
}

func mcpMediaStoryboardTool() mcpOperationDefinition {
	fields := editorAgentSessionField()
	fields["media_id"] = map[string]any{"type": "string", "minLength": 1}
	fields["start_seconds"] = map[string]any{"type": "number", "minimum": 0}
	fields["end_seconds"] = map[string]any{"type": "number", "exclusiveMinimum": 0}
	fields["samples"] = map[string]any{"type": "integer", "minimum": 1, "maximum": editorStoryboardMaxSamples, "default": 12, "description": "Frames spread evenly over the range. Use 48 to survey a long recording."}
	fields["times_seconds"] = map[string]any{"type": "array", "minItems": 1, "maxItems": editorStoryboardMaxSamples, "items": map[string]any{"type": "number", "minimum": 0}, "description": "Exact moments to show instead of start_seconds, end_seconds and samples, for a close check."}
	fields["ranges"] = map[string]any{"type": "array", "minItems": 1, "maxItems": editorStoryboardMaxRanges, "items": map[string]any{"type": "array", "minItems": 2, "maxItems": 2, "items": map[string]any{"type": "number", "minimum": 0}}, "examples": []any{[]any{[]any{1954, 1994}, []any{2019, 2059}}}, "description": "Check up to 10 clips in one picture, instead of the other arguments: [start, end] in source seconds, one row of 6 frames each, from the first to the last second. Each row is cropped to where things move."}
	fields["zoom"] = map[string]any{"type": "boolean", "default": false, "description": "Crop the frames to where things move between them, to see hands and small objects in a wide shot from a fixed camera. Works best on a short range."}
	return editorAgentTool("media_storyboard", "Sample source video frames",
		"Decode up to 48 frames of one video source into a contact sheet, each frame labelled with its source second. Pass ranges to check that chosen clips are clean from start to end. Returns times_seconds in reading order and failed_times_seconds only when frames could not be decoded. Samples more than 3 seconds apart show the nearest keyframe (keyframe_snapped), which keeps hour-long files quick; times_seconds always shows exact frames. This is source evidence: what happens between samples and in the edited composition stays unverified.",
		mcpOperationQuery, fields, "media_id")
}

func mcpAudioAnalyzeTool() mcpOperationDefinition {
	fields := editorAgentSessionField()
	fields["media_id"] = map[string]any{"type": "string", "minLength": 1}
	fields["start_seconds"] = map[string]any{"type": "number", "minimum": 0}
	fields["end_seconds"] = map[string]any{"type": "number", "exclusiveMinimum": 0}
	fields["cancel"] = map[string]any{"type": "boolean", "description": "Stop the running analysis with these arguments."}
	return editorAgentTool("audio_analyze", "Measure source audio",
		"Measure the sound of one source in the connected browser: tempo (bpm, bpm_alternatives when half, double or related tempos also fit, first_downbeat_seconds), loudness (integrated LUFS and a coarse level curve), interval timer beeps, intervals (runs of evenly spaced beeps with period_seconds, start_seconds, end_seconds, count and missing times), silences and sounds as [start, end] pairs, voiced speech presence, and possible_music and possible_applause ranges. All times are source seconds. Long files return status running with progress: call again with the same arguments for the result. Results persist in browser storage per file. Every reply names what was measured and what was not.",
		mcpOperationQuery, fields, "media_id")
}

func mcpMediaOverviewTool() mcpOperationDefinition {
	fields := editorAgentSessionField()
	fields["media_ids"] = map[string]any{"type": "array", "minItems": 1, "maxItems": 200, "items": map[string]any{"type": "string", "minLength": 1}, "description": "Up to 200 project media IDs to summarize. Omit to summarize project media (filtered by folder when given)."}
	fields["folder"] = map[string]any{"type": "string", "maxLength": 300, "description": "Optional connected-folder path prefix to filter project media, such as \"day-1\"."}
	fields["offset"] = map[string]any{"type": "integer", "minimum": 0, "default": 0, "description": "Start index when project media exceeds 200 files; use next_offset from the previous reply to read the rest."}
	fields["detail"] = map[string]any{"type": "string", "enum": []string{"lines", "full"}, "default": "lines", "description": "lines (default) returns one compact summary line per file; full returns structured per-file records instead of lines."}
	fields["contact_sheet"] = map[string]any{"type": "boolean", "default": false, "description": "Also return a labelled contact sheet with frames from each visual file (paged at up to 48 frames per sheet)."}
	fields["frames_per_file"] = map[string]any{"type": "integer", "minimum": 1, "maximum": 4, "default": 1, "description": "Frames per video file on the contact sheet when contact_sheet is true."}
	fields["page"] = map[string]any{"type": "integer", "minimum": 1, "default": 1, "description": "Contact sheet page number when contact_sheet is true and files span multiple sheets."}
	fields["measure"] = map[string]any{"type": "string", "enum": []string{"quick", "cached"}, "default": "quick", "description": "quick reuses caches and runs a cheap bounded probe on uncached files; cached reads only already stored results."}
	fields["cancel"] = map[string]any{"type": "boolean", "description": "Stop a running overview job with these arguments."}
	return editorAgentTool("media_overview", "Overview up to 200 media files",
		"Summarize up to 200 project files per call (reporting total_files and next_offset when more exist), one compact line each by default (or detail \"full\" for structured records): length, size, frame rate, recorded_at when known, speech presence and first words from cached transcripts or voice features, loudness (LUFS), camera shake from short frame bursts, and darkness. Optional labelled contact sheet (paged up to 48 cells per sheet). Runs in the background with progress across several files at once, caches measurements per file, and explicitly states what was measured, unmeasured or unreadable.",
		mcpOperationQuery, fields)
}

func mcpMediaPartsTool() mcpOperationDefinition {
	fields := editorAgentSessionField()
	fields["media_id"] = map[string]any{"type": "string", "minLength": 1}
	fields["clip_seconds"] = map[string]any{"type": "integer", "minimum": 5, "maximum": 600, "description": "Length of the clips you need, such as 40 for 40 second exercises. Every part then gives a clip of that length, a long part becomes several, and parts too short for one are left out. Without it, clip is the whole usable part."}
	fields["page"] = map[string]any{"type": "integer", "minimum": 1, "default": 1}
	fields["start_seconds"] = map[string]any{"type": "number", "minimum": 0}
	fields["end_seconds"] = map[string]any{"type": "number", "exclusiveMinimum": 0}
	fields["cancel"] = map[string]any{"type": "boolean", "description": "Stop the running analysis with these arguments."}
	return editorAgentTool("media_parts", "Split a recording into parts",
		"Start here with a long recording from a fixed camera, such as a workout or a demonstration. Splits one video source where the movement changes, for example between two exercises, and picks a clip in each part: clip is [start, end] without getting into position or walking off, ready to use as in and out in timeline.assemble. The picture shows each clip as one numbered row of 6 frames, from its first to its last second, labelled with source seconds and cropped to where things move, 6 parts per page. Read every page. If a row shows the same activity from start to end, use its clip as it is. start_seconds and end_seconds give the whole part, for moving a clip that starts too early or late. continues: true marks a part that goes on from the one before without a break. pauses are [start, end] moments in the clip where movement nearly stops. still lists [start, end] ranges where nobody moves, such as an empty room. Two parts can show the same activity, for example a failed attempt and a second one. All times are source seconds. A long file takes a few minutes the first time and returns status running: call again with the same arguments. Later pages answer at once.",
		mcpOperationQuery, fields, "media_id")
}

func mcpSceneSearchTool() mcpOperationDefinition {
	fields := editorAgentSessionField()
	fields["query"] = map[string]any{"type": "string", "minLength": 1, "maxLength": 200}
	fields["media_id"] = map[string]any{"type": "string", "minLength": 1}
	fields["limit"] = map[string]any{"type": "integer", "minimum": 1, "maximum": 50}
	return editorAgentTool("scene_search", "Search analyzed visual scenes",
		"Rank cached source-scene captions by keyword and fuzzy text. Returns source ranges, scores, analysis versions, and media without scene coverage. An empty result with coverage gaps is not proof of absence. Inspect source frames before editing.",
		mcpOperationQuery, fields, "query")
}

func mcpSceneInspectTool() mcpOperationDefinition {
	fields := editorAgentSessionField()
	fields["media_id"] = map[string]any{"type": "string", "minLength": 1}
	fields["offset"] = map[string]any{"type": "integer", "minimum": 0}
	fields["limit"] = map[string]any{"type": "integer", "minimum": 1, "maximum": 100}
	return editorAgentTool("scene_inspect", "Inspect source-scene analysis",
		"Read a bounded page of detected source scenes with exact source ranges, representative sample times, captions where available, and analysis coverage. Scenes are source evidence, not final composed output; within-shot events may be missed.",
		mcpOperationQuery, fields, "media_id")
}

func mcpSceneAnalyzeTool() mcpOperationDefinition {
	fields := editorAgentSessionField()
	fields["project_id"] = map[string]any{"type": "string", "minLength": 1}
	fields["expected_revision"] = map[string]any{"type": "string", "minLength": 1}
	fields["request_id"] = map[string]any{"type": "string", "minLength": 1, "maxLength": 160}
	fields["media_id"] = map[string]any{"type": "string", "minLength": 1}
	return editorAgentTool("scene_analyze", "Analyze source scenes locally",
		"Start the Video Editor's existing cancellable, device-local scene detection and captioning job for a named video or image source. Returns immediately; poll scene_analysis_status. The original media remains in the browser.",
		mcpOperationExecute, fields, "media_id")
}

func mcpSceneAnalysisStatusTool() mcpOperationDefinition {
	fields := editorAgentSessionField()
	fields["media_id"] = map[string]any{"type": "string", "minLength": 1}
	return editorAgentTool("scene_analysis_status", "Visual analysis status",
		"Read source-scene analysis progress, version, scene count, caption coverage, and errors for one project source.",
		mcpOperationQuery, fields, "media_id")
}

func mcpSceneAnalysisCancelTool() mcpOperationDefinition {
	fields := editorAgentSessionField()
	fields["project_id"] = map[string]any{"type": "string", "minLength": 1}
	fields["media_id"] = map[string]any{"type": "string", "minLength": 1}
	return editorAgentTool("scene_analysis_cancel", "Cancel visual analysis",
		"Cancel the running source-scene analysis on the connected device. Any already persisted analysis remains available.",
		mcpOperationExecute, fields, "media_id")
}

func mcpMediaAnalyzeTool() mcpOperationDefinition {
	fields := editorAgentSessionField()
	fields["project_id"] = map[string]any{"type": "string", "minLength": 1}
	fields["expected_revision"] = map[string]any{"type": "string", "minLength": 1}
	fields["media_id"] = map[string]any{"type": "string", "minLength": 1}
	return editorAgentTool("media_analyze", "Transcribe source media",
		"Start the Video Editor's existing local source-transcription job for an audio or video asset. Returns immediately with running status; poll media_analysis_status. Media bytes and decoding remain in the connected browser.",
		mcpOperationExecute, fields, "media_id")
}

func mcpMediaAnalysisStatusTool() mcpOperationDefinition {
	fields := editorAgentSessionField()
	fields["media_id"] = map[string]any{"type": "string", "minLength": 1}
	return editorAgentTool("media_analysis_status", "Source analysis status",
		"Read the connected Video Editor's transcription job state, analysis version, and word count. An unavailable status means no matching source transcript is ready.",
		mcpOperationQuery, fields, "media_id")
}

func mcpMediaAnalysisCancelTool() mcpOperationDefinition {
	fields := editorAgentSessionField()
	fields["project_id"] = map[string]any{"type": "string", "minLength": 1}
	fields["media_id"] = map[string]any{"type": "string", "minLength": 1}
	return editorAgentTool("media_analysis_cancel", "Cancel source analysis",
		"Cancel the running source transcription for this media in the connected Video Editor. Already completed transcript data remains available.",
		mcpOperationExecute, fields, "media_id")
}

func mcpEditorPreviewTool() mcpOperationDefinition {
	fields := editorAgentSessionField()
	fields["project_id"] = map[string]any{"type": "string", "minLength": 1}
	fields["expected_revision"] = map[string]any{"type": "string", "minLength": 1}
	fields["frame"] = map[string]any{"type": "integer", "minimum": 0, "description": "Required for Video Editor, in active-sequence frames."}
	fields["page_id"] = map[string]any{"type": "string", "minLength": 1, "description": "Image Editor page. Defaults to the page on screen."}
	fields["page_ids"] = map[string]any{"type": "array", "minItems": 1, "maxItems": 35, "items": map[string]any{"type": "string", "minLength": 1}, "description": "Image Editor pages to show together in one labelled contact sheet."}
	fields["all_pages"] = map[string]any{"type": "boolean", "description": "Image Editor: every page in one labelled contact sheet."}
	return editorAgentTool("preview_render", "Render actual editor output",
		"Render one composed video frame, one image page, or several image pages as a contact sheet, with the existing export renderer. Returns a bounded JPEG image content block with exact authored revision and source identity. It does not move the playhead or selection.",
		mcpOperationQuery, fields)
}

func mcpEditorStoryboardPreviewTool() mcpOperationDefinition {
	fields := editorAgentSessionField()
	fields["project_id"] = map[string]any{"type": "string", "minLength": 1}
	fields["expected_revision"] = map[string]any{"type": "string", "minLength": 1}
	fields["start_frame"] = map[string]any{"type": "integer", "minimum": 0}
	fields["end_frame"] = map[string]any{"type": "integer", "minimum": 1, "description": "Exclusive. Defaults to the end of the active sequence."}
	fields["samples"] = map[string]any{"type": "integer", "minimum": 1, "maximum": editorStoryboardMaxSamples, "default": 12, "description": "Frames spread evenly over the range. Use 48 to check a long edit."}
	fields["frames"] = map[string]any{"type": "array", "minItems": 1, "maxItems": editorStoryboardMaxSamples, "items": map[string]any{"type": "integer", "minimum": 0}, "examples": []any{[]any{1350, 5400}}, "description": "A list of exact active-sequence frames to show instead of start_frame, end_frame and samples."}
	return editorAgentTool("preview_storyboard", "Sample the finished edit",
		"Render up to 48 frames of the composed active sequence, with effects, text, timers, captions and transitions, into one contact sheet labelled with timeline time. Uses the same renderer as preview_render at the exact authored revision and does not move the playhead or selection. Returns frames in reading order. A long edit can take longer than one reply: poll editor_work_status with the returned id.",
		mcpOperationQuery, fields)
}

func mcpEditorAudioPreviewTool() mcpOperationDefinition {
	fields := editorAgentSessionField()
	fields["project_id"] = map[string]any{"type": "string", "minLength": 1}
	fields["expected_revision"] = map[string]any{"type": "string", "minLength": 1}
	fields["start_frame"] = map[string]any{"type": "integer", "minimum": 0, "description": "Timeline mix start frame (when media_id is omitted)."}
	fields["end_frame"] = map[string]any{"type": "integer", "minimum": 1, "description": "Timeline mix exclusive end frame (when media_id is omitted). Ranges over 60 seconds page automatically."}
	fields["media_id"] = map[string]any{"type": "string", "minLength": 1, "description": "Optional source media ID to listen to raw source sound instead of the timeline mix."}
	fields["start_seconds"] = map[string]any{"type": "number", "minimum": 0, "description": "Source start time in seconds (when media_id is set). Defaults to 0."}
	fields["end_seconds"] = map[string]any{"type": "number", "exclusiveMinimum": 0, "description": "Source end time in seconds (when media_id is set). Ranges over 60 seconds page automatically."}
	fields["format"] = map[string]any{"type": "string", "enum": []string{"auto", "wav", "aac"}, "default": "auto", "description": "Compact mono audio encoding: auto/wav returns adaptive low-rate mono WAV accepted by every client; aac returns 48 kbps mono ADTS AAC."}
	fields["include_audio"] = map[string]any{"type": "boolean", "default": false, "description": "Defaults to false so text-only clients receive structured sound facts without base64 audio. Set include_audio true if you can play audio."}
	return editorAgentTool("preview_audio", "Inspect or listen to timeline mix or source sound",
		"Inspect up to 60 seconds per call of either the composed timeline mix (start_frame, end_frame) or a raw source file (media_id, optional start_seconds, end_seconds), auto-paging longer ranges with next. Defaults to returning structured sound facts only (transcript words, loudness per second in LUFS, integrated LUFS, true peak in dBTP, silences, cached possible_music and possible_applause when audio_analyze already knows them, and what was measured or unmeasured). Set include_audio true if you can play compact mono audio bounded to the relay limit. Does not move the playhead.",
		mcpOperationQuery, fields)
}

// editorAgentVideoExportFields are the export options export_preflight and export_start share.
func editorAgentVideoExportFields(fields map[string]any) {
	fields["codec"] = map[string]any{"type": "string", "enum": []string{"avc", "hevc", "vp9", "av1"}, "description": "Video only. avc is H.264. Defaults to the container's usual codec; the source codec keeps an instant export possible."}
	fields["quality"] = map[string]any{"type": "string", "enum": []string{"draft", "standard", "high"}, "default": "standard", "description": "Video only. Bitrate target for rendered video; ignored when packets are copied."}
	fields["width"] = map[string]any{"type": "integer", "minimum": 16, "maximum": 7680, "multipleOf": 2, "description": "Video only. Output width; send with height. Defaults to the sequence size."}
	fields["height"] = map[string]any{"type": "integer", "minimum": 16, "maximum": 7680, "multipleOf": 2, "description": "Video only. Output height; send with width."}
	fields["start_frame"] = map[string]any{"type": "integer", "minimum": 0, "description": "Video only. First active-sequence frame to export. Defaults to 0."}
	fields["end_frame"] = map[string]any{"type": "integer", "minimum": 1, "description": "Video only. Exclusive end frame. Defaults to the end of the sequence."}
	fields["captions"] = map[string]any{"type": "string", "enum": []string{"burn", "sidecar", "embedded", "none"}, "default": "burn", "description": "Video only. Burned-in captions rule out an instant export; sidecar writes an SRT file next to the video."}
}

func mcpEditorExportPreflightTool() mcpOperationDefinition {
	fields := editorAgentSessionField()
	fields["project_id"] = map[string]any{"type": "string", "minLength": 1}
	fields["expected_revision"] = map[string]any{"type": "string", "minLength": 1}
	fields["format"] = map[string]any{"type": "string", "enum": []string{"mp4", "mov", "webm", "mkv"}, "default": "mp4"}
	editorAgentVideoExportFields(fields)
	return editorAgentTool("export_preflight", "Check a video export",
		"Plan a Video Editor export with the same options export_start takes, without exporting. Returns render_path (instant: packets copied without re-encoding; instant-video: video copied and only audio re-encoded; render: re-encoded only where the picture changes, up to all of it), typed blockers with item_ids and frame, audio_reencoded_because, can_export, estimated_bytes, and fixes. A fix either names an editor command with arguments (snap_cuts runs cuts.snapToKeyframes and reports delta_seconds; close_gap runs gap.close) or export_options to pass to export_start. Apply fixes, then call export_preflight again before export_start.",
		mcpOperationQuery, fields)
}

func mcpEditorExportStartTool() mcpOperationDefinition {
	fields := editorAgentSessionField()
	fields["project_id"] = map[string]any{"type": "string", "minLength": 1}
	fields["expected_revision"] = map[string]any{"type": "string", "minLength": 1}
	fields["request_id"] = map[string]any{"type": "string", "minLength": 1}
	fields["format"] = map[string]any{"type": "string", "enum": []string{"mp4", "mov", "webm", "mkv", "png", "jpeg", "webp", "gif"}, "description": "Defaults to mp4 for video and png for images. gif keeps the motion of animated pictures."}
	editorAgentVideoExportFields(fields)
	fields["page_id"] = map[string]any{"type": "string", "minLength": 1, "description": "Image Editor page. Defaults to the page on screen. Video exports use the active sequence."}
	fields["page_ids"] = map[string]any{"type": "array", "minItems": 1, "maxItems": 35, "items": map[string]any{"type": "string", "minLength": 1}, "description": "Image Editor pages to export, one file each."}
	fields["all_pages"] = map[string]any{"type": "boolean", "description": "Image Editor: export every page, one file each. The result lists files with page_id and media_id in page order."}
	fields["destination"] = map[string]any{"type": "string", "enum": []string{"workspace_media", "project"}, "description": "Video only. project saves the file in the project's export storage, which for a project on this device is its exports folder. workspace_media also uploads it to Workspace Media and returns media_id for attaching to a Post. Defaults to project for projects on this device and workspace_media for cloud projects."}
	fields["wait_seconds"] = map[string]any{"type": "integer", "minimum": 0, "maximum": editorExportMaxWaitSeconds, "default": editorExportMaxWaitSeconds, "description": "Wait this long for the file before replying. A longer export goes on; follow it with export_status."}
	return editorAgentTool("export_start", "Export editor result",
		"Export the exact authored revision and return the saved file, or its export_id while it is still running. Fails at once when export_preflight finds a blocker. Image output is uploaded to Workspace Media. The finished result carries saved_path and file_name, and for Workspace Media exports media_id and download_url, an open link for one hour. Video results also report render_path (instant when source packets were copied without re-encoding, instant-video when only the audio was re-encoded, render otherwise), reencoded_seconds, fallback_reason when a planned instant export rendered instead, and warnings. Requires the browser editor to remain open.",
		mcpOperationExecute, fields)
}

func mcpEditorExportStatusTool() mcpOperationDefinition {
	fields := editorAgentSessionField()
	fields["project_id"] = map[string]any{"type": "string", "minLength": 1}
	fields["export_id"] = map[string]any{"type": "string", "minLength": 1}
	fields["wait_seconds"] = map[string]any{"type": "integer", "minimum": 0, "maximum": editorExportMaxWaitSeconds, "default": 0, "description": "Wait this long for the export to finish before replying. Use 50 to follow a long export with few calls."}
	return editorAgentTool("export_status", "Export job status",
		"Read progress (0 to 1), eta_seconds, or the saved artifact identity for an export started in this connected browser session.",
		mcpOperationQuery, fields, "export_id")
}

func mcpEditorExportCancelTool() mcpOperationDefinition {
	fields := editorAgentSessionField()
	fields["project_id"] = map[string]any{"type": "string", "minLength": 1}
	fields["export_id"] = map[string]any{"type": "string", "minLength": 1}
	return editorAgentTool("export_cancel", "Cancel export job",
		"Abort an export in this connected browser session. A completed artifact is retained.",
		mcpOperationExecute, fields, "export_id")
}

func mcpEditorRevealTool() mcpOperationDefinition {
	fields := editorAgentSessionField()
	fields["project_id"] = map[string]any{"type": "string", "minLength": 1}
	fields["expected_revision"] = map[string]any{"type": "string", "minLength": 1}
	fields["frame"] = map[string]any{"type": "integer", "minimum": 0, "description": "Video Editor playhead frame."}
	fields["item_id"] = map[string]any{"type": "string", "minLength": 1, "description": "Video Editor item to select."}
	fields["page_id"] = map[string]any{"type": "string", "minLength": 1, "description": "Image Editor page to open."}
	fields["layer_id"] = map[string]any{"type": "string", "minLength": 1, "description": "Optional Image Editor layer to select."}
	return editorAgentTool("editor_reveal", "Reveal an editor target",
		"Explicitly move the user's device-local Video Editor playhead or selection, or open/select an Image Editor page and layer. This changes view state only. Inspection and rendering do not move the view.",
		mcpOperationExecute, fields)
}

func editorAgentAction(kind string, target bool, valueFields map[string]any, required ...string) map[string]any {
	value := map[string]any{"type": "object", "properties": valueFields, "additionalProperties": false}
	// A nil variadic slice encodes as null, which is not a valid JSON Schema "required" value.
	if len(required) > 0 {
		value["required"] = required
	}
	properties := map[string]any{
		"kind":  map[string]any{"type": "string", "enum": []string{kind}},
		"value": value,
	}
	wanted := []string{"kind", "value"}
	if target {
		properties["target_id"] = map[string]any{"type": "string", "minLength": 1}
		wanted = append(wanted, "target_id")
	}
	return map[string]any{"type": "object", "properties": properties, "required": wanted, "additionalProperties": false}
}

func editorAgentEditFields(actions []any, maxActions int) map[string]any {
	return map[string]any{
		"session_id":        map[string]any{"type": "string", "minLength": 1},
		"project_id":        map[string]any{"type": "string", "minLength": 1},
		"expected_revision": map[string]any{"type": "string", "minLength": 1},
		"request_id":        map[string]any{"type": "string", "minLength": 1, "maxLength": 160, "description": "Stable idempotency key. Retry the exact same call with this key after a lost reply."},
		"actions":           map[string]any{"type": "array", "minItems": 1, "maxItems": maxActions, "items": map[string]any{"oneOf": actions}},
	}
}

func videoAgentActions() []any {
	frame := map[string]any{"type": "integer", "minimum": 0}
	effectParams := map[string]any{"type": "object", "description": "Effect params by name, validated against the effect's definition (number ranges, select options, #rrggbb colors). Omitted params keep their defaults or current values.", "additionalProperties": map[string]any{"type": []string{"number", "string", "boolean"}}}
	keyFrame := map[string]any{"type": "integer", "minimum": 0, "description": "Timeline frame where already-animated properties receive a key. Defaults to the playhead; unanimated properties change for the whole item."}
	return []any{
		editorAgentAction("media.insert", false, map[string]any{"media_id": map[string]any{"type": "string", "minLength": 1}, "frame": frame, "track_id": map[string]any{"type": "string", "minLength": 1, "description": "Exact destination track. Omit to use the placement rule: the targeted track (V1 or A1 by default), stacking outward when the range is occupied."}}, "media_id", "frame"),
		editorAgentAction("text.add", false, map[string]any{"text": map[string]any{"type": "string", "minLength": 1}, "frame": frame, "track_id": map[string]any{"type": "string"}}, "text", "frame"),
		editorAgentAction("shape.add", false, map[string]any{"kind": map[string]any{"type": "string", "enum": []string{"rectangle", "circle", "triangle", "ellipse", "star", "polygon", "heart"}}, "frame": frame, "track_id": map[string]any{"type": "string"}}, "kind", "frame"),
		editorAgentAction("background.add", false, map[string]any{"frame": frame, "track_id": map[string]any{"type": "string"}}, "frame"),
		editorAgentAction("marker.add", false, map[string]any{"frame": frame}, "frame"),
		editorAgentAction("captions.import_srt", false, map[string]any{"srt": map[string]any{"type": "string", "minLength": 1, "maxLength": 16000}}, "srt"),
		editorAgentAction("caption.set", true, map[string]any{"cue_id": map[string]any{"type": "string", "minLength": 1}, "text": map[string]any{"type": "string", "minLength": 1}}, "cue_id", "text"),
		editorAgentAction("effect.add", true, map[string]any{"kind": map[string]any{"type": "string", "minLength": 1, "description": "GPU effect id such as gpu-brightness, gpu-contrast, gpu-saturation, gpu-hue-shift, gpu-sepia, gpu-grayscale, gpu-invert or gpu-gaussian-blur; an unknown id is rejected with the full list. The old names brightness, contrast, saturation, hue-rotate, sepia, grayscale, invert and blur still work and map to those effects."}, "params": effectParams}, "kind"),
		editorAgentAction("effect.set", true, map[string]any{"effect_id": map[string]any{"type": "string", "minLength": 1}, "params": effectParams, "enabled": map[string]any{"type": "boolean"}}, "effect_id"),
		editorAgentAction("effect.remove", true, map[string]any{"effect_id": map[string]any{"type": "string", "minLength": 1}}, "effect_id"),
		editorAgentAction("text.set", true, map[string]any{"text": map[string]any{"type": "string", "minLength": 1}}, "text"),
		editorAgentAction("text.style", true, map[string]any{"font_family": map[string]any{"type": "string", "minLength": 1, "maxLength": 128}, "font_asset_id": map[string]any{"type": "string", "minLength": 1, "maxLength": 200}, "color": map[string]any{"type": "string", "pattern": "^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$"}, "font_size": map[string]any{"type": "number", "minimum": 1, "maximum": 1000}, "align": map[string]any{"type": "string", "enum": []string{"left", "center", "right"}}, "frame": keyFrame}),
		editorAgentAction("item.transform", true, map[string]any{"frame": keyFrame, "x": map[string]any{"type": "number"}, "y": map[string]any{"type": "number"}, "width": map[string]any{"type": "number", "exclusiveMinimum": 0}, "height": map[string]any{"type": "number", "exclusiveMinimum": 0}, "rotation": map[string]any{"type": "number"}, "opacity": map[string]any{"type": "number", "minimum": 0, "maximum": 1}}),
		editorAgentAction("track.add", false, map[string]any{"name": map[string]any{"type": "string", "minLength": 1}, "kind": map[string]any{"type": "string", "enum": []string{"video", "audio"}}}, "name", "kind"),
		editorAgentAction("track.rename", true, map[string]any{"name": map[string]any{"type": "string", "minLength": 1}}, "name"),
		editorAgentAction("clip.remove", true, map[string]any{"include_linked": map[string]any{"type": "boolean"}}, "include_linked"),
		editorAgentAction("clip.ripple_remove", true, map[string]any{"include_linked": map[string]any{"type": "boolean", "description": "Whether to remove edit-linked companions too. Ripple also shifts later items and sync-locked tracks."}}, "include_linked"),
		editorAgentAction("clip.duplicate", true, map[string]any{"include_linked": map[string]any{"type": "boolean"}, "placement": map[string]any{"type": "string", "enum": []string{"after", "above"}}}, "include_linked", "placement"),
		editorAgentAction("clip.split", true, map[string]any{"frame": frame}, "frame"),
		editorAgentAction("clip.move", true, map[string]any{"frame": frame, "track_id": map[string]any{"type": "string", "minLength": 1}}, "frame", "track_id"),
		editorAgentAction("clip.trim_start", true, map[string]any{"frame": frame}, "frame"),
		editorAgentAction("clip.trim_end", true, map[string]any{"frame": frame}, "frame"),
		editorAgentAction("clip.speed", true, map[string]any{"rate": map[string]any{"type": "number", "exclusiveMinimum": 0, "maximum": 16}}, "rate"),
		editorAgentAction("audio.gain", true, map[string]any{"gain": map[string]any{"type": "number", "minimum": 0, "maximum": 1}}, "gain"),
		editorAgentAction("audio.fade", true, map[string]any{"fade_in_seconds": map[string]any{"type": "number", "minimum": 0}, "fade_out_seconds": map[string]any{"type": "number", "minimum": 0}}, "fade_in_seconds", "fade_out_seconds"),
		editorAgentAction("visual.fade", true, map[string]any{"fade_in_seconds": map[string]any{"type": "number", "minimum": 0}, "fade_out_seconds": map[string]any{"type": "number", "minimum": 0}}, "fade_in_seconds", "fade_out_seconds"),
		editorAgentAction("transition.add", false, map[string]any{"from_item_id": map[string]any{"type": "string", "minLength": 1}, "to_item_id": map[string]any{"type": "string", "minLength": 1}, "kind": map[string]any{"type": "string", "enum": []string{"crossfade", "fade-black"}}, "duration_frames": map[string]any{"type": "integer", "minimum": 2}}, "from_item_id", "to_item_id", "kind"),
	}
}

func imageAgentActions() []any {
	pageID := map[string]any{"type": "string", "minLength": 1}
	text := map[string]any{"type": "string", "minLength": 1}
	color := map[string]any{"type": "string", "pattern": "^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$"}
	layerIDs := map[string]any{"type": "array", "minItems": 1, "maxItems": 20, "uniqueItems": true, "items": map[string]any{"type": "string", "minLength": 1}}
	return []any{
		editorAgentAction("image.add", false, map[string]any{"page_id": pageID, "media_id": map[string]any{"type": "string", "minLength": 1}}, "page_id", "media_id"),
		editorAgentAction("text.add", false, map[string]any{"page_id": pageID, "text": text}, "page_id", "text"),
		editorAgentAction("shape.add", false, map[string]any{"page_id": pageID, "kind": map[string]any{"type": "string", "enum": []string{"rectangle", "rounded_rectangle", "ellipse", "line"}}}, "page_id", "kind"),
		editorAgentAction("text.set", true, map[string]any{"page_id": pageID, "text": text}, "page_id", "text"),
		editorAgentAction("text.style", true, map[string]any{"font_family": map[string]any{"type": "string", "minLength": 1, "maxLength": 128}, "font_asset_id": map[string]any{"type": "string", "minLength": 1, "maxLength": 200}, "page_id": pageID, "color": color, "font_size": map[string]any{"type": "number", "minimum": 1, "maximum": 1000}, "align": map[string]any{"type": "string", "enum": []string{"left", "center", "right"}}}, "page_id"),
		editorAgentAction("shape.style", true, map[string]any{"page_id": pageID, "fill": color, "stroke": color, "stroke_width": map[string]any{"type": "number", "minimum": 0, "maximum": 1000}}, "page_id"),
		editorAgentAction("layer.delete", true, map[string]any{"page_id": pageID}, "page_id"),
		editorAgentAction("layer.rename", true, map[string]any{"page_id": pageID, "name": text}, "page_id", "name"),
		editorAgentAction("layer.visible", true, map[string]any{"page_id": pageID, "visible": map[string]any{"type": "boolean"}}, "page_id", "visible"),
		editorAgentAction("layer.duplicate", true, map[string]any{"page_id": pageID}, "page_id"),
		editorAgentAction("layer.group", false, map[string]any{"page_id": pageID, "layer_ids": map[string]any{"type": "array", "minItems": 2, "maxItems": 20, "uniqueItems": true, "items": map[string]any{"type": "string", "minLength": 1}}}, "page_id", "layer_ids"),
		editorAgentAction("layer.ungroup", true, map[string]any{"page_id": pageID}, "page_id"),
		editorAgentAction("layer.align", false, map[string]any{"page_id": pageID, "layer_ids": layerIDs, "alignment": map[string]any{"type": "string", "enum": []string{"left", "center_x", "right", "top", "center_y", "bottom"}}}, "page_id", "layer_ids", "alignment"),
		editorAgentAction("image.crop", true, map[string]any{"page_id": pageID, "x": map[string]any{"type": "number", "minimum": 0, "maximum": 1}, "y": map[string]any{"type": "number", "minimum": 0, "maximum": 1}, "width": map[string]any{"type": "number", "minimum": 0.005, "maximum": 1}, "height": map[string]any{"type": "number", "minimum": 0.005, "maximum": 1}}, "page_id", "x", "y", "width", "height"),
		editorAgentAction("image.crop_reset", true, map[string]any{"page_id": pageID}, "page_id"),
		editorAgentAction("grade.set", true, map[string]any{"page_id": pageID, "scope": map[string]any{"type": "string", "enum": []string{"layer", "page"}}, "field": map[string]any{"type": "string", "enum": []string{"brightness", "exposure", "contrast", "highlights", "shadows", "temperature", "tint", "vibrance", "saturation", "hue", "blur"}}, "amount": map[string]any{"type": "number", "minimum": -1, "maximum": 1}}, "page_id", "scope", "field", "amount"),
		editorAgentAction("layer.transform", true, map[string]any{"page_id": pageID, "x": map[string]any{"type": "number"}, "y": map[string]any{"type": "number"}, "width": map[string]any{"type": "number", "exclusiveMinimum": 0}, "height": map[string]any{"type": "number", "exclusiveMinimum": 0}, "rotation": map[string]any{"type": "number"}}, "page_id"),
		editorAgentAction("layer.opacity", true, map[string]any{"page_id": pageID, "opacity": map[string]any{"type": "number", "minimum": 0, "maximum": 1}}, "page_id", "opacity"),
		editorAgentAction("layer.reorder", true, map[string]any{"page_id": pageID, "direction": map[string]any{"type": "string", "enum": []string{"front", "forward", "backward", "back"}}}, "page_id", "direction"),
		editorAgentAction("page.resize", true, map[string]any{"width_px": map[string]any{"type": "integer", "minimum": 64, "maximum": 4096}, "height_px": map[string]any{"type": "integer", "minimum": 64, "maximum": 4096}}, "width_px", "height_px"),
		editorAgentAction("page.background", true, map[string]any{"color": map[string]any{"type": "string", "pattern": "^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$"}}, "color"),
		editorAgentAction("page.add", true, map[string]any{}),
		editorAgentAction("page.duplicate", true, map[string]any{}),
		editorAgentAction("page.delete", true, map[string]any{}),
		editorAgentAction("page.reorder", true, map[string]any{"index": map[string]any{"type": "integer", "minimum": 0}}, "index"),
	}
}

// editorAgentBatchAction accepts both shapes of a video_edit or image_edit action. The
// connected editor validates each command's arguments against its own schema
// and names the failing field, so new editor commands need no server change.
func editorAgentBatchAction() map[string]any {
	return map[string]any{
		"type": "object",
		"properties": map[string]any{
			"kind":      map[string]any{"type": "string", "minLength": 1, "description": "An editor command id (editor_reference kind command) or an original action kind (kind action)."},
			"args":      map[string]any{"type": "object", "description": "Command arguments, validated by the editor against the command's JSON Schema."},
			"target_id": map[string]any{"type": "string", "minLength": 1, "description": "Original action kinds only."},
			"value":     map[string]any{"type": "object", "description": "Original action kinds only."},
			"ref":       map[string]any{"type": "string", "pattern": `^[A-Za-z_][\w-]{0,40}$`, "description": "Names this action's result for later actions: \"$<ref>.id\"."},
		},
		"required":             []string{"kind"},
		"additionalProperties": false,
	}
}

func mcpVideoEditTool() mcpOperationDefinition {
	fields := editorAgentEditFields(nil, 50)
	fields["actions"].(map[string]any)["items"] = editorAgentBatchAction()
	fields["preview"] = map[string]any{"type": "boolean", "description": "Also return pictures of the middle and end of each changed clip."}
	return editorAgentTool("video_edit", "Edit video in the open browser",
		"Run up to 50 edits in the open Video Editor, in order. Put a whole step in one list, slow commands included. Each action is a command {kind, args} (find them with search_operations) or an original action {kind, target_id, value}. \"$1.id\" is the result of action 1. A mistake changes nothing. If an action fails later, status is stopped: finished ones stay and next_step says what to send again.",
		mcpOperationExecute, fields, "actions")
}

func mcpImageEditTool() mcpOperationDefinition {
	fields := editorAgentEditFields(nil, 50)
	fields["actions"].(map[string]any)["items"] = editorAgentBatchAction()
	fields["dry_run"] = map[string]any{"type": "boolean", "description": "Check the whole list and return what each action would do, without changing the design."}
	fields["preview"] = map[string]any{"type": "boolean", "description": "Also return a small picture of the changed page."}
	return editorAgentTool("image_edit", "Edit image in the open browser",
		"Apply up to 50 edits to the open Image Editor as one undo step. Each action is {kind, args}. Nothing changes unless every action is valid; the error lists all problems at once. Main commands: "+
			"design.compose builds whole pages in one call, {\"kind\":\"design.compose\",\"args\":{\"format\":\"instagram-portrait\",\"pages\":[{\"background\":{\"image\":\"beach.jpg\"},\"stack\":\"bottom\",\"layers\":[{\"text\":\"Three slow mornings\",\"role\":\"title\",\"name\":\"Title\"}]}]}}; "+
			"design.fill replaces texts and pictures by layer name, one card per row; design.copies makes other network sizes; background.remove cuts out a subject. "+
			"Others: text.*, image.*, shape.*, gradient.add, layer.*, page.*, grade.set, paint.*, template.*, brand.*, effects.*, design.checkpoint and design.versions. "+
			"Read the argument schemas with editor_reference {editor_kind: \"image\", kind: \"command\", query: \"design.compose\"}. Layers are named by id or by name, pictures by media id or file name, and \"$1.id\" is the result of action 1. checks in the reply lists problems on the changed pages, with fixes to send back as actions. preview: true also shows the page.",
		mcpOperationExecute, fields, "actions")
}

func mcpEditorWorkStatusTool() mcpOperationDefinition {
	return editorAgentTool("editor_work_status", "Editor request status",
		"Read the durable result of an editor request, including pending, committed, failed, or cancelled state.",
		mcpOperationQuery, map[string]any{
			"request_id":   map[string]any{"type": "string", "minLength": 1},
			"wait_seconds": map[string]any{"type": "integer", "minimum": 0, "maximum": editorExportMaxWaitSeconds, "default": 12, "description": "Wait this long for the result before replying."},
		}, "request_id")
}

func mcpEditorWorkCancelTool() mcpOperationDefinition {
	return editorAgentTool("editor_work_cancel", "Cancel editor request",
		"Cancel queued work or ask the open editor to stop a leased request. Already committed edits remain; use editor history to undo them.",
		mcpOperationExecute, map[string]any{"request_id": map[string]any{"type": "string", "minLength": 1}}, "request_id")
}

func mcpEditorHistoryInspectTool() mcpOperationDefinition {
	return editorAgentTool("editor_history_inspect", "Inspect editor history",
		"Read whether the open editor can undo or redo and identify the latest agent change. Inspection does not move the editor view.",
		mcpOperationQuery, editorAgentSessionField())
}

func mcpEditorHistoryMutationTool(name, title, description string) mcpOperationDefinition {
	return editorAgentTool(name, title, description, mcpOperationExecute, map[string]any{
		"session_id":        map[string]any{"type": "string", "minLength": 1},
		"project_id":        map[string]any{"type": "string", "minLength": 1},
		"expected_revision": map[string]any{"type": "string", "minLength": 1},
		"request_id":        map[string]any{"type": "string", "minLength": 1, "maxLength": 160},
	})
}

func mcpEditorHistoryUndoTool() mcpOperationDefinition {
	return mcpEditorHistoryMutationTool("editor_history_undo", "Undo latest agent edit", "Undo your latest change to the open project. Repeat it to go further back. It never undoes what the person did.")
}

func mcpEditorHistoryRedoTool() mcpOperationDefinition {
	return mcpEditorHistoryMutationTool("editor_history_redo", "Redo latest agent edit", "Redo the change you undid, as long as nothing changed since.")
}

func (h *MCPHandler) checkEditorAgentAccess(ctx context.Context, userID, workspaceID, operation string) *mcpError {
	level := workspaceaccess.LevelRead
	if editorAgentEditOperation(operation) || operation == "preview_render" || operation == "preview_storyboard" || operation == "preview_audio" {
		level = workspaceaccess.LevelEdit
	}
	return h.ensureWorkspaceLevel(ctx, userID, workspaceID, level)
}

func (h *MCPHandler) callEditorAgentTool(ctx context.Context, userID, operation string, args map[string]any) (any, *mcpError) {
	resolvedOp, resolvedArgs, rpcErr := resolveJoinedEditorOperation(operation, args)
	if rpcErr != nil {
		return nil, rpcErr
	}
	operation, args = resolvedOp, resolvedArgs
	relay := editoragent.NewRelay(h.db)
	if rpcErr := h.fillEditorAgentTarget(ctx, relay, userID, operation, args); rpcErr != nil {
		return nil, rpcErr
	}
	workspaceID, _ := args["workspace_id"].(string)
	if rpcErr := h.checkEditorAgentAccess(ctx, userID, workspaceID, operation); rpcErr != nil {
		return nil, rpcErr
	}
	if editorPersonalizationOperation(operation) {
		return h.callEditorPersonalization(ctx, workspaceID, userID, operation, args)
	}
	return h.dispatchEditorAgentOperation(ctx, relay, workspaceID, userID, operation, args)
}

func (h *MCPHandler) dispatchEditorAgentOperation(ctx context.Context, relay *editoragent.Relay, workspaceID, userID, operation string, args map[string]any) (any, *mcpError) {
	switch operation {
	case "editor_reference":
		return h.editorAgentReference(ctx, relay, workspaceID, userID, args)
	case "editor_sessions":
		return listEditorAgentSessions(ctx, relay, workspaceID, userID)
	case "editor_work_status", "editor_work_cancel":
		return handleEditorWorkRequest(ctx, relay, workspaceID, userID, operation, args)
	case "export_status", "review_inspect":
		seconds, _ := args["wait_seconds"].(float64)
		delete(args, "wait_seconds")
		reply, rpcErr := waitForEditorJob(ctx, relay, workspaceID, userID, operation, args, time.Duration(seconds)*time.Second)
		return h.withExportLinks(ctx, workspaceID, reply, rpcErr)
	case "export_start":
		reply, rpcErr := startEditorExport(ctx, relay, workspaceID, userID, args)
		return h.withExportLinks(ctx, workspaceID, reply, rpcErr)
	case "video_edit":
		return runVideoEdit(ctx, relay, workspaceID, userID, args)
	case "audio_analyze", "media_parts", "media_overview":
		return waitForEditorJob(ctx, relay, workspaceID, userID, operation, args, editorAnalysisWait)
	}
	if operation == "editor_context" {
		return h.editorContext(ctx, relay, workspaceID, userID, args)
	}
	return callConnectedEditorTool(ctx, relay, workspaceID, userID, operation, args)
}

// editorContext adds the rules the person saved, so an agent starts with one call.
func (h *MCPHandler) editorContext(ctx context.Context, relay *editoragent.Relay, workspaceID, userID string, args map[string]any) (any, *mcpError) {
	delete(args, "editor_kind")
	reply, rpcErr := callConnectedEditorTool(ctx, relay, workspaceID, userID, "editor_context", args)
	result := editorReplyResult(reply)
	if rpcErr != nil || result == nil {
		return reply, rpcErr
	}
	projectID, _ := result["project_id"].(string)
	kind, _ := result["editor_kind"].(string)
	kept, err := editorpreferences.NewService(h.db).Context(ctx, workspaceID, userID, projectID, kind, "")
	if err != nil {
		return nil, &mcpError{Code: -32603, Message: "could not read the saved rules"}
	}
	rules := []string{}
	for _, rule := range kept.Preferences {
		if rule.Enabled {
			rules = append(rules, rule.Rule)
		}
	}
	if len(rules) > 0 {
		result["rules"] = rules
		replaceEditorReplyResult(reply, result)
	}
	return reply, nil
}

// startEditorExport waits for a short export, so its file comes with the first reply.
func startEditorExport(ctx context.Context, relay *editoragent.Relay, workspaceID, userID string, args map[string]any) (any, *mcpError) {
	seconds := float64(editorExportMaxWaitSeconds)
	if fromOpenPostCLI(ctx) {
		// It shows the progress itself.
		seconds = 0
	}
	if asked, ok := args["wait_seconds"].(float64); ok {
		seconds = asked
	}
	delete(args, "wait_seconds")
	deadline := time.Now().Add(time.Duration(seconds) * time.Second)
	reply, rpcErr := callConnectedEditorTool(ctx, relay, workspaceID, userID, "export_start", args)
	if rpcErr != nil || !editorJobRunning(reply) || !time.Now().Before(deadline) {
		return reply, rpcErr
	}
	status := editorAgentTargetOf(args)
	status["export_id"] = editorReplyResult(reply)["export_id"]
	return waitForEditorJob(ctx, relay, workspaceID, userID, "export_status", status, time.Until(deadline))
}

// exportLinkTTL is long enough to save or open a file, and short enough to be harmless in a log.
const exportLinkTTL = time.Hour

// withExportLinks gives each finished file in Workspace Media a link that opens without signing in,
// because an agent has no other way to save the file it just made.
func (h *MCPHandler) withExportLinks(ctx context.Context, workspaceID string, reply any, rpcErr *mcpError) (any, *mcpError) {
	wrapped, _ := reply.(map[string]any)
	job := editorReplyResult(wrapped)
	if rpcErr != nil || job["status"] != "completed" || h.mediaHandler == nil || h.mediaHandler.signer == nil || h.publicURL == "" {
		return reply, rpcErr
	}
	result, _ := job["result"].(map[string]any)
	files := map[string]map[string]any{}
	keep := func(raw any) {
		if file, ok := raw.(map[string]any); ok {
			if id, _ := file["media_id"].(string); id != "" {
				files[id] = file
			}
		}
	}
	keep(result)
	pages, _ := result["files"].([]any)
	for _, page := range pages {
		keep(page)
	}
	if len(files) == 0 {
		return reply, nil
	}
	var stored []models.MediaAttachment
	err := h.db.NewSelect().Model(&stored).Column("id", "mime_type", "file_path").
		Where("workspace_id = ?", workspaceID).Where("id IN (?)", bun.List(slices.Collect(maps.Keys(files)))).Scan(ctx)
	if err != nil {
		// The file is stored; only its link is missing.
		return reply, nil
	}
	expires := time.Now().UTC().Add(exportLinkTTL)
	for _, media := range stored {
		files[media.ID]["download_url"] = publicurl.ResolveMediaURL(h.publicURL+"/media", nil, h.mediaHandler.signer, media, expires)
	}
	replaceEditorReplyResult(wrapped, job)
	return reply, nil
}

// runVideoEdit gives slow commands time to finish. An edit that asks the person to look at the
// video spends what is left on their answer.
func runVideoEdit(ctx context.Context, relay *editoragent.Relay, workspaceID, userID string, args map[string]any) (any, *mcpError) {
	deadline := time.Now().Add(editorEditWait)
	reply, rpcErr := callConnectedEditorTool(ctx, relay, workspaceID, userID, "video_edit", args)
	if rpcErr != nil || !editorEditAsksForReview(args) || !time.Now().Before(deadline) {
		return reply, rpcErr
	}
	result := editorReplyResult(reply)
	if result == nil || result["status"] == "stopped" {
		return reply, nil
	}
	answer, rpcErr := waitForEditorJob(ctx, relay, workspaceID, userID, "review_inspect", editorAgentTargetOf(args), time.Until(deadline))
	if rpcErr != nil {
		return reply, nil
	}
	review, _ := answer.(map[string]any)
	result["review"] = editorReplyResult(review)
	replaceEditorReplyResult(reply, result)
	return reply, nil
}

func replaceEditorReplyResult(reply, result map[string]any) {
	structured, _ := reply["structuredContent"].(map[string]any)
	request, _ := structured["request"].(editorAgentReply)
	request.Result, _ = json.Marshal(result)
	structured["request"] = request
}

func editorEditAsksForReview(args map[string]any) bool {
	actions, _ := args["actions"].([]any)
	return slices.ContainsFunc(actions, func(raw any) bool {
		action, _ := raw.(map[string]any)
		return action["kind"] == "review.request"
	})
}

// editorAgentTargetOf keeps which editor a call is about, for a follow-up call.
func editorAgentTargetOf(args map[string]any) map[string]any {
	target := map[string]any{}
	for _, field := range []string{"workspace_id", "session_id", "project_id"} {
		if value, ok := args[field]; ok {
			target[field] = value
		}
	}
	return target
}

// editorReplyResult is what the browser answered, or nil while it has not finished.
func editorReplyResult(reply map[string]any) map[string]any {
	structured, _ := reply["structuredContent"].(map[string]any)
	request, _ := structured["request"].(editorAgentReply)
	var result map[string]any
	if request.Status != "completed" || json.Unmarshal(request.Result, &result) != nil {
		return nil
	}
	return result
}

func listEditorAgentSessions(ctx context.Context, relay *editoragent.Relay, workspaceID, userID string) (any, *mcpError) {
	sessions, err := relay.List(ctx, workspaceID)
	if err != nil {
		return nil, &mcpError{Code: -32603, Message: "could not list editor sessions"}
	}
	mine := make([]editoragent.Session, 0, len(sessions))
	for _, session := range sessions {
		if session.UserID == userID {
			mine = append(mine, session)
		}
	}
	return editorAgentToolResult(map[string]any{
		"sessions": mine,
		"note":     "A session is listed while its browser tab is open and polling. Use project_open to switch the tab to another project.",
	}), nil
}

func handleEditorWorkRequest(ctx context.Context, relay *editoragent.Relay, workspaceID, userID, operation string, args map[string]any) (any, *mcpError) {
	requestID, _ := args["request_id"].(string)
	var (
		request *editoragent.Request
		err     error
	)
	if operation == "editor_work_cancel" {
		request, err = relay.Cancel(ctx, requestID, workspaceID, userID)
	} else {
		// Waiting here saves the agent a round of polling.
		wait := 12 * time.Second
		if seconds, ok := args["wait_seconds"].(float64); ok {
			wait = time.Duration(seconds) * time.Second
		}
		request, err = relay.Wait(ctx, requestID, workspaceID, userID, wait)
	}
	if err != nil {
		return nil, editorAgentMCPError(err)
	}
	return editorAgentRequestResult(request), nil
}

// waitForEditorJob repeats a call while the browser's job behind it runs, for at most the given time.
// When the browser itself holds the call open (long-poll), the next slice starts immediately with
// no multi-second dead sleep between rounds.
func waitForEditorJob(ctx context.Context, relay *editoragent.Relay, workspaceID, userID, operation string, args map[string]any, wait time.Duration) (any, *mcpError) {
	deadline := time.Now().Add(wait)
	for {
		remaining := time.Until(deadline)
		callArgs := args
		if (operation == "export_status" || operation == "review_inspect") && remaining > 0 {
			slice := min(remaining, editorJobLongPollSlice)
			callArgs = make(map[string]any, len(args)+1)
			for key, value := range args {
				callArgs[key] = value
			}
			callArgs["wait_ms"] = int(slice / time.Millisecond)
		}
		started := time.Now()
		reply, rpcErr := callConnectedEditorTool(ctx, relay, workspaceID, userID, operation, callArgs)
		if rpcErr != nil || !editorJobRunning(reply) {
			return reply, rpcErr
		}
		remaining = time.Until(deadline)
		if remaining <= 0 {
			return reply, rpcErr
		}
		// If the browser already long-polled, avoid sleeping seconds before the next check.
		pause := min(remaining, editorJobPollInterval)
		if time.Since(started) >= editorJobPollInterval {
			pause = min(remaining, 25*time.Millisecond)
		}
		select {
		case <-ctx.Done():
			return reply, nil
		case <-time.After(pause):
		}
	}
}

// editorReviewWaiting is what review_inspect reports while the person has not answered yet.
const editorReviewWaiting = "waiting"

func editorJobRunning(reply map[string]any) bool {
	status := editorReplyResult(reply)["status"]
	return status == "running" || status == editorReviewWaiting
}

func editorAgentEditOperation(operation string) bool {
	switch operation {
	case "video_edit", "image_edit", "editor_reveal", "project_create", "project_open", "media_analyze", "media_analysis_cancel", "scene_analyze", "scene_analysis_cancel", "export_start", "export_cancel", "editor_history_undo", "editor_history_redo", "editor_work_cancel", "library_apply", "library_save", "style_preview", "preferences_set", "preferences_remove", "style_save", "style_archive":
		return true
	default:
		return false
	}
}

func editorAgentProjectOperation(operation string) bool {
	switch operation {
	case "export_status", "export_preflight", "preview_render", "preview_storyboard", "preview_audio":
		return true
	case "project_create", "project_open":
		// They name the project to create or open, not the one the tab shows.
		return false
	default:
		return editorAgentEditOperation(operation)
	}
}

func editorAgentKindCompatible(operation, kind string) bool {
	switch operation {
	case "video_edit", "timeline_inspect", "item_inspect", "transcript_inspect", "review_inspect", "media_library", "media_analyze", "media_analysis_status", "media_analysis_cancel", "media_search", "media_inspect", "media_frame", "media_storyboard", "audio_analyze", "media_overview", "media_parts", "scene_analyze", "scene_analysis_status", "scene_analysis_cancel", "scene_search", "scene_inspect", "preview_storyboard", "preview_audio", "export_preflight":
		return kind == "video"
	case "image_edit", "image_inspect":
		return kind == "image"
	default:
		return true
	}
}

func validateConnectedEditorSession(ctx context.Context, relay *editoragent.Relay, workspaceID, userID, operation string, args map[string]any) (*editoragent.Session, *mcpError) {
	sessionID, _ := args["session_id"].(string)
	session, err := relay.ActiveSession(ctx, sessionID, workspaceID)
	if err != nil || session.UserID != userID {
		return nil, &mcpError{Code: -32602, Message: "editor session unavailable to this user"}
	}
	if !editorAgentKindCompatible(operation, session.EditorKind) {
		return nil, &mcpError{Code: -32602, Message: "editor kind does not match the operation"}
	}
	projectID, _ := args["project_id"].(string)
	if !editorAgentNamesOtherProject(operation) && (editorAgentProjectOperation(operation) || projectID != "") && projectID != session.ProjectID {
		return nil, &mcpError{Code: -32602, Message: "project_id does not match the connected editor"}
	}
	return session, nil
}

func callConnectedEditorTool(ctx context.Context, relay *editoragent.Relay, workspaceID, userID, operation string, args map[string]any) (map[string]any, *mcpError) {
	session, rpcErr := validateConnectedEditorSession(ctx, relay, workspaceID, userID, operation, args)
	if rpcErr != nil {
		return nil, rpcErr
	}
	requestKey, _ := args["request_id"].(string)
	if requestKey == "" {
		requestKey = uuid.NewString()
	}
	arguments, err := json.Marshal(args)
	if err != nil {
		return nil, &mcpError{Code: -32602, Message: "invalid editor arguments"}
	}
	request, err := relay.Enqueue(ctx, session, userID, requestKey, operation, arguments)
	if err != nil {
		return nil, editorAgentMCPError(err)
	}
	if request.Status == "queued" || request.Status == "leased" || request.Status == "cancel_requested" {
		wait := editorRequestWait
		if operation == "video_edit" {
			wait = editorEditWait
		}
		request, err = waitOrCancelEditorRequest(ctx, relay, request.ID, workspaceID, userID, wait)
		if err != nil {
			return nil, editorAgentMCPError(err)
		}
	}
	return editorAgentRequestResult(request), nil
}

func waitOrCancelEditorRequest(ctx context.Context, relay *editoragent.Relay, requestID, workspaceID, userID string, wait time.Duration) (*editoragent.Request, error) {
	request, err := relay.Wait(ctx, requestID, workspaceID, userID, wait)
	if err != nil && (errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded)) {
		cancelCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		_, _ = relay.Cancel(cancelCtx, requestID, workspaceID, userID)
		cancel()
	}
	return request, err
}

// editorAgentReply is what an MCP client reads of a relay request. The caller
// already has its arguments and ids, so repeating them would only cost tokens.
// The stored request keeps every field for retries and audits.
type editorAgentReply struct {
	ID     string          `json:"id"`
	Status string          `json:"status"`
	Result json.RawMessage `json:"result,omitempty"`
	Error  json.RawMessage `json:"error,omitempty"`
	// Some clients show the model only this structured reply, so the hint cannot be plain text.
	NextStep string `json:"next_step,omitempty"`
}

func (r editorAgentReply) pending() bool {
	return r.Status == "queued" || r.Status == "leased" || r.Status == "cancel_requested"
}

// editorAgentReplyField drops the empty object the relay stores for an unset field.
func editorAgentReplyField(value json.RawMessage) json.RawMessage {
	if trimmed := strings.TrimSpace(string(value)); trimmed == "" || trimmed == "{}" || trimmed == "null" {
		return nil
	}
	return value
}

func validEditorPreviewAudio(mimeType string, bytes []byte) bool {
	if len(bytes) > 1024*1024 {
		return false
	}
	switch mimeType {
	case "audio/wav":
		return len(bytes) >= 44 && string(bytes[:4]) == "RIFF" && string(bytes[8:12]) == "WAVE"
	case "audio/aac":
		return len(bytes) >= 7 && bytes[0] == 0xff && (bytes[1]&0xf0) == 0xf0
	case "audio/mpeg":
		return len(bytes) >= 4 && ((bytes[0] == 0xff && (bytes[1]&0xe0) == 0xe0) || string(bytes[:3]) == "ID3")
	default:
		return false
	}
}

// editorAgentRequestResult wraps a relay request for an MCP client and moves
// its image or audio evidence into content blocks.
func editorAgentRequestResult(request *editoragent.Request) map[string]any {
	reply := editorAgentReply{
		ID: request.ID, Status: request.Status,
		Result: editorAgentReplyField(request.Result), Error: editorAgentReplyField(request.Error),
	}
	if reply.pending() {
		reply.NextStep = fmt.Sprintf("The editor is still working. For the result, call editor_job_status, through query_operation, with {\"request_id\": %q, \"wait_seconds\": 50}.", reply.ID)
		return editorAgentToolResult(map[string]any{"request": reply})
	}
	content := []mcpContent{}
	var result map[string]any
	if request.Status == "completed" && json.Unmarshal(request.Result, &result) == nil {
		if encoded, ok := result["image_base64"].(string); ok {
			delete(result, "image_base64")
			bytes, err := base64.StdEncoding.DecodeString(encoded)
			if err == nil && len(bytes) <= 768*1024 && http.DetectContentType(bytes) == "image/jpeg" {
				content = append(content, mcpContent{Type: "image", Data: encoded, MimeType: "image/jpeg"})
			} else {
				result["image_error"] = "preview image could not be validated"
			}
		}
		if encoded, ok := result["audio_base64"].(string); ok {
			delete(result, "audio_base64")
			mimeType, _ := result["mime_type"].(string)
			if mimeType == "" {
				mimeType = "audio/wav"
			}
			bytes, err := base64.StdEncoding.DecodeString(encoded)
			if err == nil && validEditorPreviewAudio(mimeType, bytes) {
				content = append(content, mcpContent{Type: "audio", Data: encoded, MimeType: mimeType})
			} else {
				result["audio_error"] = "preview audio could not be validated"
			}
		}
		reply.Result, _ = json.Marshal(result)
	}
	wrapped := editorAgentToolResult(map[string]any{"request": reply})
	wrapped["content"] = append(wrapped["content"].([]mcpContent), content...)
	return wrapped
}

func editorAgentToolResult(output map[string]any) map[string]any {
	return map[string]any{
		"content":           []mcpContent{{Type: "text", Text: "Editor operation result is in structuredContent."}},
		"structuredContent": output,
	}
}

func editorAgentMCPError(err error) *mcpError {
	switch {
	case errors.Is(err, editoragent.ErrRequestConflict):
		return &mcpError{Code: -32602, Message: "request_id was already used with different arguments"}
	case errors.Is(err, editoragent.ErrRequestUnavailable), errors.Is(err, editoragent.ErrSessionUnavailable):
		return &mcpError{Code: -32602, Message: "editor request or session unavailable"}
	default:
		return &mcpError{Code: -32603, Message: fmt.Sprintf("editor relay failed: %s", strings.TrimSpace(err.Error()))}
	}
}
