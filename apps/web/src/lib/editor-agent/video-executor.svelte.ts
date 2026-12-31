/* oxlint-disable anti-slop/no-shape-in-symbol-names, anti-slop/no-unsafe-dictionary-type, anti-slop/no-runtime-typeof, anti-slop/no-unknown-parameters, anti-slop/no-unknown-returns, anti-slop/no-known-value-widening, anti-slop/require-safety-comment-for-type-assertion -- This browser executor validates the MCP JSON operation payload and returns editor-specific evidence with the existing timeline action owners. */
import { editorSession } from '#lib/video-editor/editor.svelte.ts';
import { projectFontAssets } from '#lib/video-editor/typography/project-font-assets.ts';
import type { TextStyleFields, TimelineItem } from '#lib/video-editor/project/types.ts';
import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
import { transitionsStore } from '#lib/video-editor/timeline/actions/transitions.svelte.ts';
import { sequenceStore } from '#lib/video-editor/sequences/sequence-store.svelte.ts';
import {
	commandHistory,
	execute
} from '#lib/video-editor/timeline/commands/command-store.svelte.ts';
import {
	addTextItemAtFrame,
	addShapeItem,
	addMarker,
	setCurrentFrame,
	updateItemProperties
} from '#lib/video-editor/timeline/actions/items.ts';
import { connectedFolder, listFolderMedia } from '#lib/video-editor/media/folder-media.ts';
import { insertMediaAtFrame } from '#lib/video-editor/timeline/actions/insert-media.ts';
import { setItemProperties } from '#lib/video-editor/timeline/actions/keyframes.ts';
import { setTextContent } from '#lib/video-editor/timeline/actions/text-layout.ts';
import { textContentPatch } from '#lib/video-editor/typography/text-item-spans.ts';
import { addTrack, renameTrack } from '#lib/video-editor/timeline/actions/tracks.ts';
import { addTransition } from '#lib/video-editor/timeline/actions/transitions.svelte.ts';
import {
	isTrackEffectivelyLocked,
	stackedMediaTracks,
	trackBadges
} from '#lib/video-editor/timeline/utils/track-groups.ts';
import { readActionReference } from './action-references';
import { trackTargets } from '#lib/video-editor/timeline/stores/track-target-store.svelte.ts';
import type { ItemTransformPatch } from '#lib/video-editor/timeline/actions/clip-edits.ts';
import { editorCommands, invokeEditorCommand } from '#lib/video-editor/commands/registry.ts';
import {
	effectParamsSchema,
	resolveVideoEffectKind,
	validateEffectParams
} from '#lib/video-editor/commands/content-commands.ts';
import type { EditorCommand, EditorCommandResult } from '#lib/video-editor/commands/types.ts';
import {
	deleteClipsCommand,
	duplicateClipsCommand,
	moveClipCommand,
	rippleDeleteClipsCommand,
	setClipFadesCommand,
	setClipGainCommand,
	setClipSpeedCommand,
	splitCommand,
	transformItemCommand,
	trimClipCommand
} from '#lib/video-editor/commands/timeline-commands.ts';
import { z } from 'zod';
import {
	cloudProjectRepository,
	createVideoProject
} from '#lib/video-editor/project/project-operations.ts';
import {
	DEFAULT_PROJECT_CREATION_SETTINGS,
	PROJECT_FPS_OPTIONS,
	isValidProjectCreationSettings
} from '#lib/video-editor/project/project-presets.ts';
import { getAllProjects } from '#lib/video-editor/workspace-fs/projects.ts';
import { isTrackSyncLockEnabled } from '#lib/video-editor/timeline/utils/track-sync-lock.ts';
import {
	AFTER_RESPONSE,
	EditorAgentOperationError,
	type EditorAgentRequest,
	wantsEverything,
	withCurrentRevision
} from './browser-relay';
import {
	agentCommand,
	agentCommandEntries,
	agentCommandLines,
	commandIsExclusive,
	parseAgentCommandArgs,
	runAgentCommandAlone,
	runAgentCommandSync
} from './command-catalog';
import {
	startNumberedRequest,
	MAX_TRANSCRIPT_PAGE_WORDS,
	TRANSCRIPT_PAGE_WORDS
} from '#lib/video-editor/transcript/speech-workflow.svelte.ts';
import { describeReview, reviewSummary } from './review-inspect';
import { reviewStore } from '#lib/video-editor/review/review-store.svelte.ts';
import { videoAgentRevision } from './video-revision.svelte';
import {
	inspectVideoItem,
	inspectVideoTranscript,
	videoSequenceSummaries
} from './video-inspect.svelte';
import { buildTimelineInspectResult } from './timeline-inspect';
import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
import { mediaTasks } from '#lib/video-editor/media/media-tasks.svelte.ts';
import {
	captureSourceTranscriptStorage,
	getSourceTranscript,
	sourceTranscriptMatchesMedia
} from '#lib/video-editor/workspace-fs/source-transcripts.ts';

/** Where the open project keeps source transcripts: its cloud Workspace or the local folder. */
function transcriptStorage() {
	return captureSourceTranscriptStorage(editorSession.storageWorkspaceId);
}
import { sourceFrameToTimelineOffset } from '#lib/video-editor/timeline/source-time-map.ts';
import { captureSnapshot } from '#lib/video-editor/timeline/commands/snapshot.svelte.ts';
import { activeExportableSequence } from '#lib/video-editor/export/active-sequence.svelte.ts';
import type { ExportableSequence } from '#lib/video-editor/export/exportable-sequences.ts';
import { renderTimelineFrame } from '#lib/video-editor/media/render-export.ts';
import {
	PREVIEW_MAX_EDGE,
	PREVIEW_QUALITY,
	encodeEditorJpegPreview,
	encodeEditorPreview,
	encodeEditorPreviewCanvas
} from './preview';
import { renderComposedStoryboard, renderSourceStoryboard } from './storyboard-render';
import { analyzeAudioForAgent } from './audio-analysis-jobs';
import { renderSourceAudioPreview, renderTimelineAudioPreview } from './audio-preview';
import { mediaOverviewForAgent } from './media-overview';
import { mediaPartsForAgent } from './media-parts';
import { ALL_FORMATS, BlobSource, CanvasSink, Input } from 'mediabunny';
import { resolveMediaBlob } from '#lib/video-editor/media/import.svelte.ts';
import { ensureProResDecoderForCodec } from '#lib/video-editor/media/prores-decoder.ts';
import { addBackgroundItem } from '#lib/video-editor/timeline/actions/backgrounds.ts';
import {
	defaultTranscriptionSelection,
	sourceTranscriptionBlocker,
	transcriptionService,
	type SourceTranscriptionBlocker
} from '#lib/video-editor/transcript/transcription-service.svelte.ts';
import {
	addEffect,
	updateEffect,
	removeEffect
} from '#lib/video-editor/timeline/actions/effects.ts';
import { importCaptionFile } from '#lib/video-editor/transcript/caption-files.ts';
import { detachedCaptionPatch } from '#lib/video-editor/transcript/caption-source-mapping.ts';
import type { GpuParamValue } from '#lib/video-editor/effects/gpu/types.ts';
import { renderVideoExport } from '#lib/video-editor/media/render-execution.ts';
import { sendToOpenPost } from '#lib/video-editor/send-to-openpost.ts';
import {
	cancelEditorExport,
	editorExportStatus,
	startEditorExport,
	waitForEditorExportStatus
} from './export-jobs';
import {
	agentPreflightRecord,
	parseAgentExportOptions,
	type AgentExportOptions
} from './export-options';
import { preflightExport } from '#lib/video-editor/export/export-plan.ts';
import { sceneBrowser } from '#lib/video-editor/media/scene-search/scene-browser.svelte.ts';
import { isSceneAnalyzableMedia } from '#lib/video-editor/media/scene-search/scene-analysis-client.ts';
import { sceneAnalysisMatchesMedia } from '#lib/video-editor/workspace-fs/scene-analysis.ts';
import {
	authoredState,
	refreshChangedMediaForAgent,
	type RefreshChangedMediaResult
} from '#lib/video-editor/media/refresh-changed-media.ts';
import { usedMediaIds } from '#lib/video-editor/timeline/actions/refreshed-clips.ts';
import { rankScenes } from '#lib/video-editor/media/scene-search/rank.ts';
import { videoAgentLibrary, videoLibraryRecord } from './video-library.svelte';
import { videoLibrary } from '#lib/video-editor/library/library-store.svelte.ts';
import { applyLibraryEntry } from '#lib/video-editor/library/apply.ts';
import { captureLibrarySelection } from '#lib/video-editor/library/selection.ts';
import type { LibraryTextSlot } from '#lib/video-editor/library/types.ts';
import type { ProjectAssetImporter } from '@openpost/editor-shared/media';
import type { EditorStyleDefinition } from './preferences';
import { observedStyle, videoStylePatch, validateStyleFont } from './style';
import type { SceneAnalysis } from '#lib/video-editor/media/scene-search/types.ts';

interface AgentAction {
	kind: string;
	target_id?: string;
	value?: Record<string, unknown>;
	args?: Record<string, unknown>;
	ref?: string;
}

interface AgentChange {
	projectID: string;
	sequenceID: string;
	/** The relay request whose history entry carries `agentRequest`. */
	requestID: string;
	before: string;
	after: string;
}

const MAX_RECENT_AGENT_JOBS = 5;
const TRACKED_JOB_OPERATIONS = new Set([
	'video_edit',
	'export_start',
	'audio_analyze',
	'media_analyze',
	'media_parts',
	'media_overview',
	'scene_analyze'
]);

interface TrackedAgentJob {
	request_id: string;
	project_id: string;
	operation: string;
	command: string;
	status: 'running' | 'completed' | 'failed';
	started_at: string;
	finished_at?: string;
	error?: string;
}

const runningAgentJobs = new Map<string, TrackedAgentJob>();
const recentAgentJobs: TrackedAgentJob[] = [];

function describeJobCommand(request: EditorAgentRequest): string {
	if (request.operation === 'video_edit' && Array.isArray(request.arguments.actions)) {
		const kinds = request.arguments.actions
			.map((entry) =>
				entry && typeof entry === 'object' && typeof (entry as { kind?: unknown }).kind === 'string'
					? (entry as { kind: string }).kind
					: null
			)
			.filter((kind): kind is string => Boolean(kind));
		if (kinds.length === 1) return kinds[0]!;
		if (kinds.length > 1) {
			const head = kinds.slice(0, 3).join(', ');
			return kinds.length > 3 ? `${head} (+${kinds.length - 3} more)` : head;
		}
	}
	return request.operation;
}

function updateRunningJobCommand(requestID: string, command: string): void {
	const job = runningAgentJobs.get(requestID);
	if (job) job.command = command;
}

function activeMediaTaskProgress(): { stage?: string; progress?: number } {
	const task = mediaTasks.list.find((entry) => entry.status === 'running') ?? mediaTasks.list[0];
	if (!task) return {};
	return {
		...(task.stage && { stage: task.stage }),
		...(task.progress !== null && { progress: Math.round(task.progress * 100) / 100 })
	};
}

function agentJobsOverview(projectID: string): Record<string, unknown> {
	const taskProgress = activeMediaTaskProgress();
	const running = [...runningAgentJobs.values()]
		.filter((job) => job.project_id === projectID)
		.map(({ project_id: _pid, ...job }) => ({
			...job,
			...taskProgress
		}));
	const recent = recentAgentJobs
		.filter((job) => job.project_id === projectID)
		.map(({ project_id: _pid, ...job }) => job);
	if (running.length === 0 && recent.length === 0) return {};
	return {
		...(running.length > 0 && { running_jobs: running }),
		...(recent.length > 0 && { recent_jobs: recent })
	};
}

function recordTrackedJobStart(request: EditorAgentRequest, projectID: string): boolean {
	if (!TRACKED_JOB_OPERATIONS.has(request.operation)) return false;
	runningAgentJobs.set(request.id, {
		request_id: request.id,
		project_id: projectID,
		operation: request.operation,
		command: describeJobCommand(request),
		status: 'running',
		started_at: new Date().toISOString()
	});
	return true;
}

function recordTrackedJobFinish(
	requestID: string,
	status: 'completed' | 'failed',
	error?: string
): void {
	const job = runningAgentJobs.get(requestID);
	if (!job) return;
	runningAgentJobs.delete(requestID);
	recentAgentJobs.unshift({
		...job,
		status,
		finished_at: new Date().toISOString(),
		...(error && { error })
	});
	if (recentAgentJobs.length > MAX_RECENT_AGENT_JOBS) {
		recentAgentJobs.length = MAX_RECENT_AGENT_JOBS;
	}
}

let latestAgentChange: AgentChange | null = null;

/**
 * What an agent may undo or redo, read fresh after any human undo: its own steps, one after the
 * other, for as long as the next one is not the person's.
 */
function agentHistoryState(change: AgentChange | null) {
	const madeBy = (entry: { command: { payload?: Record<string, unknown> } } | undefined) =>
		entry?.command.payload?.agentRequest;
	const tagged = (entry: Parameters<typeof madeBy>[0]) => madeBy(entry) === change?.requestID;
	return {
		canUndo: Boolean(change && madeBy(commandHistory.undoStack.at(-1))),
		canRedo: Boolean(change && madeBy(commandHistory.redoStack.at(-1))),
		undone: Boolean(change && commandHistory.redoStack.some((entry) => tagged(entry))),
		inHistory: Boolean(
			change &&
			[...commandHistory.undoStack, ...commandHistory.redoStack].some((entry) => tagged(entry))
		)
	};
}

function recordAgentChange(requestID: string, before: string, after: string): void {
	latestAgentChange = {
		projectID: editorSession.project!.id,
		sequenceID: sequenceStore.activeSequenceId ?? 'root',
		requestID,
		before,
		after
	};
}
const analysisJobs = new Map<
	string,
	{
		projectID: string;
		status: 'running' | 'completed' | 'failed' | 'cancelled';
		error?: string;
	}
>();
const cancelledSceneJobs = new Set<string>();

function sceneJobKey(mediaID: string): string {
	return `${editorSession.project?.id ?? ''}:${mediaID}`;
}

function currentAgentChange(): AgentChange | null {
	return latestAgentChange &&
		latestAgentChange.projectID === editorSession.project?.id &&
		latestAgentChange.sequenceID === (sequenceStore.activeSequenceId ?? 'root')
		? latestAgentChange
		: null;
}

function invalid(message: string): never {
	throw new EditorAgentOperationError('invalid_operation', message);
}

function valueObject(action: AgentAction): Record<string, unknown> {
	if (!action.value || typeof action.value !== 'object' || Array.isArray(action.value))
		invalid(`${action.kind} requires a value object`);
	return action.value;
}

function exactInteger(value: unknown, name: string): number {
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
		invalid(`${name} must be a nonnegative integer frame`);
	return value;
}

/** Timeline frame where keyed properties receive their key; defaults to the playhead. */
function keyFrame(value: Record<string, unknown>): number {
	return value.frame === undefined
		? timelineStore.currentFrame
		: exactInteger(value.frame, 'frame');
}

function exactString(value: unknown, name: string): string {
	if (typeof value !== 'string' || value.trim() === '') invalid(`${name} is required`);
	return value;
}

/** Validate agent-supplied params against the registry definition; unknown keys are rejected. */
function effectParams(
	effectId: string,
	raw: unknown,
	base: Record<string, GpuParamValue>
): Record<string, GpuParamValue> {
	const params = effectParamsSchema.optional().safeParse(raw);
	if (!params.success) invalid('params must be an object of numbers, strings and booleans');
	const checked = validateEffectParams(effectId, params.data, base);
	if (!checked.ok) invalid(checked.message);
	return checked.params;
}

/** A GPU effect id, or one of the retired CSS effect names converted with its old default amount. */
function resolveEffectKind(kind: string): {
	effectId: string;
	params: Record<string, GpuParamValue>;
	enabled: boolean;
} {
	const resolved = resolveVideoEffectKind(kind);
	if (!resolved.ok) invalid(resolved.message);
	return resolved;
}

function normalizedWord(value: string): string {
	return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

function sceneVersion(analysis: SceneAnalysis): string {
	return `${analysis.schemaVersion}:${analysis.detectorVersion}:${analysis.contentHash ?? analysis.sourceFileSize}:${analysis.analyzedAt}`;
}

async function currentSceneAnalysis(mediaID: string): Promise<SceneAnalysis | null> {
	const media = mediaPool.get(mediaID);
	if (!media)
		throw new EditorAgentOperationError('missing_source', `Media ${mediaID} is unavailable`);
	if (!isSceneAnalyzableMedia(media))
		throw new EditorAgentOperationError(
			'unsupported',
			'Visual scene analysis requires video or image media'
		);
	await sceneBrowser.load(mediaID);
	const analysis = sceneBrowser.analysis(mediaID);
	return analysis && sceneAnalysisMatchesMedia(analysis, media) ? analysis : null;
}

function sceneSummary(analysis: SceneAnalysis): Record<string, unknown> {
	return {
		analysis_version: sceneVersion(analysis),
		method: analysis.method,
		sample_interval_seconds: analysis.sampleIntervalSec,
		analyzed_at: new Date(analysis.analyzedAt).toISOString(),
		scene_count: analysis.scenes.length,
		captioned_scene_count: analysis.scenes.filter((scene) => scene.text.trim()).length,
		caption_model: analysis.captionModel ?? null,
		limitations: [
			'Scene boundaries and captions are sampled source evidence, not continuous observation.',
			'Inspect frames within a long scene before claiming an event is absent.'
		]
	};
}

async function searchSourceSpeech(
	query: string,
	revision: string
): Promise<Record<string, unknown>> {
	const words = query.trim().split(/\s+/).map(normalizedWord).filter(Boolean);
	if (words.length === 0 || words.length > 12) invalid('Query must contain 1 to 12 words');
	const mediaIDs = [
		...new Set([
			...mediaPool.mediaList.map((media) => media.id),
			...timelineStore.items.map((item) => item.mediaId).filter((id): id is string => Boolean(id))
		])
	];
	const coverage: Array<{
		media_id: string;
		status: string;
		word_count?: number;
	}> = [];
	const matches: Array<Record<string, unknown>> = [];
	for (const mediaID of mediaIDs) {
		const media = mediaPool.get(mediaID);
		if (!media) {
			coverage.push({ media_id: mediaID, status: 'source_unavailable' });
			continue;
		}
		if (
			(!media.mimeType.startsWith('audio/') && !media.mimeType.startsWith('video/')) ||
			media.hasAudio === false
		) {
			coverage.push({ media_id: mediaID, status: 'no_audio' });
			continue;
		}
		const transcript = await getSourceTranscript(mediaID, transcriptStorage());
		if (!transcript || !sourceTranscriptMatchesMedia(transcript, media)) {
			coverage.push({ media_id: mediaID, status: 'transcript_unavailable' });
			continue;
		}
		coverage.push({
			media_id: mediaID,
			status: 'transcribed',
			word_count: transcript.words.length
		});
		const normalized = transcript.words.map((word) => normalizedWord(word.text));
		for (let index = 0; index <= normalized.length - words.length; index++) {
			if (!words.every((word, offset) => word === normalized[index + offset])) continue;
			const first = transcript.words[index]!;
			const last = transcript.words[index + words.length - 1]!;
			const text = transcript.words
				.slice(index, index + words.length)
				.map((word) => word.text)
				.join(' ');
			const occurrences = timelineStore.items.filter((candidate) => candidate.mediaId === mediaID);
			if (occurrences.length === 0) {
				matches.push({
					media_id: mediaID,
					item_id: null,
					sequence_id: sequenceStore.activeSequenceId ?? 'root',
					source_start_seconds: first.startSeconds,
					source_end_seconds: last.endSeconds,
					timeline_start_frame: null,
					timeline_end_frame: null,
					text,
					analysis_version: transcript.updatedAt
				});
			}
			for (const item of occurrences) {
				const sourceFps = item.sourceFps || timelineStore.fps;
				const startOffset = sourceFrameToTimelineOffset(
					item,
					first.startSeconds * sourceFps,
					timelineStore.fps
				);
				const endOffset = sourceFrameToTimelineOffset(
					item,
					last.endSeconds * sourceFps,
					timelineStore.fps
				);
				if (
					Math.min(startOffset, endOffset) < 0 ||
					Math.max(startOffset, endOffset) > item.durationInFrames
				)
					continue;
				matches.push({
					media_id: mediaID,
					item_id: item.id,
					sequence_id: sequenceStore.activeSequenceId ?? 'root',
					source_start_seconds: first.startSeconds,
					source_end_seconds: last.endSeconds,
					timeline_start_frame: item.from + Math.round(Math.min(startOffset, endOffset)),
					timeline_end_frame: item.from + Math.round(Math.max(startOffset, endOffset)),
					text,
					analysis_version: transcript.updatedAt
				});
			}
			if (matches.length >= 50) break;
		}
		if (matches.length >= 50) break;
	}
	return {
		revision,
		query,
		matches,
		truncated: matches.length >= 50,
		coverage
	};
}

async function inspectSource(
	mediaID: string,
	offset: number,
	limit: number
): Promise<Record<string, unknown>> {
	const media = mediaPool.get(mediaID);
	if (!media)
		throw new EditorAgentOperationError('missing_source', `Media ${mediaID} is unavailable`);
	const transcript = await getSourceTranscript(mediaID, transcriptStorage());
	const validTranscript =
		transcript && sourceTranscriptMatchesMedia(transcript, media) ? transcript : null;
	return {
		media_id: mediaID,
		metadata: {
			file_name: media.fileName,
			mime_type: media.mimeType,
			duration_seconds: media.duration,
			file_size: media.fileSize,
			storage_type: media.storageType,
			has_audio: media.hasAudio,
			recorded_at: media.recordedAt,
			rotation_degrees: media.rotation
		},
		transcript: validTranscript
			? {
					analysis_version: validTranscript.updatedAt,
					model: validTranscript.resolvedModel,
					word_count: validTranscript.words.length,
					words: validTranscript.words.slice(offset, offset + limit),
					has_more: offset + limit < validTranscript.words.length
				}
			: { status: 'unavailable' },
		coverage: validTranscript ? 'source speech only' : 'metadata only'
	};
}

async function renderSourceFrame(
	mediaID: string,
	seconds: number,
	revision: string
): Promise<Record<string, unknown>> {
	if (!Number.isFinite(seconds) || seconds < 0) invalid('time_seconds must be nonnegative');
	const media = mediaPool.get(mediaID);
	if (!media)
		throw new EditorAgentOperationError('missing_source', `Media ${mediaID} is unavailable`);
	if (media.duration && seconds > media.duration)
		invalid('time_seconds is outside source duration');
	const blob = await resolveMediaBlob(media);
	let decodedSeconds = 0;
	let encodedPreview: Awaited<ReturnType<typeof encodeEditorPreview>>;
	if (media.mimeType.startsWith('image/')) {
		encodedPreview = await encodeEditorPreview(blob);
	} else {
		const input = new Input({
			source: new BlobSource(blob),
			formats: ALL_FORMATS
		});
		try {
			const track = await input.getPrimaryVideoTrack();
			if (!track)
				throw new EditorAgentOperationError('unsupported', `Media ${mediaID} has no video frames`);
			await ensureProResDecoderForCodec(track.codec);
			const scale = Math.min(
				1,
				PREVIEW_MAX_EDGE / Math.max(1, track.displayWidth, track.displayHeight)
			);
			const width = Math.max(1, Math.round(track.displayWidth * scale));
			const height = Math.max(1, Math.round(track.displayHeight * scale));
			const sink = new CanvasSink(track, { width, height, fit: 'fill', poolSize: 1 });
			try {
				const decoded = await sink.getCanvas(seconds);
				if (!decoded)
					throw new EditorAgentOperationError(
						'render_unavailable',
						`Could not decode source frame at ${seconds}s`
					);
				decodedSeconds = decoded.timestamp;
				if (decoded.canvas instanceof OffscreenCanvas) {
					encodedPreview = await encodeEditorPreviewCanvas(decoded.canvas);
				} else {
					const canvas = new OffscreenCanvas(width, height);
					const context = canvas.getContext('2d');
					if (!context)
						throw new EditorAgentOperationError(
							'render_unavailable',
							'Source frame canvas is unavailable'
						);
					context.drawImage(decoded.canvas, 0, 0, width, height);
					encodedPreview = await encodeEditorPreviewCanvas(canvas);
				}
			} finally {
				(sink as CanvasSink & { dispose?: () => void }).dispose?.();
			}
		} finally {
			input.dispose?.();
		}
	}
	return {
		media_id: mediaID,
		requested_time_seconds: seconds,
		source_time_seconds: decodedSeconds,
		revision,
		provenance: 'decoded source media frame, before timeline composition',
		...encodedPreview
	};
}

function transcriptionBlockerReason(blocker: SourceTranscriptionBlocker): string {
	return blocker === 'unsupported_audio'
		? 'Source audio codec cannot be decoded in this browser'
		: 'Source has no audio stream';
}

async function sourceAnalysisStatus(mediaID: string): Promise<Record<string, unknown>> {
	const media = mediaPool.get(mediaID);
	if (!media)
		throw new EditorAgentOperationError('missing_source', `Media ${mediaID} is unavailable`);
	const blocker = sourceTranscriptionBlocker(media);
	if (blocker)
		return {
			media_id: mediaID,
			status: 'unsupported',
			reason: transcriptionBlockerReason(blocker)
		};
	const transcript = await getSourceTranscript(mediaID, transcriptStorage());
	const current = analysisJobs.get(mediaID);
	return {
		media_id: mediaID,
		status:
			current && current.projectID === editorSession.project?.id && current.status === 'running'
				? 'running'
				: transcript && sourceTranscriptMatchesMedia(transcript, media)
					? 'completed'
					: current && current.projectID === editorSession.project?.id
						? current.status
						: 'unavailable',
		analysis_version:
			transcript && sourceTranscriptMatchesMedia(transcript, media)
				? transcript.updatedAt
				: undefined,
		word_count:
			transcript && sourceTranscriptMatchesMedia(transcript, media)
				? transcript.words.length
				: undefined,
		error: current && current.projectID === editorSession.project?.id ? current.error : undefined
	};
}

function item(targetID: string) {
	const found = timelineStore.itemById.get(targetID);
	if (!found) invalid(`Timeline item ${targetID} does not exist in the active sequence`);
	if (isTrackEffectivelyLocked(found.trackId, timelineStore.tracks))
		throw new EditorAgentOperationError('locked', `Timeline item ${targetID} is locked`);
	return found;
}

/**
 * Runs an editor command for the agent and maps its failure codes to the
 * operation errors of the MCP contract. Edit commands are synchronous, so
 * they run inside the atomic batch.
 */
function runCommand<A, Res extends EditorCommandResult>(
	command: EditorCommand<A, Res>,
	args: NoInfer<A>,
	messages: Partial<Record<string, string>>
): Extract<Res, { ok: true }> {
	const result = invokeEditorCommand(command, args, { source: 'agent' });
	if (result instanceof Promise) throw new Error(`${command.id} must run synchronously`);
	if (result.ok) return result as Extract<Res, { ok: true }>;
	const target = result.itemId ?? '';
	if (result.code === 'missing')
		invalid(`Timeline item ${target} does not exist in the active sequence`);
	if (result.code === 'locked')
		throw new EditorAgentOperationError('locked', `Timeline item ${target} is locked`);
	if (result.code === 'occupied')
		throw new EditorAgentOperationError('occupied', 'Destination range is occupied');
	invalid(messages[result.code] ?? result.message);
}

function applyAction(action: AgentAction): string[] {
	const targetID = action.target_id;
	switch (action.kind) {
		case 'media.insert': {
			const value = valueObject(action);
			const mediaID = exactString(value.media_id, 'media_id');
			const media = mediaPool.get(mediaID);
			if (!media)
				throw new EditorAgentOperationError('missing_source', `Media ${mediaID} is unavailable`);
			const frame = exactInteger(value.frame, 'frame');
			// Without a track the placement rule chooses one, as for every UI insert.
			const trackID =
				value.track_id === undefined ? undefined : exactString(value.track_id, 'track_id');
			return [insertMediaAtFrame(media, frame, trackID ? { exactTrackId: trackID } : {})];
		}
		case 'text.add': {
			const value = valueObject(action);
			const text = exactString(value.text, 'text');
			const frame = exactInteger(value.frame, 'frame');
			return [
				addTextItemAtFrame(
					text,
					frame,
					typeof value.track_id === 'string' ? value.track_id : undefined
				)
			];
		}
		case 'shape.add': {
			const value = valueObject(action);
			const kind = value.kind;
			if (
				kind !== 'rectangle' &&
				kind !== 'circle' &&
				kind !== 'triangle' &&
				kind !== 'ellipse' &&
				kind !== 'star' &&
				kind !== 'polygon' &&
				kind !== 'heart'
			)
				invalid('Unsupported shape kind');
			return [
				addShapeItem(
					kind,
					undefined,
					{},
					{
						frame: exactInteger(value.frame, 'frame'),
						preferredTrackId: typeof value.track_id === 'string' ? value.track_id : undefined
					}
				)
			];
		}
		case 'background.add': {
			const value = valueObject(action);
			return [
				addBackgroundItem(undefined, {
					frame: exactInteger(value.frame, 'frame'),
					preferredTrackId: typeof value.track_id === 'string' ? value.track_id : undefined
				})
			];
		}
		case 'marker.add': {
			return [addMarker(exactInteger(valueObject(action).frame, 'frame'))];
		}
		case 'captions.import_srt': {
			const content = exactString(valueObject(action).srt, 'srt');
			if (content.length > 16_000) invalid('srt must be at most 16000 characters');
			try {
				return [importCaptionFile(content)];
			} catch (error) {
				return invalid(error instanceof Error ? error.message : 'Could not import captions');
			}
		}
		case 'caption.set': {
			const id = exactString(targetID, 'target_id');
			const current = item(id);
			if (current.type !== 'subtitle' || !current.cues) invalid(`${id} is not a subtitle item`);
			const value = valueObject(action);
			const cueID = exactString(value.cue_id, 'cue_id');
			const text = exactString(value.text, 'text');
			const cue = current.cues.find((entry) => entry.id === cueID);
			if (!cue) invalid(`Subtitle cue ${cueID} does not exist`);
			if (cue.text === text) return [id, cueID];
			if (
				!updateItemProperties(id, {
					...detachedCaptionPatch(current),
					cues: current.cues.map((cue) => (cue.id === cueID ? { ...cue, text } : cue))
				})
			)
				invalid(`Could not update subtitle ${id}`);
			return [id, cueID];
		}
		case 'effect.add': {
			const id = exactString(targetID, 'target_id');
			item(id);
			const value = valueObject(action);
			const kind = exactString(value.kind, 'kind');
			const target = resolveEffectKind(kind);
			const params = effectParams(target.effectId, value.params, target.params);
			const created = addEffect(id, target.effectId, params);
			if (!created) invalid(`Could not add effect to ${id}`);
			if (!target.enabled && !updateEffect(id, created, { enabled: false }))
				invalid(`Could not add effect to ${id}`);
			return [id, created];
		}
		case 'effect.set': {
			const id = exactString(targetID, 'target_id');
			const current = item(id);
			const value = valueObject(action);
			const effectID = exactString(value.effect_id, 'effect_id');
			const effect = current.effects?.find((entry) => entry.id === effectID);
			if (!effect) invalid(`Effect ${effectID} does not exist on ${id}`);
			const patch: {
				params?: Record<string, GpuParamValue>;
				enabled?: boolean;
			} = {};
			if (value.params !== undefined)
				patch.params = effectParams(effect.effectId, value.params, {});
			if (value.enabled !== undefined) {
				if (typeof value.enabled !== 'boolean') invalid('enabled must be boolean');
				patch.enabled = value.enabled;
			}
			if (patch.params === undefined && patch.enabled === undefined)
				invalid('No effect fields were provided');
			const paramsChanged = Object.entries(patch.params ?? {}).some(
				([name, next]) => effect.params[name] !== next
			);
			if (!paramsChanged && (patch.enabled === undefined || patch.enabled === effect.enabled))
				return [id, effectID];
			if (!updateEffect(id, effectID, patch)) invalid(`Could not update effect ${effectID}`);
			return [id, effectID];
		}
		case 'effect.remove': {
			const id = exactString(targetID, 'target_id');
			item(id);
			const effectID = exactString(valueObject(action).effect_id, 'effect_id');
			if (!removeEffect(id, effectID)) invalid(`Could not remove effect ${effectID}`);
			return [id, effectID];
		}
		case 'text.set': {
			const id = exactString(targetID, 'target_id');
			const current = item(id);
			if (current.type !== 'text') invalid(`${id} is not a text item`);
			const text = exactString(valueObject(action).text, 'text');
			if (!setTextContent(id, text)) invalid(`Could not update ${id}`);
			return [id];
		}
		case 'text.style': {
			const id = exactString(targetID, 'target_id');
			const current = item(id);
			if (current.type !== 'text' && current.type !== 'subtitle')
				invalid(`${id} is not a text or caption item`);
			const value = valueObject(action);
			const frame = keyFrame(value);
			const patch: TextStyleFields & { textSpans?: TimelineItem['textSpans'] } = {};
			if (value.font_family !== undefined || value.font_asset_id !== undefined) {
				const font = {
					font_family:
						value.font_family === undefined
							? current.fontFamily
							: exactString(value.font_family, 'font_family'),
					font_asset_id:
						value.font_asset_id === undefined
							? undefined
							: exactString(value.font_asset_id, 'font_asset_id')
				};
				validateStyleFont(font, projectFontAssets(editorSession.project!));
				patch.fontFamily = font.font_family;
				patch.fontAssetId = font.font_asset_id;
			}
			if (value.color !== undefined) {
				if (
					typeof value.color !== 'string' ||
					!/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(value.color)
				)
					invalid('color must be a hex color');
				patch.color = value.color;
			}
			if (value.font_size !== undefined) {
				if (
					typeof value.font_size !== 'number' ||
					!Number.isFinite(value.font_size) ||
					value.font_size < 1 ||
					value.font_size > 1000
				)
					invalid('font_size must be from 1 to 1000');
				patch.fontSize = value.font_size;
			}
			if (value.align !== undefined) {
				if (value.align !== 'left' && value.align !== 'center' && value.align !== 'right')
					invalid('align must be left, center, or right');
				patch.textAlign = value.align;
			}
			if (!Object.keys(patch).length) invalid('No text style fields were provided');
			const spanPatch = { ...patch };
			if (current.textSpans)
				patch.textSpans = current.textSpans.map((span) => ({
					...span,
					...spanPatch
				}));
			if (!setItemProperties(id, patch, frame, () => false))
				invalid(`Could not style ${id} at frame ${frame}`);
			return [id];
		}
		case 'item.transform': {
			const id = exactString(targetID, 'target_id');
			item(id);
			const value = valueObject(action);
			const frame = keyFrame(value);
			const transform: ItemTransformPatch = {};
			for (const key of ['x', 'y', 'width', 'height', 'rotation', 'opacity'] as const) {
				const number = value[key];
				if (number === undefined) continue;
				if (typeof number !== 'number' || !Number.isFinite(number))
					invalid(`${key} must be a finite number`);
				if ((key === 'width' || key === 'height') && number <= 0)
					invalid(`${key} must be positive`);
				if (key === 'opacity' && (number < 0 || number > 1)) invalid('opacity must be from 0 to 1');
				transform[key] = number;
			}
			runCommand(
				transformItemCommand,
				{ itemId: id, frame, transform },
				{
					'no-visual': 'Audio items have no visual transform',
					parented: 'Parented items require the Motion transform controls',
					empty: 'No transform fields were provided',
					rejected: `Could not transform ${id} at frame ${frame}`
				}
			);
			return [id];
		}
		case 'clip.remove':
		case 'clip.ripple_remove': {
			const id = exactString(targetID, 'target_id');
			item(id);
			const value = valueObject(action);
			if (typeof value.include_linked !== 'boolean') invalid('include_linked must be explicit');
			const ripple = action.kind === 'clip.ripple_remove';
			const failure = ripple ? `Could not ripple remove ${id}` : `Could not remove ${id}`;
			const result = runCommand(
				ripple ? rippleDeleteClipsCommand : deleteClipsCommand,
				{ itemIds: [id], includeLinked: value.include_linked },
				{ 'nothing-removed': failure }
			) as Record<string, unknown>;
			const removed = Array.isArray(result.removed)
				? (result.removed as string[])
				: Array.isArray(result.removedSample)
					? (result.removedSample as string[])
					: [];
			if (!removed.includes(id) && typeof result.removedCount !== 'number') invalid(failure);
			return removed.length > 0 ? removed : [id];
		}
		case 'track.add': {
			const value = valueObject(action);
			const name = exactString(value.name, 'name');
			if (value.kind !== 'video' && value.kind !== 'audio')
				invalid('Track kind must be video or audio');
			return [addTrack(value.kind, name)];
		}
		case 'track.rename': {
			const id = exactString(targetID, 'target_id');
			const track = timelineStore.tracks.find((entry) => entry.id === id);
			if (!track)
				throw new EditorAgentOperationError('missing_target', `Track ${id} does not exist`);
			const name = exactString(valueObject(action).name, 'name');
			if (track.name !== name.trim() && !renameTrack(id, name)) invalid(`Could not rename ${id}`);
			return [id];
		}
		case 'clip.duplicate': {
			const id = exactString(targetID, 'target_id');
			item(id);
			const value = valueObject(action);
			if (typeof value.include_linked !== 'boolean') invalid('include_linked must be explicit');
			if (value.placement !== 'after' && value.placement !== 'above')
				invalid('placement must be after or above');
			return runCommand(
				duplicateClipsCommand,
				{
					itemIds: [id],
					includeLinked: value.include_linked,
					placement: value.placement
				},
				{ rejected: `Could not duplicate ${id}` }
			).created;
		}
		case 'clip.split': {
			const id = exactString(targetID, 'target_id');
			item(id);
			const frame = exactInteger(valueObject(action).frame, 'frame');
			const result = runCommand(
				splitCommand,
				{ itemIds: [id], frame, includeLinked: true, exact: true },
				{
					'outside-clip': 'Split frame is outside the clip interior',
					'outside-linked': 'Split frame is outside a linked companion',
					incomplete: 'Could not split every linked item',
					'nothing-split': 'Could not split every linked item'
				}
			);
			return [...result.left, ...result.right];
		}
		case 'clip.move': {
			const id = exactString(targetID, 'target_id');
			item(id);
			const value = valueObject(action);
			const frame = exactInteger(value.frame, 'frame');
			const trackID = exactString(value.track_id, 'track_id');
			return runCommand(
				moveClipCommand,
				{ itemId: id, frame, trackId: trackID },
				{
					'track-unavailable': 'Destination track is missing or locked',
					'track-incompatible': 'Destination track is incompatible with the item',
					'before-start': 'A linked item would move before frame zero'
				}
			).moved;
		}
		case 'clip.trim_start':
		case 'clip.trim_end': {
			const id = exactString(targetID, 'target_id');
			item(id);
			const frame = exactInteger(valueObject(action).frame, 'frame');
			runCommand(
				trimClipCommand,
				{
					itemId: id,
					edge: action.kind === 'clip.trim_start' ? 'start' : 'end',
					frame
				},
				{ rejected: `Could not trim ${id} to frame ${frame}` }
			);
			return [id];
		}
		case 'clip.speed': {
			const id = exactString(targetID, 'target_id');
			item(id);
			const rate = valueObject(action).rate;
			if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0 || rate > 16)
				invalid('rate must be greater than zero and at most 16');
			const failure = `Could not change speed for ${id}`;
			runCommand(
				setClipSpeedCommand,
				{ itemId: id, rate },
				{ unsupported: failure, rejected: failure }
			);
			return [id];
		}
		case 'audio.gain': {
			const id = exactString(targetID, 'target_id');
			item(id);
			const gain = valueObject(action).gain;
			if (typeof gain !== 'number' || !Number.isFinite(gain) || gain < 0 || gain > 1)
				invalid('gain must be a number from 0 to 1');
			runCommand(
				setClipGainCommand,
				{ itemId: id, gain },
				{
					'no-audio': `${id} has no audio gain`,
					rejected: `Could not change gain for ${id}`
				}
			);
			return [id];
		}
		case 'audio.fade':
		case 'visual.fade': {
			const id = exactString(targetID, 'target_id');
			const current = item(id);
			const value = valueObject(action);
			const fadeIn = value.fade_in_seconds;
			const fadeOut = value.fade_out_seconds;
			const maxSeconds = current.durationInFrames / timelineStore.fps;
			const tooLong = `Fade durations must be nonnegative and fit within ${maxSeconds} seconds`;
			if (
				typeof fadeIn !== 'number' ||
				typeof fadeOut !== 'number' ||
				!Number.isFinite(fadeIn) ||
				!Number.isFinite(fadeOut) ||
				fadeIn < 0 ||
				fadeOut < 0
			)
				invalid(tooLong);
			runCommand(
				setClipFadesCommand,
				{
					itemId: id,
					kind: action.kind === 'audio.fade' ? 'audio' : 'visual',
					fadeInSeconds: fadeIn,
					fadeOutSeconds: fadeOut
				},
				{
					'no-audio': `${id} has no embedded audio to fade`,
					'no-visual': `${id} has no visual output to fade`,
					'too-long': tooLong,
					rejected: `Could not fade ${id}`
				}
			);
			return [id];
		}
		case 'transition.add': {
			const value = valueObject(action);
			const fromID = exactString(value.from_item_id, 'from_item_id');
			const toID = exactString(value.to_item_id, 'to_item_id');
			item(fromID);
			item(toID);
			if (value.kind !== 'crossfade' && value.kind !== 'fade-black')
				invalid('Unsupported transition kind');
			const duration =
				value.duration_frames === undefined
					? undefined
					: exactInteger(value.duration_frames, 'duration_frames');
			return [addTransition(fromID, toID, value.kind, duration)];
		}
		default:
			throw new EditorAgentOperationError('unsupported', `Unsupported video action ${action.kind}`);
	}
}

/**
 * Media tracks top to bottom as the timeline stacks them, with their NLE
 * badge (V1 is the bottom video track, A1 the top audio track) and whether
 * they are the target for placing and pasting.
 */
function stackedTracks() {
	const tracks = timelineStore.tracks;
	const badges = trackBadges(tracks);
	const targets = new Set([
		trackTargets.resolve(tracks, 'video'),
		trackTargets.resolve(tracks, 'audio')
	]);
	return stackedMediaTracks(tracks).map((track, position) => ({
		id: track.id,
		name: track.name,
		kind: track.kind,
		position,
		label: badges.get(track.id) ?? null,
		targeted: targets.has(track.id),
		locked: isTrackEffectivelyLocked(track.id, tracks),
		muted: track.muted,
		solo: track.solo,
		visible: track.visible,
		sync_lock: isTrackSyncLockEnabled(track),
		group_id: track.parentTrackId ?? null
	}));
}

/** Action kinds from before the command registry; they take `target_id` and `value`. */
const LEGACY_ACTIONS = new Set([
	'media.insert',
	'text.add',
	'shape.add',
	'background.add',
	'marker.add',
	'captions.import_srt',
	'caption.set',
	'effect.add',
	'effect.set',
	'effect.remove',
	'text.set',
	'text.style',
	'item.transform',
	'clip.remove',
	'clip.ripple_remove',
	'track.add',
	'track.rename',
	'clip.duplicate',
	'clip.split',
	'clip.move',
	'clip.trim_start',
	'clip.trim_end',
	'clip.speed',
	'audio.gain',
	'audio.fade',
	'visual.fade',
	'transition.add'
]);

export const MAX_VIDEO_BATCH_ACTIONS = 50;

const REF_NAME = /^[A-Za-z_][\w-]{0,40}$/;

function hasReference(value: unknown, refs: ReadonlySet<string>): boolean {
	if (typeof value === 'string') return readActionReference(value, refs) !== null;
	if (Array.isArray(value)) return value.some((entry) => hasReference(entry, refs));
	if (value && typeof value === 'object')
		return Object.values(value).some((entry) => hasReference(entry, refs));
	return false;
}

function resolveReferences(
	value: unknown,
	results: ReadonlyMap<string, Record<string, unknown>>,
	refs: ReadonlySet<string>,
	label: string
): unknown {
	if (typeof value === 'string') {
		const reference = readActionReference(value, refs);
		if (!reference) return value;
		let current: unknown = results.get(reference.source);
		if (current === undefined)
			invalid(
				`${label}: ${value} refers to no earlier action; use $<position> (1-based) or a ref name`
			);
		for (const key of reference.path.length ? reference.path : ['id'])
			current =
				current && typeof current === 'object'
					? (current as Record<string, unknown>)[key]
					: undefined;
		if (current === undefined || current === null)
			invalid(`${label}: ${value} does not resolve to a value`);
		return current;
	}
	if (Array.isArray(value))
		return value.map((entry) => resolveReferences(entry, results, refs, label));
	if (value && typeof value === 'object')
		return Object.fromEntries(
			Object.entries(value).map(([key, entry]) => [
				key,
				resolveReferences(entry, results, refs, label)
			])
		);
	return value;
}

const RESULT_ID_LISTS = new Set(['left', 'right', 'created', 'moved', 'removed', 'updated']);
const MAX_REPLY_CHANGED_IDS = 12;
const SAMPLE_REPLY_CHANGED_IDS = 10;

function changedIDsReceipt(changedIDs: readonly string[]): Record<string, unknown> {
	if (changedIDs.length <= MAX_REPLY_CHANGED_IDS) {
		return { changed_ids: changedIDs };
	}
	return {
		changed_ids: changedIDs.slice(0, SAMPLE_REPLY_CHANGED_IDS),
		changed_count: changedIDs.length,
		more_changes: 'Use timeline_inspect with compact: true to inspect all changed clips.'
	};
}

function editorSaveReceipt(): { saved: boolean; save_error?: string } {
	if (editorSession.saveError) {
		return { saved: false, save_error: editorSession.saveError };
	}
	return {
		saved: !editorSession.saving && !timelineStore.isDirty && !editorSession.projectDirty
	};
}

/** Item and object ids a result names, in order; the result's `id` is the first. */
function resultIDs(result: Record<string, unknown>): string[] {
	const ids: string[] = [];
	for (const [key, value] of Object.entries(result)) {
		if (typeof value === 'string' && /(^id|Id)$/.test(key)) ids.push(value);
		else if (
			Array.isArray(value) &&
			(RESULT_ID_LISTS.has(key) || /(^ids|Ids)$/.test(key)) &&
			value.every((entry) => typeof entry === 'string')
		)
			ids.push(...(value as string[]));
	}
	return [...new Set(ids)];
}

interface PlannedAction {
	label: string;
	action: AgentAction;
	command?: ReturnType<typeof agentCommand>;
	/** Parsed arguments, once every reference in them has a result. */
	args?: unknown;
}

function planAction(raw: unknown, index: number, refs: Set<string>): PlannedAction {
	const label = `actions[${index}]`;
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid(`${label} must be an object`);
	const action = raw as AgentAction;
	if (typeof action.kind !== 'string' || !action.kind) invalid(`${label}.kind is required`);
	if (action.ref !== undefined) {
		if (typeof action.ref !== 'string' || !REF_NAME.test(action.ref) || refs.has(action.ref))
			invalid(`${label}.ref must be a unique name of letters, digits, _ or -`);
		refs.add(action.ref);
	}
	const isLegacyCall =
		action.args === undefined &&
		LEGACY_ACTIONS.has(action.kind) &&
		(action.value !== undefined ||
			action.target_id !== undefined ||
			!editorCommands.agentCommand(action.kind));
	if (isLegacyCall) return { label, action };
	if (action.value !== undefined || action.target_id !== undefined)
		invalid(`${label}: command ${action.kind} takes args, not value or target_id`);
	return { label, action, command: agentCommand(action.kind) };
}

/**
 * Runs an agent's command and marks the history entries it adds, so the agent can undo them and
 * never the person's. While a command waits the person can keep working, so entries added after
 * that count only when nobody touched the page meanwhile.
 */
async function runAsAgent<T>(requestID: string, run: () => Promise<T>): Promise<T> {
	const added = commandHistory.recordAdded();
	const listening = new AbortController();
	let touched = false;
	let own = 0;
	try {
		const running = run();
		own = added.commands.length;
		for (const type of ['pointerdown', 'keydown', 'paste', 'drop'])
			globalThis.window?.addEventListener(type, () => (touched = true), {
				capture: true,
				signal: listening.signal
			});
		return await running;
	} finally {
		listening.abort();
		added.stop();
		commandHistory.tag(touched ? added.commands.slice(0, own) : added.commands, {
			agentRequest: requestID
		});
	}
}

type ActionResult = Record<string, unknown>;

interface BatchReceipt {
	changedIDs: string[];
	results: ActionResult[];
	/** Why the batch ended early. The results say what was done before that. */
	stopped?: { stopped_at: number; error: string; next_step: string };
}

/**
 * Splits a batch into the steps it runs in. Quick actions beside each other are one step; a
 * command that takes time or switches the sequence is a step of its own. A command that reads
 * results before it runs starts a new step, so those results exist.
 */
function batchSteps(planned: readonly PlannedAction[], refs: ReadonlySet<string>) {
	const steps: PlannedAction[][] = [];
	let joinable = false;
	for (const action of planned) {
		const alone = Boolean(action.command && commandIsExclusive(action.command));
		const readsFirst = action.command?.prepare && hasReference(action.action.args, refs);
		if (joinable && !alone && !readsFirst) steps.at(-1)!.push(action);
		else steps.push([action]);
		joinable = !alone;
	}
	return steps;
}

/**
 * Runs one `video_edit` batch of up to 50 legacy actions or registry commands in order. Quick
 * actions beside each other are atomic and one history entry; a slow command between them runs on
 * its own. Later actions use earlier results through `$<position>.<path>` (1-based) or
 * `$<ref>.<path>`. When a step fails, the steps before it stay and the receipt says where to go on;
 * a failure in the first step changes nothing and is thrown.
 */
async function runVideoBatch(
	requestID: string,
	rawActions: unknown,
	sequenceID?: unknown
): Promise<BatchReceipt> {
	if (
		!Array.isArray(rawActions) ||
		rawActions.length < 1 ||
		rawActions.length > MAX_VIDEO_BATCH_ACTIONS
	)
		invalid(`actions must contain 1 to ${MAX_VIDEO_BATCH_ACTIONS} edits`);
	const refs = new Set<string>();
	const planned = rawActions.map((raw, index) => planAction(raw, index, refs));
	// A mistake in any action shows before the first one runs.
	for (const step of planned)
		if (step.command && !hasReference(step.action.args, refs))
			step.args = parseAgentCommandArgs(step.command, step.action.args, step.label);
	startNumberedRequest();
	const projectID = editorSession.project?.id;
	const results: ActionResult[] = [];
	const byKey = new Map<string, ActionResult>();
	const changed = () => [...new Set(results.flatMap((result) => resultIDs(result)))];

	const argsOf = (step: PlannedAction) =>
		step.args ??
		parseAgentCommandArgs(
			step.command!,
			resolveReferences(step.action.args, byKey, refs, step.label),
			step.label
		);
	const record = (step: PlannedAction, result: ActionResult) => {
		const index = planned.indexOf(step);
		const entry: ActionResult = { index, kind: step.action.kind };
		if (step.action.ref) entry.ref = step.action.ref;
		const [firstID] = resultIDs(result);
		if (firstID !== undefined && !('id' in result)) entry.id = firstID;
		Object.assign(entry, result);
		byKey.set(String(index + 1), entry);
		if (step.action.ref) byKey.set(step.action.ref, entry);
		return entry;
	};
	const runNow = (step: PlannedAction): ActionResult => {
		if (step.command) return runAgentCommandSync(step.command, argsOf(step), step.label);
		return {
			ids: applyAction({
				...step.action,
				target_id: resolveReferences(step.action.target_id, byKey, refs, step.label) as
					| string
					| undefined,
				value: resolveReferences(step.action.value, byKey, refs, step.label) as
					| Record<string, unknown>
					| undefined
			})
		};
	};
	const runStep = async (actions: readonly PlannedAction[]): Promise<ActionResult[]> => {
		for (const step of actions) {
			if (!step.command?.prepare) continue;
			step.args = argsOf(step);
			await step.command.prepare(step.args);
		}
		if (editorSession.project?.id !== projectID)
			throw new EditorAgentOperationError('wrong_project', 'Another project was opened meanwhile');
		// Named by an edit that waited, such as adding a generated clip.
		if (sequenceID !== undefined && sequenceID !== (sequenceStore.activeSequenceId ?? 'root'))
			throw new EditorAgentOperationError('wrong_sequence', 'Another sequence is open');
		const [first] = actions;
		if (first?.command && commandIsExclusive(first.command)) {
			const { command, label } = first;
			const args = argsOf(first);
			const result = await runAsAgent(requestID, () => runAgentCommandAlone(command, args, label));
			return [record(first, result)];
		}
		const review = editorSession.project?.review;
		try {
			return execute('EDITOR_AGENT_EDIT', () => actions.map((step) => record(step, runNow(step))), {
				agentRequest: requestID
			});
		} catch (error) {
			// Notes are outside the timeline history that takes a failed step back.
			if (editorSession.project?.review !== review)
				editorSession.setReview(review ?? { notes: [], requests: [] });
			throw error;
		}
	};

	for (const actions of batchSteps(planned, refs)) {
		const stepKinds = actions.map((entry) => entry.action.kind).join(', ');
		if (planned.length > 1) {
			updateRunningJobCommand(
				requestID,
				`step ${results.length + 1}/${planned.length}: ${stepKinds}`
			);
		}
		try {
			results.push(...(await runStep(actions)));
		} catch (error) {
			const done = results.length;
			if (done === 0) throw error;
			const last = planned.length - 1;
			return {
				changedIDs: changed(),
				results,
				stopped: {
					stopped_at: done,
					error: error instanceof Error ? error.message : 'The editor could not run this action',
					next_step: `Everything before actions[${done}] is done and stays. Fix the error, then send only actions[${done}]${last > done ? ` to actions[${last}]` : ''} again. Use ids instead of references to the finished actions.`
				}
			};
		}
	}
	return { changedIDs: changed(), results };
}

/** MCP delivers a picture only from the top of a result, so the last picture moves there. */
function sheetOf(results: ActionResult[]): ActionResult {
	const shown = results.findLastIndex((result) => result.image_base64 !== undefined);
	if (shown < 0) return { results };
	const { image_base64, mime_type, width_px, height_px } = results[shown]!;
	return {
		results: results.map((result) => {
			const { image_base64: picture, mime_type: type, width_px: w, height_px: h, ...rest } = result;
			return picture === undefined ? result : rest;
		}),
		image_base64,
		mime_type,
		width_px,
		height_px
	};
}

const PREVIEW_FRAMES = 24;

/** The middle and the end of every clip an edit changed, or nothing when it changed no picture. */
function changedFrames(changedIDs: readonly string[]): number[] {
	const end = sequenceStore.activeDurationInFrames;
	const frames = changedIDs
		.flatMap((id) => timelineStore.itemById.get(id) ?? [])
		.filter((item) => item.type !== 'audio')
		.flatMap(({ from, durationInFrames }) => [
			from + Math.floor(durationInFrames / 2),
			from + durationInFrames - 1
		])
		.filter((frame) => frame >= 0 && frame < end);
	const distinct = [...new Set(frames)].toSorted((a, b) => a - b);
	if (distinct.length <= PREVIEW_FRAMES) return distinct;
	return Array.from(
		{ length: PREVIEW_FRAMES },
		(_, index) => distinct[Math.floor((index * distinct.length) / PREVIEW_FRAMES)]!
	);
}

/** Pictures of an edit that is already made, so a problem with them never reads as a failed edit. */
async function pictureOfEdit(
	changedIDs: readonly string[],
	revision: string
): Promise<ActionResult> {
	try {
		const exportable = openSequence();
		const frames = changedFrames(changedIDs);
		const { image_base64, mime_type, width_px, height_px, ...sheet } =
			await renderComposedStoryboard(
				exportable.project,
				exportable.durationInFrames,
				frames.length > 0 ? { frames } : {},
				async () => {
					if ((await videoAgentRevision()) !== revision)
						throw new EditorAgentOperationError('stale_revision', 'The project changed meanwhile');
				}
			);
		return { preview: sheet, image_base64, mime_type, width_px, height_px };
	} catch (error) {
		return { preview: { error: error instanceof Error ? error.message : 'No picture available' } };
	}
}

export interface VideoAgentContext {
	revealItem?: (id: string) => void;
	importAsset?: ProjectAssetImporter;
	/** Workspace that receives `workspace_media` exports and cloud projects. */
	workspaceID?: string;
	/** Storage of the open project. */
	storage?: 'local' | 'cloud';
	/** Opens another project in this tab (navigation). */
	openProject?: (projectID: string, storage: 'local' | 'cloud') => void;
}

const storageSchema = z.enum(['local', 'cloud']);

/** The files an agent can start from, so most videos need no separate listing. */
async function folderOverview(context: VideoAgentContext) {
	if (context.storage !== 'local') return {};
	try {
		const { files, truncated } = await listFolderMedia('', { maxFiles: 40, maxDepth: 2 });
		const folder = { name: connectedFolder().name, files: files.map((file) => file.path) };
		return { folder: truncated ? { ...folder, more: 'media.listFolder' } : folder };
	} catch {
		// Without the folder, media.listFolder says what is wrong.
		return {};
	}
}

/** Project operations: they work before a project has loaded and may move the tab. */
async function handleProjectRequest(
	request: EditorAgentRequest,
	{ workspaceID, storage: openStorage = 'cloud', openProject }: VideoAgentContext
): Promise<Record<string, unknown> | null> {
	const args = request.arguments;
	switch (request.operation) {
		case 'project_list': {
			const storage = storageSchema.catch(openStorage).parse(args.storage);
			const offset = args.offset === undefined ? 0 : exactInteger(args.offset, 'offset');
			const limit = args.limit === undefined ? 50 : exactInteger(args.limit, 'limit');
			if (limit < 1 || limit > 200) invalid('limit must be from 1 to 200');
			const projects =
				storage === 'cloud'
					? workspaceID
						? (await cloudProjectRepository(workspaceID).listSummaries()).map((project) => ({
								id: project.id,
								name: project.name,
								updated_at: project.updatedAt
							}))
						: invalid('Cloud projects need a Workspace')
					: (await getAllProjects()).map((project) => ({
							id: project.id,
							name: project.name,
							updated_at: new Date(project.updatedAt).toISOString()
						}));
			return {
				storage,
				project_count: projects.length,
				offset,
				has_more: offset + limit < projects.length,
				projects: projects.slice(offset, offset + limit),
				open_project_id: editorSession.project?.id ?? null
			};
		}
		case 'project_create': {
			const parsed = z
				.object({
					name: z.string().trim().min(1).max(200),
					width: z.number().int().optional(),
					height: z.number().int().optional(),
					fps: z.union(PROJECT_FPS_OPTIONS.map((fps) => z.literal(fps))).optional(),
					storage: storageSchema.optional(),
					open: z.boolean().optional()
				})
				.safeParse(args);
			if (!parsed.success) {
				const issue = parsed.error.issues[0];
				invalid(`${issue?.path.join('.') || 'arguments'}: ${issue?.message}`);
			}
			const settings = {
				...DEFAULT_PROJECT_CREATION_SETTINGS,
				...Object.fromEntries(
					Object.entries({
						width: parsed.data.width,
						height: parsed.data.height,
						fps: parsed.data.fps
					}).filter(([, value]) => value !== undefined)
				)
			};
			if (!isValidProjectCreationSettings(settings))
				invalid('width must be 320 to 7680, height 240 to 4320 and fps one of 24, 25, 30, 50, 60');
			const storage = parsed.data.storage ?? openStorage;
			if (storage === 'cloud' && !workspaceID) invalid('Cloud projects need a Workspace');
			const projectID = await createVideoProject({
				name: parsed.data.name,
				settings,
				storage,
				workspaceId: workspaceID ?? ''
			});
			const result = {
				status: openProject && parsed.data.open !== false ? 'opening' : 'created',
				project_id: projectID,
				storage,
				...settings
			};
			if (result.status === 'opening' && openProject)
				Object.assign(result, { [AFTER_RESPONSE]: () => openProject(projectID, storage) });
			return result;
		}
		case 'project_open': {
			const projectID = exactString(args.project_id, 'project_id');
			const storage = storageSchema.catch(openStorage).parse(args.storage);
			if (editorSession.project?.id === projectID && !editorSession.loading)
				return { status: 'open', project_id: projectID, storage };
			if (!openProject)
				throw new EditorAgentOperationError('unsupported', 'This editor cannot open projects');
			return {
				status: 'opening',
				project_id: projectID,
				storage,
				next: 'Poll editor_context with the same session_id until project_id matches; requests sent meanwhile wait in the queue.',
				[AFTER_RESPONSE]: () => openProject(projectID, storage)
			};
		}
		default:
			return null;
	}
}

function openSequence(): ExportableSequence {
	const sequence = activeExportableSequence();
	if (!sequence)
		throw new EditorAgentOperationError('render_unavailable', 'Active sequence is unavailable');
	return sequence;
}

/** The export dialog's own checks for one sequence and one set of options. */
function preflightActiveSequence(
	exportable: ExportableSequence,
	settings: AgentExportOptions['settings']
) {
	return preflightExport(exportable.project, settings, {
		media: mediaPool.mediaList,
		mediaStatuses: Object.fromEntries(
			mediaPool.order.map((id) => [id, mediaPool.entry(id)?.status])
		),
		hasRenderableBackground: exportable.hasRenderableBackground
	});
}

/** Whether the request draws the video or asks the person to look, so saved files must be current. */
function showsVideo(request: EditorAgentRequest): boolean {
	if (request.operation !== 'video_edit')
		return ['preview_render', 'preview_storyboard', 'export_start'].includes(request.operation);
	const { actions } = request.arguments;
	return Array.isArray(actions) && actions.some((action) => action?.kind === 'review.request');
}

/** Stops before half a file is shown. Missing files stay the export check's concern. */
function assertFilesReady(
	operation: string,
	{ still_writing, failed }: RefreshChangedMediaResult
): void {
	const used = usedMediaIds();
	const paths = still_writing.filter(({ id }) => used.has(id)).map(({ id, path }) => path ?? id);
	if (paths.length > 0)
		throw new EditorAgentOperationError(
			'file_still_changing',
			`${paths.join(', ')} is still being written. Wait until it is finished, then send this again.`
		);
	if (operation === 'preview_render' || operation === 'preview_storyboard') return;
	const broken = failed.find(({ id, changed }) => changed && used.has(id));
	if (broken)
		throw new EditorAgentOperationError(
			'file_unreadable',
			`${broken.path ?? broken.id} was saved again but cannot be used: ${broken.message} Save it once more, then send this again.`
		);
}

export async function handleVideoAgentRequest(
	incoming: EditorAgentRequest,
	context: VideoAgentContext = {}
): Promise<Record<string, unknown>> {
	const { revealItem, importAsset, workspaceID } = context;
	const projectResult = await handleProjectRequest(incoming, context);
	if (projectResult) return projectResult;
	if (!editorSession.project || editorSession.loading)
		throw new EditorAgentOperationError('editor_unavailable', 'Video project is still loading');
	const trackedProjectID = editorSession.project.id;
	const tracked = recordTrackedJobStart(incoming, trackedProjectID);
	try {
		const result = await executeVideoAgentRequest(incoming, context);
		if (tracked) recordTrackedJobFinish(incoming.id, 'completed');
		return result;
	} catch (error) {
		if (tracked) {
			recordTrackedJobFinish(
				incoming.id,
				'failed',
				error instanceof Error ? error.message : String(error)
			);
		}
		throw error;
	}
}

async function executeVideoAgentRequest(
	incoming: EditorAgentRequest,
	context: VideoAgentContext = {}
): Promise<Record<string, unknown>> {
	const { revealItem, importAsset, workspaceID } = context;
	if (!editorSession.project || editorSession.loading)
		throw new EditorAgentOperationError('editor_unavailable', 'Video project is still loading');
	const known = authoredState();
	const seen = await videoAgentRevision();
	const changedFiles = showsVideo(incoming) ? await refreshChangedMediaForAgent(known) : null;
	if (changedFiles) assertFilesReady(incoming.operation, changedFiles);
	const revision = changedFiles?.refreshed.length ? await videoAgentRevision() : seen;
	const request = withCurrentRevision(incoming, revision);
	// Files the agent saved again are its own work, not a change it has yet to see. An edit the
	// person made meanwhile is one.
	if (request.arguments.expected_revision === seen && !changedFiles?.editedMeanwhile)
		request.arguments.expected_revision = revision;
	/** Whether the authored document changed since the request started (cheap: cached digests). */
	const changedSinceStart = async () => (await videoAgentRevision()) !== revision;
	switch (request.operation) {
		case 'editor_context':
			return {
				project_id: editorSession.project.id,
				project_name: editorSession.project.name,
				storage: context.storage ?? null,
				editor_kind: 'video',
				revision,
				active_sequence_id: sequenceStore.activeSequenceId ?? 'root',
				canvas: { width: sequenceStore.activeWidth, height: sequenceStore.activeHeight },
				sequences: videoSequenceSummaries(),
				in_frame: timelineStore.inPoint,
				out_frame: timelineStore.outPoint,
				duration_frames: sequenceStore.activeDurationInFrames,
				playhead_frame: timelineStore.currentFrame,
				fps: timelineStore.fps,
				save_state: editorSession.saving
					? 'saving'
					: editorSession.saveError
						? 'error'
						: timelineStore.isDirty || editorSession.projectDirty
							? 'pending'
							: 'saved',
				review: reviewSummary(),
				...agentJobsOverview(editorSession.project.id),
				...(await folderOverview(context))
			};
		case 'editor_history_inspect': {
			const change = currentAgentChange();
			const state = agentHistoryState(change);
			return {
				project_id: editorSession.project.id,
				revision,
				can_undo_agent_change: state.canUndo,
				can_redo_agent_change: state.canRedo,
				latest_agent_change: change
					? {
							request_id: change.requestID,
							before_revision: change.before,
							after_revision: change.after,
							undone: state.undone,
							in_history: state.inHistory
						}
					: null
			};
		}
		case 'editor_reveal': {
			const args = request.arguments;
			if (args.project_id !== editorSession.project.id || args.expected_revision !== revision)
				throw new EditorAgentOperationError('stale_revision', 'Reveal target or revision changed');
			if (args.item_id !== undefined) {
				const target = exactString(args.item_id, 'item_id');
				if (!timelineStore.itemById.has(target))
					throw new EditorAgentOperationError(
						'missing_target',
						`Timeline item ${target} does not exist`
					);
				revealItem?.(target);
			}
			if (args.frame !== undefined) setCurrentFrame(exactInteger(args.frame, 'frame'));
			if (args.frame === undefined && args.item_id === undefined)
				invalid('frame or item_id is required');
			return {
				project_id: editorSession.project.id,
				revision,
				selected_item_id: args.item_id ?? null,
				playhead_frame: timelineStore.currentFrame,
				view_state_only: true
			};
		}
		case 'style_preview':
		case 'preview_render': {
			const args = request.arguments;
			if (args.project_id !== editorSession.project.id || args.expected_revision !== revision)
				throw new EditorAgentOperationError('stale_revision', 'Preview target or revision changed');
			const frame = exactInteger(args.frame ?? timelineStore.currentFrame, 'frame');
			const exportable = openSequence();
			const activeID = exportable.id;
			if (frame > Math.max(0, exportable.durationInFrames - 1))
				invalid('frame is outside the active sequence');
			const width = Math.min(640, exportable.project.metadata.width);
			const height = Math.max(
				1,
				Math.round((width * exportable.project.metadata.height) / exportable.project.metadata.width)
			);
			if (request.operation === 'style_preview') {
				const definition = args.definition as EditorStyleDefinition;
				validateStyleFont(definition.typography, projectFontAssets(exportable.project));
				validateStyleFont(definition.captions, projectFontAssets(exportable.project));
				const targets = new Set((args.target_ids ?? []) as string[]);
				for (const id of targets) {
					const target = exportable.project.timeline?.items.find((item) => item.id === id);
					if (!target)
						throw new EditorAgentOperationError(
							'missing_target',
							`Style target ${id} does not exist`
						);
					if (target.type !== 'text' && target.type !== 'subtitle')
						invalid(`Style target ${id} is not text or captions`);
				}
				if (
					!Object.keys(videoStylePatch(definition.typography)).length &&
					!Object.keys(videoStylePatch(definition.captions)).length
				)
					invalid('This style has no authored typography to preview');
				for (const item of exportable.project.timeline?.items ?? []) {
					if (targets.size && !targets.has(item.id)) continue;
					if (item.type === 'text' || item.type === 'subtitle') {
						const patch = videoStylePatch(
							item.type === 'subtitle' ? definition.captions : definition.typography
						);
						Object.assign(item, patch);
						if (item.textSpans)
							item.textSpans = item.textSpans.map((span) => ({
								...span,
								...patch
							}));
					}
				}
			}
			const blob = await renderTimelineFrame(exportable.project, frame, {
				width,
				height,
				burnSubtitles: true,
				mimeType: 'image/jpeg',
				quality: PREVIEW_QUALITY
			});
			if (await changedSinceStart())
				throw new EditorAgentOperationError(
					'stale_revision',
					'Sequence changed while rendering the preview'
				);
			return {
				project_id: editorSession.project.id,
				sequence_id: activeID ?? 'root',
				revision,
				frame,
				provenance:
					request.operation === 'style_preview'
						? 'proposed style on a copy; live project unchanged'
						: 'composited export renderer at preview resolution',
				...(await encodeEditorJpegPreview(blob, width, height))
			};
		}
		case 'preview_storyboard': {
			const args = request.arguments;
			if (args.project_id !== editorSession.project.id || args.expected_revision !== revision)
				throw new EditorAgentOperationError('stale_revision', 'Preview target or revision changed');
			const exportable = openSequence();
			const activeID = exportable.id;
			const sheet = await renderComposedStoryboard(
				exportable.project,
				exportable.durationInFrames,
				args,
				async () => {
					if (await changedSinceStart())
						throw new EditorAgentOperationError(
							'stale_revision',
							'Sequence changed while rendering the storyboard'
						);
				}
			);
			return { sequence_id: activeID ?? 'root', revision, ...sheet };
		}
		case 'preview_audio': {
			const args = request.arguments;
			if (args.media_id !== undefined) {
				const mediaID = exactString(args.media_id, 'media_id');
				const media = mediaPool.get(mediaID);
				if (!media)
					throw new EditorAgentOperationError('missing_source', `Media ${mediaID} is unavailable`);
				const result = await renderSourceAudioPreview(media, args, revision, transcriptStorage());
				if (await changedSinceStart())
					throw new EditorAgentOperationError(
						'stale_revision',
						'Sequence changed while rendering audio'
					);
				return result;
			}
			if (args.project_id !== editorSession.project.id || args.expected_revision !== revision)
				throw new EditorAgentOperationError(
					'stale_revision',
					'Audio preview target or revision changed'
				);
			const exportable = openSequence();
			const activeID = exportable.id;
			const result = await renderTimelineAudioPreview(
				exportable.project,
				exportable.durationInFrames,
				activeID ?? 'root',
				args,
				revision,
				transcriptStorage()
			);
			if (await changedSinceStart())
				throw new EditorAgentOperationError(
					'stale_revision',
					'Sequence changed while rendering audio'
				);
			return result;
		}
		case 'export_preflight': {
			const args = request.arguments;
			if (args.project_id !== editorSession.project.id || args.expected_revision !== revision)
				throw new EditorAgentOperationError('stale_revision', 'Export target or revision changed');
			const exportable = openSequence();
			const activeID = exportable.id;
			const { settings } = parseAgentExportOptions(
				args,
				exportable.project,
				exportable.durationInFrames
			);
			const result = await preflightActiveSequence(exportable, settings);
			const { inspectRenderAheadReadiness } =
				await import('#lib/video-editor/export/render-ahead/cached-export.ts');
			const readiness = await inspectRenderAheadReadiness({
				project: exportable.project,
				media: mediaPool.mediaList,
				format: settings.format,
				codec: settings.codec,
				quality: settings.quality,
				width: settings.width,
				height: settings.height,
				range: settings.range,
				subtitleMode: settings.subtitleMode,
				estimatedBytes: result.estimatedFileSizeBytes,
				plan: result.plan,
				workspaceId: context.storage === 'cloud' ? workspaceID : undefined
			}).catch(() => undefined);
			return {
				project_id: editorSession.project.id,
				sequence_id: activeID ?? 'root',
				revision,
				start_frame: settings.range.startFrame,
				end_frame: settings.range.endFrame,
				...agentPreflightRecord(result, readiness)
			};
		}
		case 'export_start': {
			const args = request.arguments;
			if (args.project_id !== editorSession.project.id || args.expected_revision !== revision)
				throw new EditorAgentOperationError('stale_revision', 'Export target or revision changed');
			// A project on this device stays on this device unless the agent asks to upload it.
			const destination =
				args.destination ?? (context.storage === 'local' ? 'project' : 'workspace_media');
			if (destination !== 'workspace_media' && destination !== 'project')
				invalid('destination must be workspace_media or project');
			if (destination === 'workspace_media' && !workspaceID)
				throw new EditorAgentOperationError(
					'editor_unavailable',
					'The editor has no Workspace to receive the export'
				);
			const exportable = openSequence();
			const activeID = exportable.id;
			if (await changedSinceStart())
				throw new EditorAgentOperationError(
					'stale_revision',
					'Sequence changed while preparing export'
				);
			const projectID = editorSession.project.id;
			const { settings } = parseAgentExportOptions(
				args,
				exportable.project,
				exportable.durationInFrames
			);
			const preflight = await preflightActiveSequence(exportable, settings);
			if (!preflight.canExport)
				throw new EditorAgentOperationError(
					'export_blocked',
					`This export cannot start: ${preflight.checks
						.filter((check) => check.severity === 'error')
						.map((check) => check.id)
						.join(', ')}. export_preflight lists the details and fixes`
				);
			const { recordLastExportSettings } =
				await import('#lib/video-editor/export/render-ahead/last-export-settings.ts');
			recordLastExportSettings(projectID, {
				format: settings.format,
				codec: settings.codec ?? (settings.format === 'webm' ? 'vp9' : 'avc'),
				quality: settings.quality,
				width: settings.width,
				height: settings.height,
				canvasWidth: exportable.project.metadata.width,
				canvasHeight: exportable.project.metadata.height,
				subtitleMode: settings.subtitleMode
			});
			return {
				...startEditorExport(projectID, revision, async (signal, progress) => {
					const artifact = await renderVideoExport(exportable.project, {
						format: settings.format,
						codec: settings.codec,
						quality: settings.quality,
						width: settings.width,
						height: settings.height,
						subtitleMode: settings.subtitleMode,
						range: settings.range,
						storageWorkspaceId: context.storage === 'cloud' ? workspaceID : undefined,
						sequenceId: activeID ?? 'root',
						revision,
						signal,
						onProgress: (value) => progress(value.progress, value.phase)
					});
					const folderName =
						context.storage === 'local'
							? (() => {
									try {
										return connectedFolder().name;
									} catch {
										return undefined;
									}
								})()
							: undefined;
					const result = {
						project_id: projectID,
						sequence_id: activeID ?? 'root',
						revision,
						destination,
						file_name: artifact.fileName,
						saved_path: artifact.relPath,
						...(folderName && {
							folder: folderName,
							saved_location: `${folderName}/${artifact.relPath}`
						}),
						...(!folderName &&
							destination === 'project' && {
								saved_location: `browser project storage: ${artifact.relPath}`
							}),
						file_size: artifact.blob.size,
						storage: 'video_project_exports',
						render_path: artifact.renderPath,
						fallback_reason: artifact.fallbackReason ?? null,
						reencoded_seconds: artifact.reencodedSeconds,
						cached_seconds: artifact.cachedSeconds ?? 0,
						warnings: artifact.threadFallbackReason
							? [
									`The export workers were unavailable; rendered on the page (${artifact.threadFallbackReason})`
								]
							: []
					};
					if (destination === 'project') return result;
					progress(0.95, 'uploading');
					// Same upload as the editor's Send to OpenPost action.
					const uploaded = await sendToOpenPost({
						workspaceId: workspaceID!,
						blob: artifact.blob,
						fileName: artifact.fileName,
						signal
					});
					return {
						...result,
						storage: 'workspace_media',
						media_id: uploaded.mediaId
					};
				})
			};
		}
		case 'review_inspect': {
			const args = request.arguments;
			const projectID = editorSession.project.id;
			const asked = reviewStore.awaited;
			if (asked && typeof args.wait_ms === 'number' && Number.isFinite(args.wait_ms))
				await reviewStore.waitForAnswer(asked.id, Math.min(args.wait_ms, 50_000));
			// The person kept working while the question was open.
			const current = await videoAgentRevision();
			if (editorSession.project?.id !== projectID)
				throw new EditorAgentOperationError(
					'wrong_project',
					'They opened another project before they answered'
				);
			return {
				project_id: projectID,
				revision: current,
				...describeReview({ includeDone: args.include_done === true })
			};
		}
		case 'export_status':
		case 'export_cancel': {
			const args = request.arguments;
			if (args.project_id !== editorSession.project.id)
				throw new EditorAgentOperationError(
					'wrong_project',
					'Export project differs from the connected editor'
				);
			const exportID = exactString(args.export_id, 'export_id');
			const waitMs =
				typeof args.wait_ms === 'number' && Number.isFinite(args.wait_ms) ? args.wait_ms : 0;
			const job =
				request.operation === 'export_cancel'
					? cancelEditorExport(editorSession.project.id, exportID)
					: waitMs > 0
						? await waitForEditorExportStatus(editorSession.project.id, exportID, waitMs)
						: editorExportStatus(editorSession.project.id, exportID);
			if (!job)
				throw new EditorAgentOperationError(
					'missing_job',
					'Export job is unavailable in this browser session'
				);
			return { ...job };
		}
		case 'editor_history_undo':
		case 'editor_history_redo': {
			const args = request.arguments;
			if (args.project_id !== editorSession.project.id)
				throw new EditorAgentOperationError(
					'wrong_project',
					'Project changed while request was in flight'
				);
			if (args.expected_revision !== revision)
				throw new EditorAgentOperationError(
					'stale_revision',
					'Project changed before history operation'
				);
			const change = currentAgentChange();
			const state = agentHistoryState(change);
			const undo = request.operation === 'editor_history_undo';
			if (!change || (undo ? !state.canUndo : !state.canRedo))
				throw new EditorAgentOperationError(
					'history_conflict',
					`You have nothing left to ${undo ? 'undo' : 'redo'}: only your own steps can be, up to the last one the person made. Use video_edit instead.`
				);
			// One request can leave several history entries; they go back together.
			const nextTag = () =>
				(undo ? commandHistory.undoStack : commandHistory.redoStack).at(-1)?.command.payload
					?.agentRequest;
			const tag = nextTag();
			while (nextTag() === tag) {
				if (undo) commandHistory.undo();
				else commandHistory.redo();
			}
			const nextRevision = await videoAgentRevision();
			editorSession.scheduleAutosave();
			return {
				status: undo ? 'undone' : 'redone',
				before_revision: revision,
				after_revision: nextRevision,
				...editorSaveReceipt()
			};
		}
		case 'timeline_inspect': {
			const built = buildTimelineInspectResult({
				projectId: editorSession.project.id,
				revision,
				sequenceId: sequenceStore.activeSequenceId ?? 'root',
				fps: timelineStore.fps,
				tracks: timelineStore.tracks,
				stackedTrackSummaries: stackedTracks(),
				items: timelineStore.items,
				transitions: transitionsStore.list,
				markers: timelineStore.markers,
				args: request.arguments
			});
			return request.arguments.item_id ? $state.snapshot(built) : built;
		}
		case 'item_inspect': {
			const itemID = exactString(request.arguments.item_id, 'item_id');
			const frame =
				request.arguments.frame === undefined
					? undefined
					: exactInteger(request.arguments.frame, 'frame');
			return { project_id: editorSession.project.id, revision, ...inspectVideoItem(itemID, frame) };
		}
		case 'transcript_inspect': {
			const args = request.arguments;
			const offset = args.offset === undefined ? 0 : exactInteger(args.offset, 'offset');
			const full = wantsEverything(args.detail);
			const most = full ? 500 : MAX_TRANSCRIPT_PAGE_WORDS;
			const usual = full ? 200 : TRANSCRIPT_PAGE_WORDS;
			const limit = args.limit === undefined ? usual : exactInteger(args.limit, 'limit');
			if (limit < 1 || limit > most) invalid(`limit must be from 1 to ${most}`);
			return inspectVideoTranscript({
				itemId: args.item_id === undefined ? undefined : exactString(args.item_id, 'item_id'),
				words: args.words === undefined ? undefined : exactString(args.words, 'words'),
				offset,
				limit,
				full
			});
		}
		case 'editor_commands': {
			const args = request.arguments;
			const entries = agentCommandEntries(typeof args.query === 'string' ? args.query : '');
			const offset = args.offset === undefined ? 0 : exactInteger(args.offset, 'offset');
			const limit = args.limit === undefined ? 20 : exactInteger(args.limit, 'limit');
			if (limit < 1 || limit > 100) invalid('limit must be from 1 to 100');
			const page = entries.slice(offset, offset + limit);
			return {
				command_count: entries.length,
				offset,
				has_more: offset + limit < entries.length,
				commands: wantsEverything(args.detail) ? page : agentCommandLines(page)
			};
		}
		case 'style_capture':
			return {
				project_id: editorSession.project.id,
				revision,
				definition: observedStyle(
					timelineStore.items
						.filter((item) => item.type === 'text')
						.map((item) => ({
							font_family: item.fontFamily,
							font_asset_id: item.fontAssetId,
							font_size: item.fontSize,
							color: item.color,
							align: item.textAlign
						})),
					timelineStore.items
						.filter((item) => item.type === 'subtitle')
						.map((item) => ({
							font_family: item.fontFamily,
							font_asset_id: item.fontAssetId,
							font_size: item.fontSize,
							color: item.color,
							align: item.textAlign
						})),
					editorSession.project.id,
					revision
				)
			};
		case 'library_search':
		case 'library_inspect': {
			const args = request.arguments;
			const words = String(args.query ?? '')
				.toLocaleLowerCase()
				.split(/\s+/)
				.filter(Boolean);
			const entries = videoAgentLibrary()
				.filter((entry) => {
					if (request.operation === 'library_inspect') return entry.id === args.entry_id;
					if (args.kind !== undefined && entry.recipe.kind !== args.kind) return false;
					const text =
						`${entry.name} ${entry.collection} ${entry.recipe.kind} ${entry.id}`.toLocaleLowerCase();
					return (
						(!args.favorites_only || entry.favorite) && words.every((word) => text.includes(word))
					);
				})
				.toSorted((a, b) => Number(b.favorite) - Number(a.favorite));
			if (request.operation === 'library_inspect' && !entries.length)
				invalid('Library entry is unavailable on this device');
			const offset = args.offset === undefined ? 0 : exactInteger(args.offset, 'offset');
			const limit = args.limit === undefined ? 30 : exactInteger(args.limit, 'limit');
			if (limit < 1 || limit > 100) invalid('limit must be from 1 to 100');
			return {
				revision,
				entry_count: entries.length,
				offset,
				entries: await Promise.all(
					entries
						.slice(offset, offset + limit)
						.map((entry) => videoLibraryRecord(entry, request.operation === 'library_inspect'))
				),
				has_more: offset + limit < entries.length
			};
		}
		case 'library_save': {
			const args = request.arguments;
			if (
				args.project_id !== editorSession.project.id ||
				args.expected_revision !== revision ||
				(await changedSinceStart())
			)
				throw new EditorAgentOperationError(
					'stale_revision',
					'Project changed before library save'
				);
			const ids = (args.target_ids ?? []) as string[];
			if (!ids.length) invalid('Choose exact items to save');
			const recipe = await captureLibrarySelection(ids);
			if (await changedSinceStart())
				throw new EditorAgentOperationError(
					'stale_revision',
					'Project changed while capturing the selection'
				);
			const slots = (args.slots ?? []) as LibraryTextSlot[];
			const names = new Set<string>();
			for (const slot of slots) {
				if (
					names.has(slot.name) ||
					!recipe.project.timeline?.items.some(
						(item) => item.id === slot.target_id && item.type === 'text'
					)
				)
					invalid('Each slot needs a unique name and an exact selected text item');
				names.add(slot.name);
			}
			const id = crypto.randomUUID();
			await videoLibrary.save(exactString(args.name, 'name'), recipe, '', false, id, slots);
			const entry = videoAgentLibrary().find((entry) => entry.id === id)!;
			return {
				status: 'saved',
				entry: await videoLibraryRecord(entry, true),
				project_unchanged: true
			};
		}
		case 'library_apply': {
			const args = request.arguments;
			if (
				args.project_id !== editorSession.project.id ||
				args.expected_revision !== revision ||
				(await changedSinceStart())
			)
				throw new EditorAgentOperationError(
					'stale_revision',
					'Project changed before library apply'
				);
			const entry = videoAgentLibrary().find((entry) => entry.id === args.entry_id);
			if (!entry) invalid('Library entry is unavailable on this device');
			const record = await videoLibraryRecord(entry);
			if (record.version !== args.version || !record.available)
				invalid('Library entry changed or has unavailable sources; inspect it again');
			if (args.frame !== undefined && !args.track_id)
				invalid('Choose a track when specifying a placement frame');
			const fills = (args.fills ?? {}) as Record<string, string>;
			const slots = entry.slots ?? [];
			if (Object.keys(fills).some((name) => !slots.some((slot) => slot.name === name)))
				invalid('Unknown template slot');
			const segmenter = new Intl.Segmenter(undefined, {
				granularity: 'grapheme'
			});
			for (const slot of slots) {
				const text = fills[slot.name];
				if (!text?.trim() || Array.from(segmenter.segment(text)).length > slot.max_characters)
					invalid(
						`Slot ${slot.name} requires readable text within ${slot.max_characters} characters`
					);
				if (entry.recipe.kind !== 'selection') invalid('This entry does not support slots');
				const target = entry.recipe.project.timeline?.items.find(
					(item) => item.id === slot.target_id
				);
				if (!target) invalid('Template slot target is missing');
				const content = textContentPatch(target, text);
				target.text = content.text;
				target.textSpans = content.textSpans;
			}
			const ids = (args.target_ids ?? []) as string[];
			for (const id of ids) item(id);
			if ((entry.recipe.kind === 'selection' || entry.recipe.kind === 'timer') && ids.length)
				invalid('This recipe inserts new content; choose a placement instead of target IDs');
			if (
				(entry.recipe.kind === 'text' || entry.recipe.kind === 'text-style') &&
				ids.some((id) => item(id).type !== 'text')
			)
				invalid('Text styles require exact text items');
			const projectId = editorSession.project.id;
			const sequenceId = sequenceStore.activeSequenceId;
			const beforeTimeline = JSON.stringify(captureSnapshot());
			const beforeCommit = () => {
				if (
					editorSession.project?.id !== projectId ||
					sequenceStore.activeSequenceId !== sequenceId ||
					JSON.stringify(captureSnapshot()) !== beforeTimeline
				)
					throw new EditorAgentOperationError(
						'stale_revision',
						'Timeline changed while preparing library assets'
					);
				for (const id of ids) item(id);
			};
			let changedIDs: string[];
			if (entry.recipe.kind === 'transition') {
				if (ids.length !== 2) invalid('Choose exactly two adjacent video items');
				beforeCommit();
				const recipe = entry.recipe;
				changedIDs = execute(
					'EDITOR_AGENT_EDIT',
					() => {
						if (
							!addTransition(ids[0]!, ids[1]!, 'crossfade', undefined, {
								presentation: recipe.presentation,
								direction: recipe.direction
							})
						)
							invalid('These items cannot use this transition');
						return ids;
					},
					{ agentRequest: request.id }
				);
			} else {
				changedIDs = await runAsAgent(request.id, () =>
					applyLibraryEntry(entry, {
						selectedIds: ids,
						origin: 'agent',
						importAsset,
						placement: args.track_id
							? {
									from: exactInteger(args.frame ?? timelineStore.currentFrame, 'frame'),
									trackId: exactString(args.track_id, 'track_id')
								}
							: undefined,
						beforeCommit
					})
				);
			}
			const nextRevision = await videoAgentRevision();
			if (nextRevision !== revision) {
				editorSession.scheduleAutosave();
				recordAgentChange(request.id, revision, nextRevision);
			}
			return {
				status: nextRevision === revision ? 'no_change' : 'committed',
				before_revision: revision,
				after_revision: nextRevision,
				changed_ids: changedIDs.length ? changedIDs : ids,
				library_id: entry.id,
				library_version: record.version,
				undo_available: nextRevision !== revision && commandHistory.canUndo
			};
		}
		case 'video_edit': {
			const args = request.arguments;
			if (args.project_id !== editorSession.project.id)
				throw new EditorAgentOperationError(
					'wrong_project',
					'Project changed while request was in flight'
				);
			if (args.expected_revision !== revision)
				throw new EditorAgentOperationError(
					'stale_revision',
					`Expected ${args.expected_revision}, current revision is ${revision}`
				);
			const review = editorSession.project.review;
			const { changedIDs, results, stopped } = await runVideoBatch(
				request.id,
				args.actions,
				args.sequence_id
			);
			const nextRevision = await videoAgentRevision();
			const reviewChanged = editorSession.project?.review !== review;
			if (nextRevision !== revision) {
				editorSession.scheduleAutosave();
				recordAgentChange(request.id, revision, nextRevision);
			}
			const done = nextRevision === revision && !reviewChanged ? 'no_change' : 'committed';
			return {
				status: stopped ? 'stopped' : done,
				...stopped,
				before_revision: revision,
				after_revision: nextRevision,
				...changedIDsReceipt(changedIDs),
				...editorSaveReceipt(),
				...sheetOf(results),
				...(args.preview === true && !stopped && (await pictureOfEdit(changedIDs, nextRevision)))
			};
		}
		case 'media_search': {
			const query = exactString(request.arguments.query, 'query');
			return searchSourceSpeech(query, revision);
		}
		case 'media_analyze': {
			const args = request.arguments;
			if (args.project_id !== editorSession.project.id || args.expected_revision !== revision)
				throw new EditorAgentOperationError(
					'stale_revision',
					'Analysis target or revision changed'
				);
			const mediaID = exactString(args.media_id, 'media_id');
			const media = mediaPool.get(mediaID);
			if (!media)
				throw new EditorAgentOperationError('missing_source', `Media ${mediaID} is unavailable`);
			const blocker = sourceTranscriptionBlocker(media);
			if (blocker)
				throw new EditorAgentOperationError('unsupported', transcriptionBlockerReason(blocker));
			const existing = await sourceAnalysisStatus(mediaID);
			if (existing.status === 'running' || existing.status === 'completed') return existing;
			const projectID = editorSession.project.id;
			analysisJobs.set(mediaID, { projectID, status: 'running' });
			void transcriptionService.enqueueMedia(mediaID, defaultTranscriptionSelection()).then(
				() => {
					const job = analysisJobs.get(mediaID);
					if (job?.projectID === projectID) job.status = 'completed';
				},
				(error: unknown) => {
					const job = analysisJobs.get(mediaID);
					if (job?.projectID === projectID) {
						job.status =
							error instanceof Error && error.name === 'AbortError' ? 'cancelled' : 'failed';
						job.error = error instanceof Error ? error.message : String(error);
					}
				}
			);
			return {
				media_id: mediaID,
				status: 'running',
				analysis_type: 'source_transcript',
				project_id: projectID,
				revision,
				cancellation: 'media_analysis_cancel'
			};
		}
		case 'media_analysis_status': {
			const mediaID = exactString(request.arguments.media_id, 'media_id');
			return sourceAnalysisStatus(mediaID);
		}
		case 'media_analysis_cancel': {
			const mediaID = exactString(request.arguments.media_id, 'media_id');
			const job = analysisJobs.get(mediaID);
			if (job?.projectID !== editorSession.project.id || job.status !== 'running')
				throw new EditorAgentOperationError(
					'missing_job',
					'No running source analysis exists for this media'
				);
			if (!transcriptionService.cancelForMedia(mediaID))
				throw new EditorAgentOperationError(
					'missing_job',
					'Source analysis is no longer cancellable'
				);
			return { media_id: mediaID, status: 'cancelling' };
		}
		case 'media_library': {
			const offset =
				request.arguments.offset === undefined
					? 0
					: exactInteger(request.arguments.offset, 'offset');
			const limit =
				request.arguments.limit === undefined
					? 100
					: exactInteger(request.arguments.limit, 'limit');
			if (limit < 1 || limit > 100) invalid('limit must be from 1 to 100');
			const entries = mediaPool.order.filter((id) => !mediaPool.get(id)?.tags.includes('font'));
			return {
				project_id: editorSession.project.id,
				revision,
				offset,
				media_count: entries.length,
				has_more: offset + limit < entries.length,
				media: entries.slice(offset, offset + limit).map((id) => {
					const entry = mediaPool.entry(id)!;
					const media = entry.media;
					return {
						media_id: id,
						file_name: media.fileName,
						mime_type: media.mimeType,
						duration_seconds: media.duration,
						width_px: media.width,
						height_px: media.height,
						fps: media.fps,
						codec: media.codec,
						has_audio: media.hasAudio,
						recorded_at: media.recordedAt,
						storage_type: media.storageType,
						preparation_status: entry.status,
						used_on_active_sequence: timelineStore.items.filter((item) => item.mediaId === id)
							.length
					};
				})
			};
		}
		case 'media_inspect': {
			const mediaID = exactString(request.arguments.media_id, 'media_id');
			const offset =
				request.arguments.offset === undefined
					? 0
					: exactInteger(request.arguments.offset, 'offset');
			const limit =
				request.arguments.limit === undefined
					? 100
					: exactInteger(request.arguments.limit, 'limit');
			if (limit < 1 || limit > 200) invalid('limit must be from 1 to 200');
			return inspectSource(mediaID, offset, limit);
		}
		case 'media_frame': {
			const mediaID = exactString(request.arguments.media_id, 'media_id');
			const seconds = request.arguments.time_seconds;
			if (typeof seconds !== 'number') invalid('time_seconds must be a number');
			const result = await renderSourceFrame(mediaID, seconds, revision);
			if (await changedSinceStart())
				throw new EditorAgentOperationError(
					'stale_revision',
					'Sequence changed while decoding source frame'
				);
			return result;
		}
		case 'media_storyboard': {
			const args = request.arguments;
			const mediaID = exactString(args.media_id, 'media_id');
			const media = mediaPool.get(mediaID);
			if (!media)
				throw new EditorAgentOperationError('missing_source', `Media ${mediaID} is unavailable`);
			const result = await renderSourceStoryboard(media, args);
			if (await changedSinceStart())
				throw new EditorAgentOperationError(
					'stale_revision',
					'Sequence changed while decoding storyboard'
				);
			return result;
		}
		case 'audio_analyze': {
			const args = request.arguments;
			const mediaID = exactString(args.media_id, 'media_id');
			const media = mediaPool.get(mediaID);
			if (!media)
				throw new EditorAgentOperationError('missing_source', `Media ${mediaID} is unavailable`);
			const blocker = sourceTranscriptionBlocker(media);
			if (blocker)
				throw new EditorAgentOperationError('unsupported', transcriptionBlockerReason(blocker));
			return analyzeAudioForAgent(media, args);
		}
		case 'media_overview': {
			return mediaOverviewForAgent(request.arguments, transcriptStorage());
		}
		case 'media_parts': {
			const args = request.arguments;
			const mediaID = exactString(args.media_id, 'media_id');
			const media = mediaPool.get(mediaID);
			if (!media)
				throw new EditorAgentOperationError('missing_source', `Media ${mediaID} is unavailable`);
			if (!media.mimeType.startsWith('video/'))
				throw new EditorAgentOperationError('unsupported', 'media_parts requires a video source');
			return mediaPartsForAgent(media, args);
		}
		case 'scene_analyze': {
			const args = request.arguments;
			if (args.project_id !== editorSession.project.id || args.expected_revision !== revision)
				throw new EditorAgentOperationError(
					'stale_revision',
					'Visual analysis target or revision changed'
				);
			const mediaID = exactString(args.media_id, 'media_id');
			const media = mediaPool.get(mediaID);
			if (!media)
				throw new EditorAgentOperationError('missing_source', `Media ${mediaID} is unavailable`);
			if (!isSceneAnalyzableMedia(media))
				throw new EditorAgentOperationError(
					'unsupported',
					'Visual scene analysis requires video or image media'
				);
			const existing = await currentSceneAnalysis(mediaID);
			if (existing?.captionModel && existing.scenes.every((scene) => scene.text.trim()))
				return {
					media_id: mediaID,
					status: 'completed',
					...sceneSummary(existing)
				};
			if (!sceneBrowser.progress(mediaID)) {
				const key = sceneJobKey(mediaID);
				cancelledSceneJobs.delete(key);
				void sceneBrowser
					.analyze(media)
					.then(() => cancelledSceneJobs.delete(key))
					.catch(() => {});
			}
			return {
				media_id: mediaID,
				status: 'running',
				progress: sceneBrowser.progress(mediaID) ?? null
			};
		}
		case 'scene_analysis_status': {
			const mediaID = exactString(request.arguments.media_id, 'media_id');
			const analysis = await currentSceneAnalysis(mediaID);
			const progress = sceneBrowser.progress(mediaID);
			let status = 'unavailable';
			if (progress) status = 'running';
			else if (cancelledSceneJobs.has(sceneJobKey(mediaID))) status = 'cancelled';
			else if (sceneBrowser.error(mediaID)) status = 'failed';
			else if (analysis)
				status =
					analysis.captionModel && analysis.scenes.every((scene) => scene.text.trim())
						? 'completed'
						: 'partial';
			return {
				media_id: mediaID,
				status,
				progress: progress ?? null,
				error: sceneBrowser.error(mediaID) ?? null,
				analysis: analysis ? sceneSummary(analysis) : null
			};
		}
		case 'scene_analysis_cancel': {
			if (request.arguments.project_id !== editorSession.project.id)
				throw new EditorAgentOperationError(
					'wrong_project',
					'Project changed while cancelling visual analysis'
				);
			const mediaID = exactString(request.arguments.media_id, 'media_id');
			if (!mediaPool.get(mediaID))
				throw new EditorAgentOperationError('missing_source', `Media ${mediaID} is unavailable`);
			const running = Boolean(sceneBrowser.progress(mediaID));
			if (running) {
				cancelledSceneJobs.add(sceneJobKey(mediaID));
				sceneBrowser.cancel(mediaID);
			}
			return {
				media_id: mediaID,
				status: running ? 'cancel_requested' : 'no_change'
			};
		}
		case 'scene_inspect': {
			const mediaID = exactString(request.arguments.media_id, 'media_id');
			const offset =
				request.arguments.offset === undefined
					? 0
					: exactInteger(request.arguments.offset, 'offset');
			const limit =
				request.arguments.limit === undefined ? 30 : exactInteger(request.arguments.limit, 'limit');
			if (limit < 1 || limit > 100) invalid('limit must be from 1 to 100');
			const analysis = await currentSceneAnalysis(mediaID);
			if (!analysis)
				return {
					media_id: mediaID,
					status: 'unavailable',
					scenes: [],
					coverage: 'not_analyzed'
				};
			return {
				media_id: mediaID,
				status: 'available',
				...sceneSummary(analysis),
				scenes: analysis.scenes.slice(offset, offset + limit).map((scene) => ({
					scene_id: scene.id,
					start_seconds: scene.startSec,
					end_seconds: scene.endSec,
					sample_seconds: scene.timeSec,
					caption: scene.text || null,
					visual_description: scene.sceneData ?? null
				})),
				offset,
				has_more: offset + limit < analysis.scenes.length
			};
		}
		case 'scene_search': {
			const query = exactString(request.arguments.query, 'query');
			const mediaID =
				request.arguments.media_id === undefined
					? null
					: exactString(request.arguments.media_id, 'media_id');
			const limit =
				request.arguments.limit === undefined ? 20 : exactInteger(request.arguments.limit, 'limit');
			if (limit < 1 || limit > 50) invalid('limit must be from 1 to 50');
			const sources = mediaID
				? [mediaID]
				: mediaPool.mediaList.filter(isSceneAnalyzableMedia).map((media) => media.id);
			const analyses = await Promise.all(sources.map((id) => currentSceneAnalysis(id)));
			const missingMediaIDs = sources.filter((_id, index) => !analyses[index]);
			const captionGapMediaIDs = sources.filter((_id, index) =>
				analyses[index]?.scenes.some((scene) => !scene.text.trim())
			);
			const scenes = analyses.flatMap(
				(analysis, index) =>
					analysis?.scenes.map((scene) => ({
						id: scene.id,
						mediaId: scene.mediaId,
						mediaFileName: mediaPool.get(sources[index]!)?.fileName ?? scene.mediaId,
						timeSec: scene.timeSec,
						text: scene.text
					})) ?? []
			);
			const byID = new Map(
				analyses.flatMap(
					(analysis) =>
						analysis?.scenes.map((scene) => [scene.id, { scene, analysis }] as const) ?? []
				)
			);
			const matches = rankScenes(query, scenes)
				.slice(0, limit)
				.map((match) => {
					const evidence = byID.get(match.id)!;
					return {
						scene_id: match.id,
						media_id: match.mediaId,
						score: match.score,
						caption: match.text,
						start_seconds: evidence.scene.startSec,
						end_seconds: evidence.scene.endSec,
						sample_seconds: evidence.scene.timeSec,
						analysis_version: sceneVersion(evidence.analysis)
					};
				});
			return {
				query,
				ranker: 'keyword_fuzzy',
				matches,
				analyzed_media_ids: sources.filter((_id, index) => analyses[index]),
				missing_analysis_media_ids: missingMediaIDs,
				missing_caption_media_ids: captionGapMediaIDs,
				coverage:
					missingMediaIDs.length || captionGapMediaIDs.length ? 'partial' : 'analyzed_scenes_only',
				limitations:
					'Scene captions and boundaries are sampled; no search result can prove an event absent between samples.'
			};
		}
		default:
			throw new EditorAgentOperationError(
				'unsupported',
				`Unsupported video request ${request.operation}`
			);
	}
}
