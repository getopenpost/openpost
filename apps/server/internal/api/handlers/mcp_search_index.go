package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"sort"
	"strings"
	"time"
	"unicode"

	"github.com/openpost/backend/internal/services/editoragent"
)

const (
	mcpSearchSchemaTopN = 3
	// Stay comfortably below ~2,500 tokens (~10,000 bytes) per search response.
	mcpSearchMaxBytes = 8800
	// Large output schemas are omitted from tools/list and kept in search.
	mcpListedOutputSchemaMaxBytes = 500
	// Live editor_commands lookup timeout inside search_operations (exceeds relay safetyRecheck of 5s).
	mcpSearchLiveCommandsTimeout = 8 * time.Second
)

// mcpVideoCommandInfo describes a Video Editor command discoverable through
// search_operations and invoked through video_edit.
type mcpVideoCommandInfo struct {
	ID          string
	Label       string
	Description string
	Exclusive   bool
	ArgsSchema  map[string]any
	Keywords    string
	Live        bool
}

// mcpStaticVideoCommands indexes the Video Editor's registered commands and
// actions so search_operations can find them even before an editor tab opens.
// When a Video Editor is open, live commands from editor_commands override and
// extend this list with their full JSON Schemas.
var mcpStaticVideoCommands = []mcpVideoCommandInfo{
	{ID: "timeline.assemble", Label: "Assemble edit from clips", Description: "Build a whole edit from an ordered list of clips, timers, text, transitions, markers, and music in one batch.", Keywords: "build montage rough cut sequence clips segments music assemble"},
	{ID: "timeline.place", Label: "Place clips at exact times", Description: "Place 1 to 400 clips at exact timeline times, tracks, and source ranges in one undo step with batch validation.", Keywords: "place clips bulk exact cuts tracks timeline overlap stack insert"},
	{ID: "timeline.check", Label: "Check video timeline", Description: "Read-only quality check for gaps, short clips, overlapping or unreadable text, safe-area issues, mid-word cuts, overlapping speech, silences, volume jumps, caption drift, past-source clips, missing media, upscaling, and black edges.", Keywords: "check audit lint verify gaps short clips text safe area audio volume captions black frames"},
	{ID: "export.mapTime", Label: "Map time from older export", Description: "Translate review timestamps or ranges from an older finished export onto the current timeline (or report removed).", Keywords: "export map time older review notes timestamp timecode translate"},
	{ID: "clip.split", Label: "Split clip", Description: "Cut or split a timeline clip in half at a sequence frame.", Keywords: "cut slice razor blade divide split clip"},
	{ID: "clip.trim_start", Label: "Trim clip start", Description: "Trim or shorten the beginning of a clip to a sequence frame.", Keywords: "cut trim shorten head in point start clip"},
	{ID: "clip.trim_end", Label: "Trim clip end", Description: "Trim or shorten the end of a clip to a sequence frame.", Keywords: "cut trim shorten tail out point end clip"},
	{ID: "clip.move", Label: "Move clip", Description: "Move a clip to another sequence frame or track.", Keywords: "move reposition slide shift clip track"},
	{ID: "clip.remove", Label: "Lift remove clip", Description: "Remove a clip while leaving a gap on the timeline.", Keywords: "delete remove lift cut clip"},
	{ID: "clip.ripple_remove", Label: "Ripple delete clip", Description: "Remove a clip and close the gap by shifting later items.", Keywords: "delete remove ripple cut close gap clip"},
	{ID: "clip.duplicate", Label: "Duplicate clip", Description: "Duplicate a clip after itself or on a track above.", Keywords: "copy clone duplicate clip"},
	{ID: "clip.speed", Label: "Change clip speed", Description: "Change playback speed rate (slow motion or speed up).", Keywords: "speed rate slow fast timelapse clip"},
	{ID: "clips.syncBySound", Label: "Sync by sound", Description: "Line up timeline clips of the same moment by their sound: several cameras, a phone and a separate recorder.", Exclusive: true, Keywords: "sync synchronize align line up sound audio multicam cameras recorder microphone external double system"},
	{ID: "media.addSynced", Label: "Add media synced by sound", Description: "Compare the sound of media files and add the ones that match to the timeline already lined up.", Exclusive: true, Keywords: "sync synchronize align sound audio multicam cameras recorder add insert"},
	{ID: "media.syncBySound", Label: "Find sync offsets", Description: "Find where recordings of the same moment line up by their sound, without changing the timeline.", Exclusive: true, Keywords: "sync synchronize align offset sound audio drift compare"},
	{ID: "multicam.create", Label: "Make multicam", Description: "Turn 2 to 9 recordings of the same moment into one camera group with one continuous sound, matched by sound.", Exclusive: true, Keywords: "multicam multi camera angles cameras podcast concert interview event group"},
	{ID: "multicam.setAngles", Label: "Set camera cuts", Description: "Set every camera cut of a multicam group from one list, in one undo step.", Keywords: "multicam camera angle cut switch edit list"},
	{ID: "multicam.autoSwitch", Label: "Auto cut cameras", Description: "Choose multicam cuts automatically by who is speaking, a steady interval or the beat.", Exclusive: true, Keywords: "multicam camera auto switch speaker podcast interval beats"},
	{ID: "multicam.switch", Label: "Switch camera angle", Description: "Change one multicam shot to another camera, with or without a new cut.", Keywords: "multicam camera angle switch change"},
	{ID: "multicam.setSound", Label: "Choose multicam sound", Description: "Play another recording as the sound of a multicam group.", Keywords: "multicam sound audio microphone recorder"},
	{ID: "multicam.flatten", Label: "Separate from multicam", Description: "Turn a multicam group into ordinary clips.", Keywords: "multicam flatten separate ordinary clips"},
	{ID: "audio.nudge", Label: "Nudge sound", Description: "Move the sound of audio clips by milliseconds, finer than one frame.", Keywords: "nudge delay offset lip sync milliseconds audio earlier later"},
	{ID: "gap.close", Label: "Close timeline gap", Description: "Close an empty gap between clips on a track.", Keywords: "gap ripple close remove space"},
	{ID: "cuts.snapToKeyframes", Label: "Snap cuts to keyframes", Description: "Align clip cuts to source keyframes for instant packet-copy export.", Keywords: "cut keyframe snap instant export"},
	{ID: "media.insert", Label: "Insert media on timeline", Description: "Place an imported project media asset onto the timeline at a frame.", Keywords: "add insert place media clip video audio image"},
	{ID: "media.listFolder", Label: "List connected video folder", Description: "List media files and subfolders in the user's connected local folder.", Exclusive: true, Keywords: "folder files directory list local disk"},
	{ID: "media.importFolder", Label: "Import from connected folder", Description: "Import media files or subfolders from the connected local folder into the project.", Exclusive: true, Keywords: "folder import files add local"},
	{ID: "media.organizeFolder", Label: "Organize connected folder", Description: "Move or rename media files inside the connected local folder without overwriting.", Exclusive: true, Keywords: "folder organize organise rename move sort files"},
	{ID: "media.importWorkspace", Label: "Import Workspace media", Description: "Import a Workspace Media asset into the open Video Project.", Exclusive: true, Keywords: "import workspace media library add"},
	{ID: "color.lut", Label: "Apply color LUT", Description: "Apply a 3D color LUT (.cube) look to video clips.", Exclusive: true, Keywords: "color colour lut grade grading look cinematic filter"},
	{ID: "color.adjust", Label: "Adjust color grading", Description: "Adjust exposure, contrast, saturation, temperature, highlights, shadows, and vibrance.", Keywords: "color colour grade grading exposure contrast saturation brightness temperature tint"},
	{ID: "color.look", Label: "Apply color look preset", Description: "Apply a built-in color look preset to video clips.", Keywords: "color colour look preset filter grade grading"},
	{ID: "effect.add", Label: "Add GPU effect", Description: "Add a GPU visual effect (brightness, contrast, saturation, blur, hue-shift, sepia, grayscale, invert).", Keywords: "effect filter blur brightness contrast saturation gpu"},
	{ID: "effect.set", Label: "Update GPU effect", Description: "Change parameters or enabled state of an existing GPU effect.", Keywords: "effect param update adjust"},
	{ID: "effect.remove", Label: "Remove GPU effect", Description: "Remove a GPU effect from a clip.", Keywords: "effect delete remove"},
	{ID: "transition.add", Label: "Add transition", Description: "Add a crossfade or fade-black transition between two adjacent clips.", Keywords: "transition crossfade dissolve fade"},
	{ID: "text.add", Label: "Add text overlay", Description: "Add a text layer or title to the timeline at a frame.", Keywords: "text title heading overlay add"},
	{ID: "text.set", Label: "Edit text content", Description: "Replace text copy on an existing text clip while preserving style.", Keywords: "text copy edit change words"},
	{ID: "text.style", Label: "Style text", Description: "Change font family, color, size, or alignment on a text clip.", Keywords: "text font color size align style typography"},
	{ID: "shape.add", Label: "Add shape", Description: "Add a rectangle, circle, triangle, ellipse, star, polygon, or heart overlay.", Keywords: "shape rectangle circle overlay add"},
	{ID: "background.add", Label: "Add background", Description: "Add a solid or styled background clip to the timeline.", Keywords: "background backdrop color add"},
	{ID: "item.transform", Label: "Transform clip", Description: "Set position (x, y), width, height, rotation, or opacity on a timeline item.", Keywords: "transform position move scale resize rotate opacity zoom"},
	{ID: "item.crop", Label: "Crop clip", Description: "Crop edges or reframe a video or image clip.", Keywords: "crop reframe frame zoom vertical"},
	{ID: "keyframes.add", Label: "Add keyframe", Description: "Add an animation keyframe at an item-relative frame.", Keywords: "keyframe animate animation motion add"},
	{ID: "keyframes.remove", Label: "Remove keyframe", Description: "Delete an animation keyframe from a clip.", Keywords: "keyframe delete remove"},
	{ID: "keyframes.move", Label: "Move keyframe", Description: "Move keyframes in time on a clip.", Keywords: "keyframe move shift timing"},
	{ID: "keyframes.scale", Label: "Scale keyframe timing", Description: "Stretch or compress keyframe spacing.", Keywords: "keyframe scale timing stretch"},
	{ID: "keyframes.setEasing", Label: "Set keyframe easing", Description: "Set easing curve (smooth, overshoot, gentle-spring, linear, etc.) on keyframes.", Keywords: "keyframe easing curve smooth spring animation"},
	{ID: "motion.applyPreset", Label: "Apply motion preset", Description: "Apply a saved or built-in motion animation preset to clips.", Keywords: "motion preset animate zoom pan slide"},
	{ID: "speech.transcribe", Label: "Transcribe clip speech", Description: "Transcribe spoken words on selected timeline clips.", Exclusive: true, Keywords: "speech transcribe transcript voice words captions"},
	{ID: "speech.suggestCleanup", Label: "Suggest speech cleanup", Description: "Find filler words, long pauses, and repeated words for cleanup.", Keywords: "speech filler pause repeat cleanup suggest"},
	{ID: "speech.cleanup", Label: "Apply speech cleanup", Description: "Cut chosen filler, pause, and repeat candidates from timeline clips.", Keywords: "speech cleanup cut filler pause repeat remove"},
	{ID: "speech.removeWords", Label: "Remove spoken words", Description: "Cut specific transcript word IDs from clips.", Keywords: "speech transcript remove cut words delete"},
	{ID: "speech.removeFillers", Label: "Remove filler words", Description: "Automatically cut filler words (um, uh, like) from spoken clips.", Exclusive: true, Keywords: "speech filler um uh remove cut"},
	{ID: "speech.shortenPauses", Label: "Shorten silences and pauses", Description: "Shorten or cut dead-air silences between spoken words.", Exclusive: true, Keywords: "speech pause silence dead air shorten cut"},
	{ID: "speech.removeRepeats", Label: "Remove repeated takes", Description: "Cut repeated words or false starts from spoken clips.", Exclusive: true, Keywords: "speech repeat retake false start remove cut"},
	{ID: "captions.enable", Label: "Enable captions", Description: "Generate synced captions from clip transcripts.", Exclusive: true, Keywords: "caption captions subtitle subtitles generate enable add"},
	{ID: "captions.style", Label: "Style captions", Description: "Style captions with presets such as tiktok and karaoke word highlighting.", Keywords: "caption captions subtitle style karaoke tiktok preset"},
	{ID: "captions.import_srt", Label: "Import SRT captions", Description: "Import an SRT subtitle track onto the timeline.", Keywords: "caption subtitle srt import add"},
	{ID: "caption.set", Label: "Edit caption cue", Description: "Correct the text of one caption cue.", Keywords: "caption subtitle cue fix edit text"},
	{ID: "audio.enhanceVoice", Label: "Enhance voice audio", Description: "Clean up and clarify spoken voice audio on clips.", Keywords: "audio voice enhance sound clarity"},
	{ID: "audio.eq", Label: "Adjust audio EQ", Description: "Adjust equalizer bands on clip audio.", Keywords: "audio eq equalizer sound tone"},
	{ID: "audio.ducking", Label: "Configure audio ducking", Description: "Automatically lower music volume while someone speaks.", Keywords: "audio ducking music voice volume"},
	{ID: "audio.noiseReduction", Label: "Reduce background noise", Description: "Reduce hiss, hum, and room noise on clip audio.", Keywords: "audio noise reduction denoise clean sound"},
	{ID: "audio.gain", Label: "Set audio gain", Description: "Adjust clip volume/gain level (0 to 1).", Keywords: "audio volume gain loudness level"},
	{ID: "audio.fade", Label: "Set audio fades", Description: "Set fade-in and fade-out durations on clip audio.", Keywords: "audio fade in out sound"},
	{ID: "visual.fade", Label: "Set visual fades", Description: "Set visual fade-in and fade-out durations on a clip.", Keywords: "visual fade opacity in out"},
	{ID: "timer.add", Label: "Add countdown timer", Description: "Add an on-screen workout or countdown timer overlay.", Keywords: "timer countdown clock stopwatch overlay workout"},
	{ID: "timer.set", Label: "Update timer", Description: "Update duration, style, or label of an existing timer overlay.", Keywords: "timer countdown clock edit update"},
	{ID: "template.place", Label: "Place template", Description: "Insert a reusable template sequence with filled field values.", Keywords: "template composition place insert fields"},
	{ID: "template.setFields", Label: "Set template fields", Description: "Update text or media fields on a placed template.", Keywords: "template fields edit text"},
	{ID: "sequence.create", Label: "Create sequence", Description: "Create a new timeline sequence in the open Video Project.", Exclusive: true, Keywords: "sequence timeline create new version"},
	{ID: "sequence.switch", Label: "Switch active sequence", Description: "Switch the Video Editor to another sequence.", Exclusive: true, Keywords: "sequence timeline switch open"},
	{ID: "sequence.open", Label: "Open sequence", Description: "Open a sequence in the timeline.", Exclusive: true, Keywords: "sequence timeline open"},
	{ID: "sequence.rename", Label: "Rename sequence", Description: "Rename a sequence in the Video Project.", Keywords: "sequence rename"},
	{ID: "sequence.duplicate", Label: "Duplicate sequence", Description: "Duplicate an existing sequence as a new version.", Keywords: "sequence copy clone duplicate"},
	{ID: "project.rename", Label: "Rename video project", Description: "Rename the open Video Project.", Keywords: "project rename title"},
	{ID: "project.canvas", Label: "Resize video canvas", Description: "Change the open project's canvas width and height (for example 1080x1920 vertical).", Keywords: "project canvas resize aspect ratio vertical 1080x1920 resolution"},
	{ID: "track.add", Label: "Add track", Description: "Add a new video or audio track to the timeline.", Keywords: "track video audio add"},
	{ID: "track.rename", Label: "Rename track", Description: "Rename a timeline track.", Keywords: "track rename"},
	{ID: "track.set", Label: "Set track state", Description: "Mute, solo, hide, or lock a timeline track.", Keywords: "track mute solo lock hide visible"},
	{ID: "track.target", Label: "Target track", Description: "Set the default placement target track.", Keywords: "track target placement"},
	{ID: "range.set", Label: "Set In and Out range", Description: "Set timeline In and Out range markers.", Keywords: "range in out mark selection"},
	{ID: "marker.add", Label: "Add marker", Description: "Add a timeline marker at a frame.", Keywords: "marker bookmark chapter add"},
	{ID: "marker.set", Label: "Update marker", Description: "Create or update a labeled timeline marker.", Keywords: "marker bookmark label edit"},
	{ID: "marker.delete", Label: "Delete marker", Description: "Delete a timeline marker.", Keywords: "marker delete remove"},
}

// mcpOperationKeywords enriches canonical operations with common user terms
// that may not appear verbatim in their concise descriptions.
var mcpOperationKeywords = map[string]string{
	mcpToolSuggestSlot:       "slot slots best time posting schedule free next available",
	mcpToolPostMetrics:       "analytics stats performance views reactions impressions reach engagement metric",
	mcpToolLinkReport:        "click clicks analytics stats tracked short link report traffic",
	mcpToolLinkCreate:        "shorten url short link tracked utm create",
	mcpToolLinkUpdate:        "pause archive resume edit destination tracked short link",
	mcpToolLookupMentions:    "mention tag handle person company bluesky mastodon linkedin discord",
	mcpToolRetryFailed:       "retry resend failed post destination variant",
	mcpToolRetryOne:          "retry resend one failed variant destination",
	mcpToolCancelPub:         "cancel unschedule stop scheduled post",
	mcpToolInboxState:        "flag follow follow_up archive unread read inbox message triage",
	mcpToolInboxAction:       "reply respond dm direct message comment mention review hide delete like inbox",
	mcpToolInboxList:         "inbox messages comments mentions reviews unread dm",
	mcpToolInboxGet:          "inbox message detail parent thread replies",
	mcpToolCreateScratchpad:  "idea note inspiration jot save scratchpad",
	mcpToolDraftScratchpad:   "turn scratchpad idea note into post draft",
	mcpToolUpdateMedia:       "alt text favorite media image metadata",
	mcpToolUploadURL:         "import fetch upload media image video from url link",
	"export_start":           "export render download mp4 webm mov png jpeg webp video image",
	"editor_job_status":      "export status progress eta work request status",
	"editor_job_cancel":      "cancel abort stop export work request",
	"editor_history":         "undo redo revert rollback last edit history",
	"editor_history_inspect": "history can undo redo latest edit",
	"image_inspect":          "inspect image layers pages canvas design",
	"image_edit":             "edit image layer page text shape crop grade resize opacity transform",
}

// mcpSearchSynonyms maps stemmed common words to related stemmed OpenPost terms.
var mcpSearchSynonyms = map[string][]string{
	"cut":         {"split", "trim", "clip", "remov"},
	"trim":        {"trim", "split", "cut", "clip", "shorten"},
	"split":       {"split", "cut", "trim", "clip"},
	"slice":       {"split", "cut", "trim", "clip"},
	"shorten":     {"trim", "shorten", "tracked", "link"},
	"schedule":    {"schedule", "slot", "calendar", "post", "plan"},
	"slot":        {"slot", "suggest", "schedule"},
	"time":        {"slot", "schedule", "suggest"},
	"free":        {"slot", "suggest"},
	"plan":        {"plan", "week", "scratchpad", "content", "schedule", "slot"},
	"calendar":    {"calendar", "schedule", "week", "slot", "post"},
	"queue":       {"schedule", "publish", "post", "job"},
	"lut":         {"lut", "color", "look", "grade"},
	"color":       {"color", "lut", "grade", "look"},
	"colour":      {"color", "lut", "grade", "look"},
	"grade":       {"color", "grade", "lut", "look"},
	"caption":     {"caption", "subtitle", "transcript", "speech", "srt"},
	"subtitle":    {"caption", "srt", "transcript"},
	"transcribe":  {"transcribe", "transcript", "speech", "media_analysis"},
	"transcript":  {"transcript", "transcribe", "speech", "word"},
	"filler":      {"filler", "speech", "cleanup"},
	"silence":     {"pause", "silence", "audio", "speech"},
	"audio":       {"audio", "voice", "sound", "gain", "fade", "eq", "ducking", "preview_audio", "mix"},
	"sound":       {"audio", "voice", "gain", "fade", "noise", "preview_audio"},
	"listen":      {"preview_audio", "audio_analyze", "audio"},
	"loudness":    {"audio_analyze", "preview_audio", "mix", "loudness", "volume"},
	"lufs":        {"audio_analyze", "preview_audio", "mix", "loudness"},
	"mix":         {"preview_audio", "audio", "loudness", "ducking"},
	"volume":      {"gain", "audio", "ducking", "loudness"},
	"music":       {"audio", "ducking", "assemble", "tempo", "bpm", "beat"},
	"beat":        {"bpm", "tempo", "audio", "beat"},
	"tempo":       {"bpm", "audio", "beat"},
	"overview":    {"media_overview", "media_library", "folder"},
	"moments":     {"media_overview", "media_parts", "media_storyboard"},
	"highlight":   {"media_overview", "media_parts", "media_storyboard"},
	"assemble":    {"assemble", "timeline", "sequence", "segment"},
	"montage":     {"assemble", "timeline", "media_parts", "media_overview"},
	"analytic":    {"metric", "report", "click", "view", "post"},
	"stat":        {"metric", "report", "click", "view"},
	"performance": {"metric", "report", "view", "engagement"},
	"click":       {"link", "report", "tracked"},
	"shortlink":   {"tracked", "link"},
	"short":       {"tracked", "link"},
	"url":         {"link", "tracked", "upload", "dashboard"},
	"qr":          {"qr", "tracked", "link"},
	"reply":       {"reply", "comment", "inbox", "act", "variant"},
	"respond":     {"reply", "comment", "inbox", "act"},
	"dm":          {"inbox", "message", "reply", "act"},
	"message":     {"inbox", "comment", "mention", "reply", "state"},
	"flag":        {"follow", "follow_up", "state", "inbox", "set_inbox_state"},
	"follow":      {"follow_up", "state", "inbox", "set_inbox_state"},
	"followup":    {"follow_up", "state", "inbox", "set_inbox_state"},
	"triage":      {"inbox", "state", "follow_up"},
	"comment":     {"comment", "inbox", "reply", "hide"},
	"mention":     {"mention", "inbox", "lookup"},
	"tag":         {"mention", "lookup"},
	"review":      {"review", "inbox", "content_week"},
	"idea":        {"scratchpad", "idea", "plan", "writing"},
	"note":        {"scratchpad", "idea", "search"},
	"voice":       {"voice", "writing", "audio", "enhance"},
	"undo":        {"history", "undo"},
	"redo":        {"history", "redo"},
	"revert":      {"history", "undo"},
	"rollback":    {"history", "undo"},
	"export":      {"export", "render", "preflight", "job"},
	"render":      {"preview", "render", "export"},
	"preview":     {"preview", "storyboard", "render", "text_card"},
	"upload":      {"upload", "media", "import"},
	"import":      {"upload", "import", "media", "folder"},
	"photo":       {"media", "image", "upload"},
	"picture":     {"media", "image", "frame"},
	"alt":         {"alt_text", "media", "update_media"},
	"favorite":    {"favorite", "media", "library", "update_media"},
	"style":       {"style", "typography", "font", "palette"},
	"font":        {"style", "text", "typography"},
	"template":    {"library", "template"},
	"preset":      {"library", "motion", "caption", "color"},
	"preference":  {"preference", "rule"},
	"rule":        {"preference"},
	"folder":      {"folder", "listfolder", "importfolder", "organizefolder"},
	"organize":    {"organizefolder", "folder"},
	"organise":    {"organizefolder", "folder"},
	"crop":        {"crop", "reframe", "transform"},
	"resize":      {"resize", "canvas", "transform", "prepare"},
	"animate":     {"keyframe", "motion"},
	"animation":   {"keyframe", "motion"},
	"keyframe":    {"keyframe"},
	"scene":       {"scene", "visual"},
	"workout":     {"media_parts", "timer", "assemble"},
	"publish":     {"publish", "post", "schedule"},
	"unschedule":  {"cancel", "post"},
	"draft":       {"post", "create", "scratchpad"},
	"account":     {"account", "provider"},
	"platform":    {"provider", "account", "capabilit"},
	"retry":       {"retry", "failed", "variant"},
	"resend":      {"retry", "failed", "variant"},
	"failed":      {"retry", "failed", "event", "job"},
}

// mcpOutOfScopeTerms names clearly external domains OpenPost never handles so
// search refuses instead of guessing a misleading mutation.
var mcpOutOfScopeTerms = map[string]bool{
	"appointment": true,
	"backup":      true,
	"bank":        true,
	"database":    true,
	"email":       true,
	"flight":      true,
	"hotel":       true,
	"invoice":     true,
	"kubernetes":  true,
	"payroll":     true,
	"spreadsheet": true,
	"sql":         true,
	"ssh":         true,
}

var mcpSearchFillerWords = map[string]bool{
	"a": true, "about": true, "all": true, "an": true, "and": true, "any": true,
	"are": true, "as": true, "at": true, "be": true, "best": true, "by": true,
	"can": true, "could": true, "direct": true, "do": true, "for": true,
	"from": true, "half": true, "have": true, "how": true, "i": true, "in": true,
	"into": true, "is": true, "it": true, "its": true, "just": true, "last": true,
	"me": true, "my": true, "need": true, "of": true, "on": true, "one": true,
	"openpost": true, "or": true, "out": true, "please": true, "some": true,
	"that": true, "the": true, "their": true, "them": true, "there": true,
	"this": true, "to": true, "up": true, "using": true, "want": true,
	"what": true, "when": true, "where": true, "with": true, "would": true,
}

func mcpHasSibilantES(word string) bool {
	for _, suffix := range []string{"ses", "ches", "shes", "xes"} {
		if strings.HasSuffix(word, suffix) {
			return true
		}
	}
	return false
}

func mcpStemWord(word string) string {
	if len(word) <= 3 || strings.ContainsAny(word, "._") {
		return word
	}
	if strings.HasSuffix(word, "ies") && len(word) > 4 {
		return word[:len(word)-3] + "y"
	}
	if strings.HasSuffix(word, "ing") && len(word) > 5 {
		base := word[:len(word)-3]
		if len(base) >= 2 && base[len(base)-1] == base[len(base)-2] {
			return base[:len(base)-1]
		}
		return base
	}
	if len(word) > 4 && mcpHasSibilantES(word) {
		return word[:len(word)-2]
	}
	if strings.HasSuffix(word, "s") && !strings.HasSuffix(word, "ss") && !strings.HasSuffix(word, "us") {
		return word[:len(word)-1]
	}
	return word
}

func mcpTokenizeText(text string, dropFiller bool) []string {
	parts := strings.FieldsFunc(strings.ToLower(text), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r) && r != '_' && r != '.'
	})
	tokens := make([]string, 0, len(parts)*2)
	seen := map[string]bool{}
	add := func(tok string) {
		if tok == "" || (dropFiller && mcpSearchFillerWords[tok]) {
			return
		}
		if !seen[tok] {
			seen[tok] = true
			tokens = append(tokens, tok)
		}
	}
	for _, part := range parts {
		if dropFiller && mcpSearchFillerWords[part] {
			continue
		}
		add(part)
		stem := mcpStemWord(part)
		add(stem)
		// Also split snake_case / dot.case / camelCase into sub-tokens.
		if strings.ContainsAny(part, "._") {
			for _, sub := range strings.FieldsFunc(part, func(r rune) bool { return r == '_' || r == '.' }) {
				add(sub)
				add(mcpStemWord(sub))
			}
		}
	}
	return tokens
}

func isMCPGroupListQuery(query string) bool {
	cleaned := strings.ToLower(strings.TrimSpace(query))
	cleaned = strings.Trim(cleaned, "?!.")
	switch cleaned {
	case "", "groups", "group", "list groups", "all groups", "tool groups", "available groups",
		"what groups", "what groups are there", "what tool groups are there", "show groups",
		"categories", "list categories", "what categories are there", "what can you do",
		"what tools are there", "what tools do you have":
		return true
	}
	words := mcpSearchTerms(cleaned)
	hasGroup := false
	for _, w := range words {
		if w == "group" || w == "groups" || w == "category" || w == "categories" {
			hasGroup = true
		}
	}
	return hasGroup && len(words) <= 3
}

func mcpGroupListResponse(allowedModes []mcpOperationMode) map[string]any {
	counts := map[mcpToolGroup]int{}
	for _, op := range mcpOperationCatalog() {
		if !mcpOperationModeAllowed(op.Mode, allowedModes) {
			continue
		}
		counts[op.Group]++
	}
	groups := make([]map[string]any, 0, len(mcpToolGroups))
	lines := make([]string, 0, len(mcpToolGroups)+1)
	lines = append(lines, "OpenPost MCP tool groups (pass group to search_operations or ?tools=<group> on /mcp):")
	for _, info := range mcpToolGroups {
		count := counts[info.Name]
		entry := map[string]any{
			"name":        string(info.Name),
			"label":       info.Label,
			"description": info.Description,
			"tool_count":  count,
		}
		suffix := ""
		if info.RequiresOpenEditor {
			entry["requires_open_editor"] = true
			suffix = " [needs open editor]"
		}
		groups = append(groups, entry)
		lines = append(lines, fmt.Sprintf("- %s (%d tools%s): %s", info.Name, count, suffix, info.Description))
	}
	return map[string]any{
		"content": []mcpContent{{Type: "text", Text: strings.Join(lines, "\n")}},
		"structuredContent": map[string]any{
			"operations": []map[string]any{},
			"groups":     groups,
		},
	}
}

func decodeLiveVideoCommands(raw json.RawMessage) []mcpVideoCommandInfo {
	var payload struct {
		Commands []struct {
			ID          string         `json:"id"`
			Label       string         `json:"label"`
			Description string         `json:"description"`
			Exclusive   bool           `json:"exclusive"`
			ArgsSchema  map[string]any `json:"args_schema"`
		} `json:"commands"`
	}
	if json.Unmarshal(raw, &payload) != nil || len(payload.Commands) == 0 {
		return nil
	}
	live := make([]mcpVideoCommandInfo, 0, len(payload.Commands))
	for _, cmd := range payload.Commands {
		if strings.TrimSpace(cmd.ID) == "" {
			continue
		}
		live = append(live, mcpVideoCommandInfo{
			ID:          cmd.ID,
			Label:       cmd.Label,
			Description: cmd.Description,
			Exclusive:   cmd.Exclusive,
			ArgsSchema:  cmd.ArgsSchema,
			Live:        true,
		})
	}
	return live
}

func (h *MCPHandler) fetchLiveVideoCommands(ctx context.Context, userID, workspaceID, sessionID string) []mcpVideoCommandInfo {
	if h == nil || h.db == nil || strings.TrimSpace(userID) == "" {
		return nil
	}
	relay := editoragent.NewRelay(h.db)
	sessions, err := h.openEditorsFor(ctx, relay, userID, "video_edit", workspaceID, sessionID)
	if err != nil || len(sessions) == 0 {
		return nil
	}
	target := newestEditorSession(sessions)
	callCtx, cancel := context.WithTimeout(ctx, mcpSearchLiveCommandsTimeout)
	defer cancel()
	argsBytes, _ := json.Marshal(map[string]any{
		"workspace_id": target.WorkspaceID,
		"session_id":   target.ID,
		"query":        "",
		"offset":       0,
		"limit":        100,
	})
	request, err := relay.Enqueue(callCtx, &target, userID, "search-cmds-"+newUUID(), "editor_commands", argsBytes)
	if err != nil {
		return nil
	}
	if request.Status == "queued" || request.Status == "leased" {
		request, err = relay.Wait(callCtx, request.ID, target.WorkspaceID, userID, mcpSearchLiveCommandsTimeout)
		if err != nil || request == nil {
			return nil
		}
	}
	if request.Status != "completed" {
		return nil
	}
	return decodeLiveVideoCommands(request.Result)
}

func mergedVideoCommands(live []mcpVideoCommandInfo) []mcpVideoCommandInfo {
	if len(live) == 0 {
		return mcpStaticVideoCommands
	}
	byID := make(map[string]mcpVideoCommandInfo, len(mcpStaticVideoCommands)+len(live))
	order := make([]string, 0, len(mcpStaticVideoCommands)+len(live))
	for _, cmd := range mcpStaticVideoCommands {
		byID[cmd.ID] = cmd
		order = append(order, cmd.ID)
	}
	for _, cmd := range live {
		if existing, ok := byID[cmd.ID]; ok {
			if cmd.Description == "" {
				cmd.Description = existing.Description
			}
			cmd.Keywords = existing.Keywords
			byID[cmd.ID] = cmd
		} else {
			byID[cmd.ID] = cmd
			order = append(order, cmd.ID)
		}
	}
	merged := make([]mcpVideoCommandInfo, 0, len(order))
	for _, id := range order {
		merged = append(merged, byID[id])
	}
	return merged
}

func mcpVideoCommandDoc(cmd mcpVideoCommandInfo, includeSchema bool) map[string]any {
	desc := strings.TrimSpace(cmd.Description)
	howTo := fmt.Sprintf("Run via video_edit with actions: [{\"kind\": %q, \"args\": {...}}].", cmd.ID)
	if cmd.Exclusive {
		howTo += " Must be the only action in its batch."
	}
	howTo += " Requires an open Video Editor tab."
	if desc != "" {
		desc = desc + " " + howTo
	} else {
		desc = howTo
	}
	doc := map[string]any{
		"kind":                 "video_command",
		"name":                 cmd.ID,
		"title":                cmd.Label,
		"group":                string(mcpGroupVideo),
		"description":          desc,
		"executionTool":        string(mcpOperationExecute),
		"via_tool":             "video_edit",
		"requires_open_editor": true,
	}
	if cmd.Exclusive {
		doc["exclusive"] = true
	}
	if includeSchema {
		if len(cmd.ArgsSchema) > 0 {
			doc["argsSchema"] = cmd.ArgsSchema
		} else {
			doc["argsSchema"] = map[string]any{
				"type":                 "object",
				"additionalProperties": true,
				"description":          "Arguments for " + cmd.ID + ". Call editor_reference with kind=command while the Video Editor is open for the exact JSON Schema.",
			}
		}
	} else {
		doc["schema_omitted"] = true
	}
	return doc
}

func mcpOperationSearchDoc(operation mcpOperationDefinition, includeInputSchema, includeOutputSchema bool) map[string]any {
	tool := operation.Descriptor
	doc := map[string]any{
		"name":          tool["name"],
		"title":         tool["title"],
		"group":         string(operation.Group),
		"description":   mcpCompactSearchDescription(stringValue(tool["description"])),
		"annotations":   tool["annotations"],
		"executionTool": string(operation.Mode),
	}
	if operation.RequiresEditor {
		doc["requires_open_editor"] = true
	}
	if includeInputSchema {
		doc["inputSchema"] = tool["inputSchema"]
		if includeOutputSchema {
			if out, ok := tool["outputSchema"]; ok && out != nil {
				doc["outputSchema"] = out
			}
		}
	} else {
		doc["schema_omitted"] = true
	}
	return doc
}

func mcpCompactSearchDescription(desc string) string {
	desc = strings.Join(strings.Fields(desc), " ")
	if len(desc) <= 240 {
		return desc
	}
	cutoff := 240
	if idx := strings.LastIndex(desc[:cutoff], ". "); idx > 80 {
		return desc[:idx+1]
	}
	return desc[:cutoff-3] + "..."
}

type mcpSearchableDoc struct {
	order       int
	isCommand   bool
	operation   mcpOperationDefinition
	command     mcpVideoCommandInfo
	nameLower   string
	nameTokens  map[string]bool
	titleTokens map[string]bool
	bodyTokens  map[string]bool
	propTokens  map[string]bool
	allTokens   map[string]bool
	fullText    string
}

func mcpBuildSearchableOp(order int, op mcpOperationDefinition) mcpSearchableDoc {
	name := stringValue(op.Descriptor["name"])
	title := stringValue(op.Descriptor["title"])
	desc := stringValue(op.Descriptor["description"])
	keywords := mcpOperationKeywords[name]
	propNames := mcpSchemaPropertyNames(op.Descriptor["inputSchema"])

	d := mcpSearchableDoc{
		order:       order,
		operation:   op,
		nameLower:   strings.ToLower(name),
		nameTokens:  mcpTokenSet(name),
		titleTokens: mcpTokenSet(title),
		bodyTokens:  mcpTokenSet(desc + " " + string(op.Group) + " " + keywords),
		propTokens:  mcpTokenSet(propNames),
		allTokens:   map[string]bool{},
		fullText:    strings.ToLower(name + " " + title + " " + desc + " " + string(op.Group) + " " + keywords + " " + propNames),
	}
	for _, set := range []map[string]bool{d.nameTokens, d.titleTokens, d.bodyTokens, d.propTokens} {
		for tok := range set {
			d.allTokens[tok] = true
		}
	}
	return d
}

func mcpBuildSearchableCmd(order int, cmd mcpVideoCommandInfo) mcpSearchableDoc {
	propNames := mcpSchemaPropertyNames(cmd.ArgsSchema)
	d := mcpSearchableDoc{
		order:       order,
		isCommand:   true,
		command:     cmd,
		nameLower:   strings.ToLower(cmd.ID),
		nameTokens:  mcpTokenSet(cmd.ID),
		titleTokens: mcpTokenSet(cmd.Label),
		bodyTokens:  mcpTokenSet(cmd.Description + " video " + cmd.Keywords),
		propTokens:  mcpTokenSet(propNames),
		allTokens:   map[string]bool{},
		fullText:    strings.ToLower(cmd.ID + " " + cmd.Label + " " + cmd.Description + " video " + cmd.Keywords + " " + propNames),
	}
	for _, set := range []map[string]bool{d.nameTokens, d.titleTokens, d.bodyTokens, d.propTokens} {
		for tok := range set {
			d.allTokens[tok] = true
		}
	}
	return d
}

func mcpTokenSet(text string) map[string]bool {
	set := map[string]bool{}
	for _, tok := range mcpTokenizeText(text, false) {
		set[tok] = true
	}
	return set
}

func mcpSchemaPropertyNames(raw any) string {
	schema, ok := raw.(map[string]any)
	if !ok {
		return ""
	}
	props, ok := schema["properties"].(map[string]any)
	if !ok {
		return ""
	}
	names := make([]string, 0, len(props))
	for k := range props {
		names = append(names, k)
	}
	return strings.Join(names, " ")
}

type mcpSearchCandidate struct {
	order       int
	score       float64
	matched     int
	isCommand   bool
	operation   mcpOperationDefinition
	command     mcpVideoCommandInfo
	exactTarget bool
}

func mcpSearchQueryRefused(rawQuery string, queryTerms []string) bool {
	// Refuse if any term names a clearly out-of-scope external domain.
	for _, tok := range mcpTokenizeText(rawQuery, false) {
		if mcpOutOfScopeTerms[tok] || mcpOutOfScopeTerms[mcpStemWord(tok)] {
			return true
		}
	}
	// Refuse bare generic action verbs with no OpenPost object (such as "delete").
	if len(queryTerms) == 0 {
		return true
	}
	hasObjectOrIntent := false
	for _, term := range queryTerms {
		if mcpSearchAction(term) == "" && !mcpSearchGenericTerm(term) {
			hasObjectOrIntent = true
			break
		}
		if mcpStandaloneIntentWord(term) {
			hasObjectOrIntent = true
			break
		}
	}
	return !hasObjectOrIntent
}

func mcpQueryRequestsMutation(query string) bool {
	fields := strings.FieldsFunc(query, func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r) && r != '_'
	})
	if len(fields) == 0 {
		return false
	}
	switch mcpSearchAction(fields[0]) {
	case "create", "update", "delete", "reply", "cancel", "hide", "publish", "schedule", "upload":
		return true
	default:
		return false
	}
}

func mcpStandaloneIntentWord(term string) bool {
	switch term {
	case "cut", "trim", "split", "crop", "lut", "grade", "caption", "subtitle",
		"transcribe", "transcript", "undo", "redo", "export", "schedule", "plan",
		"assemble", "slot", "metrics", "analytics", "qr", "scratchpad":
		return true
	default:
		return false
	}
}

type mcpOperationSearchInput struct {
	Query       string `json:"query"`
	Group       string `json:"group"`
	Limit       int    `json:"limit"`
	WorkspaceID string `json:"workspace_id"`
	SessionID   string `json:"session_id"`
}

func parseMCPSearchInput(args map[string]any) (mcpOperationSearchInput, *mcpError) {
	var input mcpOperationSearchInput
	if err := decodeMCPArguments(args, &input); err != nil {
		return input, &mcpError{Code: -32602, Message: "invalid search arguments"}
	}
	input.Query = strings.TrimSpace(input.Query)
	input.Group = strings.ToLower(strings.TrimSpace(input.Group))
	if input.Group != "" && !mcpValidToolGroup(mcpToolGroup(input.Group)) {
		return input, &mcpError{
			Code:    -32602,
			Message: fmt.Sprintf("unknown group %q; valid groups are: %s", input.Group, strings.Join(mcpValidToolGroupNames(), ", ")),
		}
	}
	if input.Limit == 0 {
		input.Limit = 5
	}
	if input.Limit < 1 || input.Limit > 10 {
		return input, &mcpError{Code: -32602, Message: "limit must be between 1 and 10"}
	}
	return input, nil
}

func (h *MCPHandler) buildMCPSearchCorpus(ctx context.Context, userID string, input mcpOperationSearchInput, allowedModes []mcpOperationMode) []mcpSearchableDoc {
	catalog := mcpOperationCatalog()
	corpus := make([]mcpSearchableDoc, 0, len(catalog)+len(mcpStaticVideoCommands))
	for idx, op := range catalog {
		if !mcpOperationModeAllowed(op.Mode, allowedModes) {
			continue
		}
		if input.Group != "" && string(op.Group) != input.Group {
			continue
		}
		corpus = append(corpus, mcpBuildSearchableOp(idx, op))
	}
	if mcpOperationModeAllowed(mcpOperationExecute, allowedModes) && (input.Group == "" || input.Group == string(mcpGroupVideo)) {
		live := h.fetchLiveVideoCommands(ctx, userID, input.WorkspaceID, input.SessionID)
		commands := mergedVideoCommands(live)
		baseOrder := len(catalog)
		for idx, cmd := range commands {
			corpus = append(corpus, mcpBuildSearchableCmd(baseOrder+idx, cmd))
		}
	}
	return corpus
}

func rankMCPSearchCandidates(query string, queryTerms []string, corpus []mcpSearchableDoc) []mcpSearchCandidate {
	docFreq := map[string]int{}
	for _, doc := range corpus {
		for tok := range doc.allTokens {
			docFreq[tok]++
		}
	}
	corpusN := float64(max(len(corpus), 1))
	idf := func(tok string) float64 {
		df := docFreq[tok]
		if df == 0 {
			return 2.5
		}
		return 1.0 + math.Log((corpusN+1.0)/(float64(df)+0.5))
	}

	aliasTarget := mcpJoinedToolAliases[query]
	candidates := make([]mcpSearchCandidate, 0, 16)
	for _, doc := range corpus {
		score, matched, exact := mcpScoreSearchDoc(query, aliasTarget, queryTerms, doc, idf)
		if score > 0 {
			candidates = append(candidates, mcpSearchCandidate{
				order:       doc.order,
				score:       score,
				matched:     matched,
				isCommand:   doc.isCommand,
				operation:   doc.operation,
				command:     doc.command,
				exactTarget: exact,
			})
		}
	}
	sort.SliceStable(candidates, func(i, j int) bool {
		if candidates[i].score == candidates[j].score {
			return candidates[i].order < candidates[j].order
		}
		return candidates[i].score > candidates[j].score
	})
	return candidates
}

func formatMCPSearchResponse(query string, queryTerms []string, candidates []mcpSearchCandidate, limit int) map[string]any {
	strongThreshold := 4.0
	if len(queryTerms) >= 2 {
		strongThreshold = 5.5
	}
	weakOnly := len(candidates) > 0 && candidates[0].score < strongThreshold && !candidates[0].exactTarget
	maxReturn := limit
	if weakOnly && maxReturn > 3 {
		maxReturn = 3
	}
	if len(candidates) > maxReturn {
		candidates = candidates[:maxReturn]
	}

	operations := mcpBuildBoundedSearchResults(candidates)
	groupList := strings.Join(mcpValidToolGroupNames(), ", ")
	structured := map[string]any{
		"operations": operations,
	}
	var message string
	switch {
	case len(operations) == 0:
		message = fmt.Sprintf("No matching OpenPost operations found for %q. Try 2 to 4 plain words or filter by group (%s).", query, groupList)
	case weakOnly:
		note := fmt.Sprintf("Only close matches found for %q; try 2 to 4 plain words or a group filter (%s).", query, groupList)
		structured["note"] = note
		message = note
	default:
		message = fmt.Sprintf("Found %d OpenPost operation(s) for %q.", len(operations), query)
	}
	return map[string]any{
		"content":           []mcpContent{{Type: "text", Text: message}},
		"structuredContent": structured,
	}
}

func mcpEmptySearchResult(message string) map[string]any {
	return map[string]any{
		"content": []mcpContent{{Type: "text", Text: message}},
		"structuredContent": map[string]any{
			"operations": []map[string]any{},
		},
	}
}

func (h *MCPHandler) searchMCPOperations(ctx context.Context, userID string, args map[string]any, allowedModes ...mcpOperationMode) (any, *mcpError) {
	input, rpcErr := parseMCPSearchInput(args)
	if rpcErr != nil {
		return nil, rpcErr
	}
	if input.Group == "" && isMCPGroupListQuery(input.Query) {
		return mcpGroupListResponse(allowedModes), nil
	}
	if input.Query == "" && input.Group != "" {
		return mcpBrowseGroupOperations(mcpToolGroup(input.Group), input.Limit, allowedModes), nil
	}

	query := strings.ToLower(input.Query)
	queryTerms := mcpQueryBaseTerms(query)
	if !mcpOperationModeAllowed(mcpOperationExecute, allowedModes) && mcpQueryRequestsMutation(query) {
		return mcpEmptySearchResult("This connection is read-only (mcp:read) and cannot run state-changing operations."), nil
	}
	if mcpSearchQueryRefused(query, queryTerms) {
		return mcpEmptySearchResult(fmt.Sprintf("No matching OpenPost operations found for %q. Available groups: %s.", input.Query, strings.Join(mcpValidToolGroupNames(), ", "))), nil
	}

	corpus := h.buildMCPSearchCorpus(ctx, userID, input, allowedModes)
	candidates := rankMCPSearchCandidates(query, queryTerms, corpus)
	return formatMCPSearchResponse(input.Query, queryTerms, candidates, input.Limit), nil
}

func mcpQueryBaseTerms(query string) []string {
	parts := strings.FieldsFunc(query, func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r) && r != '_' && r != '.'
	})
	terms := make([]string, 0, len(parts))
	seen := map[string]bool{}
	for _, p := range parts {
		if mcpSearchFillerWords[p] {
			continue
		}
		stem := mcpStemWord(p)
		if stem == "" || mcpSearchFillerWords[stem] {
			continue
		}
		if !seen[stem] {
			seen[stem] = true
			terms = append(terms, stem)
		}
	}
	return terms
}

func mcpScoreSearchDoc(query, aliasTarget string, queryTerms []string, doc mcpSearchableDoc, idf func(string) float64) (float64, int, bool) {
	if query == doc.nameLower {
		return 1000, len(queryTerms), true
	}
	if aliasTarget != "" && doc.nameLower == aliasTarget {
		return 950, len(queryTerms), true
	}

	score := 0.0
	matched := 0
	if len(query) >= 3 && strings.Contains(doc.nameLower, query) {
		score += 40
	}

	for _, term := range queryTerms {
		termScore := mcpScoreTermInDoc(term, doc, idf(term))
		if syns, ok := mcpSearchSynonyms[term]; ok {
			for _, syn := range syns {
				if syn == term {
					continue
				}
				synScore := mcpScoreTermInDoc(syn, doc, idf(syn)) * 0.65
				if synScore > termScore {
					termScore = synScore
				}
			}
		}
		if termScore > 0 {
			matched++
			score += termScore
		}
	}
	if matched == 0 {
		return 0, 0, false
	}
	// Coverage bonus rewards candidates matching more of the query's distinct concepts.
	if len(queryTerms) > 1 {
		coverage := float64(matched) / float64(len(queryTerms))
		score *= 0.6 + 0.8*coverage
	}
	return score, matched, false
}

func mcpScoreTermInDoc(term string, doc mcpSearchableDoc, weight float64) float64 {
	if doc.nameTokens[term] {
		return 6.0 * weight
	}
	if doc.titleTokens[term] {
		return 3.8 * weight
	}
	if doc.bodyTokens[term] {
		return 2.2 * weight
	}
	if doc.propTokens[term] {
		return 1.5 * weight
	}
	// Prefix match for stems like "capabilit" or "remov".
	if len(term) >= 4 {
		for tok := range doc.nameTokens {
			if strings.HasPrefix(tok, term) {
				return 4.5 * weight
			}
		}
		for tok := range doc.titleTokens {
			if strings.HasPrefix(tok, term) {
				return 2.8 * weight
			}
		}
		if strings.Contains(doc.fullText, term) {
			return 1.2 * weight
		}
	}
	return 0
}

func mcpBrowseGroupOperations(group mcpToolGroup, limit int, allowedModes []mcpOperationMode) map[string]any {
	candidates := make([]mcpSearchCandidate, 0, limit)
	for idx, op := range mcpOperationCatalog() {
		if op.Group != group || !mcpOperationModeAllowed(op.Mode, allowedModes) {
			continue
		}
		candidates = append(candidates, mcpSearchCandidate{order: idx, score: 1, operation: op})
		if len(candidates) >= limit {
			break
		}
	}
	operations := mcpBuildBoundedSearchResults(candidates)
	return map[string]any{
		"content": []mcpContent{{Type: "text", Text: fmt.Sprintf("Showing %d operation(s) in group %q.", len(operations), group)}},
		"structuredContent": map[string]any{
			"operations": operations,
		},
	}
}

func mcpSummarizeOversizedSchema(schema map[string]any) map[string]any {
	summary := map[string]any{"type": "object"}
	if req, ok := schema["required"]; ok {
		summary["required"] = req
	}
	props, _ := schema["properties"].(map[string]any)
	compactProps := make(map[string]any, len(props))
	for name, raw := range props {
		propMap, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		entry := map[string]any{}
		if t, ok := propMap["type"]; ok {
			entry["type"] = t
		}
		if d, ok := propMap["description"]; ok {
			entry["description"] = d
		}
		compactProps[name] = entry
	}
	summary["properties"] = compactProps
	return summary
}

func mcpTrimSearchDocsToBudget(docs []map[string]any) {
	sizeOf := func() int {
		raw, _ := json.Marshal(map[string]any{"operations": docs})
		return len(raw)
	}
	for i := len(docs) - 1; i >= 0 && sizeOf() > mcpSearchMaxBytes; i-- {
		delete(docs[i], "outputSchema")
	}
	for i := len(docs) - 1; i >= 1 && sizeOf() > mcpSearchMaxBytes; i-- {
		delete(docs[i], "inputSchema")
		delete(docs[i], "argsSchema")
		docs[i]["schema_omitted"] = true
	}
	if len(docs) > 0 && sizeOf() > mcpSearchMaxBytes {
		if schema, ok := docs[0]["inputSchema"].(map[string]any); ok {
			docs[0]["inputSchema"] = mcpSummarizeOversizedSchema(schema)
			docs[0]["schema_summarized"] = true
		}
	}
}

// mcpBuildBoundedSearchResults includes schemas only for the top few results
// and keeps the serialized search payload under ~2,500 tokens.
func mcpBuildBoundedSearchResults(candidates []mcpSearchCandidate) []map[string]any {
	docs := make([]map[string]any, 0, len(candidates))
	for i, c := range candidates {
		includeSchema := i < mcpSearchSchemaTopN
		includeOutput := i == 0 && c.exactTarget
		if c.isCommand {
			docs = append(docs, mcpVideoCommandDoc(c.command, includeSchema))
			continue
		}
		if includeSchema && !includeOutput {
			if out, ok := c.operation.Descriptor["outputSchema"]; ok && out != nil {
				if raw, err := json.Marshal(out); err == nil && len(raw) <= 1200 {
					includeOutput = true
				}
			}
		}
		docs = append(docs, mcpOperationSearchDoc(c.operation, includeSchema, includeOutput))
	}
	mcpTrimSearchDocsToBudget(docs)
	return docs
}

// mcpListedToolDescriptor prepares a tool descriptor for tools/list, omitting
// large output schemas (kept in search_operations and runtime validation).
func mcpListedToolDescriptor(tool map[string]any) map[string]any {
	cloned := make(map[string]any, len(tool))
	for k, v := range tool {
		cloned[k] = v
	}
	if out, ok := cloned["outputSchema"]; ok && out != nil {
		if raw, err := json.Marshal(out); err == nil && len(raw) > mcpListedOutputSchemaMaxBytes {
			delete(cloned, "outputSchema")
		}
	}
	return cloned
}
