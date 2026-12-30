import { UserFacingError, abortError, isAbortError, toUserMessage } from '#lib/errors.ts';
import { mediaPool } from '../media/pool.svelte';
import { mediaTaskId, mediaTasks, type MediaTask } from '../media/media-tasks.svelte';
import { resolveMediaBlob } from '../media/resolve-media-blob';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { TimelineItem } from '../project/types';
import {
	captureSourceTranscriptStorage,
	type SourceTranscriptStorage,
	deleteSourceTranscript,
	getSourceTranscript,
	saveSourceTranscript,
	sourceTranscriptMatchesMedia,
	sourceTranscriptMatchesSelection,
	type SourceTranscript
} from '../workspace-fs/source-transcripts';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { m } from '#lib/paraglide/messages.js';
import type { TranscriptWord } from './cues';
import type {
	ResolvedTranscriptionEngine,
	TranscribeOptions,
	TranscribeProgress,
	TranscriptionSelection
} from '@openpost/editor-shared/transcript';
import {
	addGeneratedSubtitleItem,
	captureTranscriptionSource,
	resyncTranscriptCaptions,
	transcribeSource,
	type GeneratedCaptionCanvas,
	type TranscriptionSourceSnapshot
} from './transcribe-action';
import { isTranscriptionOutOfMemoryError } from './transcription-errors';
import { DEFAULT_TRANSCRIPTION_MODEL } from './engine/models';
import { analyzeAudioBlob } from '@openpost/editor-shared/audio';
import type { SourceRange } from '../timeline/source-range';
import {
	coversWindow,
	intersectSourceRanges,
	mergeSourceRanges,
	mergeTranscriptWindow,
	normalizeTranscriptWords,
	subtractSourceRanges,
	wordsInSourceWindow
} from './source-transcript-model';
import {
	fitWordsToSpeech,
	speechInWindow,
	storedTranscriptCoverage,
	transcriptCoverage,
	type TranscriptCoverage
} from './speech-coverage';
import { wordsOnSounds } from './word-sounds';
import { editorSession } from '../editor.svelte';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { editorSettings } from '../settings/editor-settings.svelte';

export type TranscriptionJobStatus = 'queued' | 'running' | 'cancelling';

export interface TranscriptionJobView {
	id: string;
	itemId: string;
	mediaId: string;
	label: string;
	status: TranscriptionJobStatus;
	progress: TranscribeProgress | null;
	backend: 'webgpu' | 'wasm' | null;
	fallback: ResolvedTranscriptionEngine | null;
}

export interface TranscriptionResult {
	sourceItemId: string;
	/** The caption layer made or refreshed from this pass; null when captions were not asked for. */
	subtitleItemId: string | null;
	/** How much detected speech has words. Null when the audio could not be analyzed. */
	coverage: TranscriptCoverage | null;
}

export interface TranscriptionServiceDependencies {
	resolveSource: (media: MediaMetadata) => Promise<Blob>;
	transcribe: (file: File, options: TranscribeOptions) => Promise<TranscriptWord[]>;
	getSourceTranscript: typeof getSourceTranscript;
	saveSourceTranscript: typeof saveSourceTranscript;
	deleteSourceTranscript: typeof deleteSourceTranscript;
	getCanvas?: () => GeneratedCaptionCanvas;
	getStorage?: () => SourceTranscriptStorage;
	/** Quiet ranges of the media's audio signal, in source seconds. */
	detectQuietRanges?: (file: Blob, signal: AbortSignal) => Promise<SourceRange[]>;
}

/** Audio-level analysis shared with cleanup: quiet means below speech level for 0.4 s or more. */
function detectQuietRanges(file: Blob, signal: AbortSignal): Promise<SourceRange[]> {
	return analyzeAudioBlob(file, {
		mode: 'signal',
		autoThresholds: true,
		minSilenceMs: 400,
		minAudioMs: 80,
		paddingStartMs: 0,
		paddingEndMs: 0,
		smoothingMs: 50,
		windowMs: 20,
		signal
	});
}

/** How one clip asks to be transcribed. */
export interface ClipTranscriptionOptions {
	/** Make or refresh the clip's caption layer from the words. Defaults to true. */
	captions?: boolean;
	/** Transcribe again even when the stored transcript already covers the clip. */
	force?: boolean;
	/** Transcribe the whole recording, shared by every clip that asks for the same. */
	wholeRecording?: boolean;
}

/** Starting the model again for another clip takes about as long as this much sound. */
const START_COST_SECONDS = 45;

/**
 * Recordings whose clips are quicker to transcribe in one pass over the whole file than one by
 * one. An edited lecture has hundreds of pieces of the same recording.
 */
export function recordingsWorthOnePass(
	clips: readonly { mediaId: string; seconds: number }[],
	duration: (mediaId: string) => number
): Set<string> {
	const cost = new Map<string, number>();
	for (const clip of clips)
		cost.set(clip.mediaId, (cost.get(clip.mediaId) ?? 0) + START_COST_SECONDS + clip.seconds);
	return new Set(
		[...cost]
			.filter(([mediaId, seconds]) => seconds > START_COST_SECONDS + duration(mediaId))
			.map(([mediaId]) => mediaId)
	);
}

interface TranscriptionTarget {
	id: string;
	item: TimelineItem;
	source: TranscriptionSourceSnapshot;
	captions: boolean;
	taskId: string;
	taskRevision: number;
	promise: Promise<TranscriptionResult>;
	resolve: (result: TranscriptionResult) => void;
	reject: (error: Error) => void;
}

interface SourceTranscriptionTarget {
	id: string;
	mediaId: string;
	taskId: string;
	taskRevision: number;
	promise: Promise<SourceTranscript>;
	resolve: (transcript: SourceTranscript) => void;
	reject: (error: Error) => void;
}

/** Minimum job window length before periodic mid-run checkpoints are written. */
const CHECKPOINT_MIN_WINDOW_SECONDS = 120;
/** Minimum newly covered media seconds between periodic checkpoints. */
const CHECKPOINT_INTERVAL_AUDIO_SECONDS = 60;
/** Minimum wall-clock time between periodic checkpoints. */
const CHECKPOINT_INTERVAL_WALL_MS = 15_000;
/** Pre-roll overlap when resuming a partial transcript so boundary words stay intact. */
const RESUME_OVERLAP_SECONDS = 2;
/** Uncovered slivers shorter than this are rounding noise and do not trigger re-transcription. */
const RESUME_MIN_GAP_SECONDS = 0.5;

interface QueuedTranscriptionJob {
	id: string;
	requestKey: string;
	storage: SourceTranscriptStorage;
	media: MediaMetadata;
	selection: TranscriptionSelection;
	sourceStartSeconds: number;
	sourceEndSeconds: number;
	force: boolean;
	/** Audio stream the clip plays; the primary stream when absent. */
	audioStreamIndex?: number;
	controller: AbortController;
	status: Extract<TranscriptionJobStatus, 'queued' | 'running'>;
	progress: TranscribeProgress | null;
	backend: 'webgpu' | 'wasm' | null;
	fallback: ResolvedTranscriptionEngine | null;
	targets: Map<string, TranscriptionTarget>;
	sourceTarget: SourceTranscriptionTarget | null;
}

const DEFAULT_DEPENDENCIES: TranscriptionServiceDependencies = {
	resolveSource: resolveMediaBlob,
	transcribe: transcribeSource,
	getSourceTranscript,
	saveSourceTranscript,
	deleteSourceTranscript,
	getStorage: () => captureSourceTranscriptStorage(editorSession.storageWorkspaceId),
	getCanvas: () => ({
		width: sequenceStore.activeWidth ?? editorSession.project?.metadata.width ?? 1920,
		height: sequenceStore.activeHeight ?? editorSession.project?.metadata.height ?? 1080
	}),
	detectQuietRanges
};

function requestKey(
	mediaId: string,
	sourceStartSeconds: number,
	sourceEndSeconds: number,
	selection: TranscriptionSelection,
	audioStreamIndex?: number
): string {
	return JSON.stringify([
		mediaId,
		audioStreamIndex ?? null,
		sourceStartSeconds,
		sourceEndSeconds,
		selection.model,
		selection.language ?? 'auto',
		selection.quantization
	]);
}

export type SourceTranscriptStatus = 'loading' | 'idle' | 'ready';

export function sourceTranscriptionTaskId(mediaId: string): string {
	return mediaTaskId('transcription', `source:${mediaId}`);
}

export type SourceTranscriptionBlocker = 'not_audio_or_video' | 'no_audio' | 'unsupported_audio';

type TranscriptionEligibilityInput = Pick<
	MediaMetadata,
	'mimeType' | 'hasAudio' | 'audioCodecSupported'
>;

/** Why a media file cannot be transcribed, or null when it can. Unknown audio facts do not block. */
export function sourceTranscriptionBlocker(
	media: TranscriptionEligibilityInput
): SourceTranscriptionBlocker | null {
	if (!media.mimeType.startsWith('audio/') && !media.mimeType.startsWith('video/'))
		return 'not_audio_or_video';
	if (media.hasAudio === false) return 'no_audio';
	if (media.audioCodecSupported === false) return 'unsupported_audio';
	return null;
}

export function canTranscribeMedia(media: TranscriptionEligibilityInput): boolean {
	return sourceTranscriptionBlocker(media) === null;
}

/** The model, language and quantization chosen in editor settings. */
export function defaultTranscriptionSelection(): TranscriptionSelection {
	return {
		model: editorSettings.defaultTranscriptionModel,
		language: editorSettings.defaultTranscriptionLanguage || undefined,
		quantization: editorSettings.defaultTranscriptionQuantization
	};
}

function sourceTranscriptionBlockerMessage(blocker: SourceTranscriptionBlocker): string {
	if (blocker === 'not_audio_or_video') return m.video_editor_transcribe_media_only();
	if (blocker === 'no_audio') return m.video_editor_transcribe_no_audio();
	return m.video_editor_transcribe_unsupported_audio();
}

export class TranscriptionService {
	private readonly pending: QueuedTranscriptionJob[] = [];
	private readonly jobsByRequestKey = new Map<string, QueuedTranscriptionJob>();
	private readonly targetByItemId = new Map<
		string,
		{ job: QueuedTranscriptionJob; target: TranscriptionTarget }
	>();
	private readonly targetByMediaId = new Map<
		string,
		{ job: QueuedTranscriptionJob; target: SourceTranscriptionTarget }
	>();
	private readonly pendingClipEnqueues = new Map<
		string,
		{ requestKey: string; promise: Promise<TranscriptionResult> }
	>();
	private readonly sourceTranscriptLoads = new Map<string, Promise<SourceTranscript | null>>();
	private active: QueuedTranscriptionJob | null = null;
	private storage: SourceTranscriptStorage | null = null;
	private failures = $state<Record<string, string>>({});
	private coverageByItem = $state<Record<string, TranscriptCoverage>>({});
	private resetting = false;
	private resetGeneration = 0;
	private state = $state<Record<string, TranscriptionJobView>>({});
	private sourceTranscriptState = $state.raw<
		Record<string, { status: SourceTranscriptStatus; transcript?: SourceTranscript }>
	>({});

	private setSourceTranscriptEntry(
		mediaId: string,
		entry: { status: SourceTranscriptStatus; transcript?: SourceTranscript }
	): void {
		const previous = this.sourceTranscriptState[mediaId];
		if (previous?.status === entry.status && previous?.transcript === entry.transcript) return;
		this.sourceTranscriptState = { ...this.sourceTranscriptState, [mediaId]: entry };
	}

	constructor(
		private readonly dependencies: TranscriptionServiceDependencies = DEFAULT_DEPENDENCIES
	) {}

	get jobs(): TranscriptionJobView[] {
		return Object.values(this.state);
	}

	jobForItem(itemId: string): TranscriptionJobView | undefined {
		return this.jobs.find((job) => job.itemId === itemId);
	}

	errorForItem(itemId: string): string | undefined {
		return this.failures[itemId];
	}

	/** The last transcription of this clip, when detected speech is missing from its text. */
	incompleteCoverageForItem(itemId: string): TranscriptCoverage | undefined {
		return this.coverageByItem[itemId];
	}

	/** Words of a media file's stored transcript, once loaded. Reactive. */
	storedTranscript(mediaId: string): SourceTranscript | undefined {
		const state = this.sourceTranscriptState[mediaId];
		return state?.status === 'ready' ? state.transcript : undefined;
	}

	/** Coverage of the whole stored transcript of a media file, or null when unknown. */
	mediaCoverage(mediaId: string): TranscriptCoverage | null {
		const transcript = this.storedTranscript(mediaId);
		const media = mediaPool.get(mediaId);
		if (!transcript || !media) return null;
		return storedTranscriptCoverage(transcript, { start: 0, end: Math.max(0, media.duration) });
	}

	/**
	 * Replace a media file's words after a text correction. A transcript rebuilt from captions
	 * passes the caption windows it covers; a stored transcript keeps its own.
	 */
	async saveCorrectedWords(
		mediaId: string,
		words: TranscriptWord[],
		derivedCoverage: SourceRange[] = []
	): Promise<SourceTranscript> {
		const media = mediaPool.get(mediaId);
		if (!media) throw new UserFacingError(m.video_editor_transcribe_select_media());
		const storage = this.captureStorage();
		const generation = this.resetGeneration;
		const current = this.storedTranscript(mediaId) ?? (await this.loadSourceTranscript(media));
		const transcript = await this.dependencies.saveSourceTranscript({
			media,
			selection: current
				? {
						model: current.model,
						language: current.language,
						quantization: current.quantization
					}
				: { model: DEFAULT_TRANSCRIPTION_MODEL, quantization: 'hybrid' },
			resolvedModel: current?.resolvedModel ?? DEFAULT_TRANSCRIPTION_MODEL,
			words,
			coveredRanges: current
				? (current.coveredRanges ?? [{ start: 0, end: Math.max(0, media.duration) }])
				: derivedCoverage,
			speechRanges: current?.speechRanges,
			createdAt: current?.createdAt,
			storage
		});
		if (generation === this.resetGeneration)
			this.setSourceTranscriptEntry(mediaId, { status: 'ready', transcript });
		return transcript;
	}

	/** Give another version of a recording its words, which are spoken at the same moments. */
	async shareTranscript(mediaId: string, versionId: string): Promise<void> {
		const media = mediaPool.get(mediaId);
		const version = mediaPool.get(versionId);
		if (!media || !version || mediaId === versionId) return;
		const current = this.storedTranscript(mediaId) ?? (await this.loadSourceTranscript(media));
		if (!current || this.storedTranscript(versionId)) return;
		if (await this.loadSourceTranscript(version)) return;
		const generation = this.resetGeneration;
		const transcript = await this.dependencies.saveSourceTranscript({
			media: version,
			selection: {
				model: current.model,
				language: current.language,
				quantization: current.quantization
			},
			resolvedModel: current.resolvedModel,
			words: current.words,
			coveredRanges: current.coveredRanges ?? [{ start: 0, end: Math.max(0, media.duration) }],
			speechRanges: current.speechRanges,
			storage: this.captureStorage()
		});
		if (generation === this.resetGeneration)
			this.setSourceTranscriptEntry(versionId, { status: 'ready', transcript });
	}

	queuePosition(viewId: string): number | null {
		const index = this.pending.findIndex((job) => job.targets.has(viewId));
		return index < 0 ? null : index + 1;
	}

	sourceTranscriptStatus(mediaId: string): SourceTranscriptStatus {
		return this.sourceTranscriptState[mediaId]?.status ?? 'loading';
	}

	hydrateSourceTranscript(mediaId: string): Promise<SourceTranscript | null> {
		const media = mediaPool.get(mediaId);
		if (!media) return Promise.resolve(null);
		return this.loadSourceTranscript(media);
	}

	enqueue(
		itemId: string,
		selection: TranscriptionSelection,
		options: ClipTranscriptionOptions = {}
	): Promise<TranscriptionResult> {
		const item = timelineStore.itemById.get(itemId);
		const media = item?.mediaId ? mediaPool.get(item.mediaId) : undefined;
		if (!item || !media)
			return Promise.reject(new UserFacingError(m.video_editor_transcribe_select_media()));
		if (item.type !== 'audio' && item.type !== 'video') {
			return Promise.reject(new UserFacingError(m.video_editor_transcribe_media_only()));
		}
		if (media.hasAudio === false)
			return Promise.reject(new UserFacingError(m.video_editor_transcribe_no_audio()));
		if (media.audioCodecSupported === false) {
			return Promise.reject(new UserFacingError(m.video_editor_transcribe_unsupported_audio()));
		}
		this.captureStorage();
		const source = captureTranscriptionSource(item);
		const window = options.wholeRecording
			? { start: 0, end: Math.max(0, media.duration) }
			: { start: source.sourceStartSeconds, end: source.sourceEndSeconds };
		const key = requestKey(
			source.mediaId,
			window.start,
			window.end,
			selection,
			item.audioStreamIndex
		);
		const currentTarget = this.targetByItemId.get(itemId);
		if (currentTarget) {
			return currentTarget.job.requestKey === key
				? currentTarget.target.promise
				: Promise.reject(new UserFacingError(m.video_editor_transcribe_already_queued()));
		}
		const pendingEnqueue = this.pendingClipEnqueues.get(itemId);
		if (pendingEnqueue) {
			return pendingEnqueue.requestKey === key
				? pendingEnqueue.promise
				: Promise.reject(new UserFacingError(m.video_editor_transcribe_already_queued()));
		}

		delete this.failures[itemId];
		delete this.coverageByItem[itemId];
		const generation = this.resetGeneration;
		const promise = this.enqueueAfterSourceCheck(
			item,
			media,
			source,
			window,
			selection,
			key,
			generation,
			options
		);
		this.pendingClipEnqueues.set(itemId, { requestKey: key, promise });
		void promise.then(
			() => this.clearPendingClipEnqueue(itemId, promise),
			(error: Error | string) => {
				this.clearPendingClipEnqueue(itemId, promise);
				if (generation === this.resetGeneration && !isAbortError(error)) {
					this.failures[itemId] = toUserMessage(error, m.video_editor_transcribe_failed());
				}
			}
		);
		return promise;
	}

	enqueueMedia(
		mediaId: string,
		selection: TranscriptionSelection,
		options: { force?: boolean } = {}
	): Promise<SourceTranscript> {
		const media = mediaPool.get(mediaId);
		if (!media)
			return Promise.reject(new UserFacingError(m.video_editor_transcribe_select_media()));
		const blocker = sourceTranscriptionBlocker(media);
		if (blocker)
			return Promise.reject(new UserFacingError(sourceTranscriptionBlockerMessage(blocker)));
		this.captureStorage();
		const sourceStartSeconds = 0;
		const sourceEndSeconds = Math.max(0, media.duration);
		const key = requestKey(media.id, sourceStartSeconds, sourceEndSeconds, selection);
		const current = this.targetByMediaId.get(media.id);
		if (current) {
			return current.job.requestKey === key
				? current.target.promise
				: Promise.reject(new UserFacingError(m.video_editor_transcribe_already_queued()));
		}

		let job = this.jobsByRequestKey.get(key);
		const isNewJob = job === undefined;
		if (!job) {
			job = this.createJob(
				media,
				selection,
				sourceStartSeconds,
				sourceEndSeconds,
				key,
				undefined,
				options.force === true
			);
			this.jobsByRequestKey.set(key, job);
		}
		const target = this.createSourceTarget(job);
		if (isNewJob) {
			this.pending.push(job);
			void this.drain();
		}
		return target.promise;
	}

	/** The running, queued or cancelling whole-file transcription of a media file. */
	sourceTranscriptionTask(mediaId: string): MediaTask | undefined {
		return mediaTasks.get(sourceTranscriptionTaskId(mediaId));
	}

	cancelForMedia(mediaId: string): boolean {
		const owned = this.targetByMediaId.get(mediaId);
		if (!owned) return false;
		const { job, target } = owned;
		if (job.targets.size > 0) {
			this.settleSourceTarget(job, target, abortError('Transcription cancelled'));
			return true;
		}
		if (this.active?.id === job.id) {
			mediaTasks.update(
				target.taskId,
				{ status: 'cancelling', stage: 'cancelling' },
				target.taskRevision
			);
			job.controller.abort();
			return true;
		}
		this.removePendingJob(job);
		void this.finishJob(job, abortError('Transcription cancelled'));
		return true;
	}

	async deleteMediaTranscript(mediaId: string): Promise<void> {
		const storage = this.captureStorage();
		const generation = this.resetGeneration;
		await this.dependencies.deleteSourceTranscript(mediaId, storage);
		if (generation !== this.resetGeneration) return;
		this.setSourceTranscriptEntry(mediaId, { status: 'idle' });
	}

	cancelForItem(itemId: string): boolean {
		const owned = this.targetByItemId.get(itemId);
		if (!owned) return false;
		const { job, target } = owned;
		if (job.targets.size > 1 || job.sourceTarget) {
			job.targets.delete(target.id);
			this.settleTarget(job, target, abortError('Transcription cancelled'));
			return true;
		}
		if (this.active?.id === job.id) {
			this.updateTargetView(target, { status: 'cancelling' });
			mediaTasks.update(
				target.taskId,
				{ status: 'cancelling', stage: 'cancelling' },
				target.taskRevision
			);
			job.controller.abort();
			return true;
		}
		this.removePendingJob(job);
		void this.finishJob(job, abortError('Transcription cancelled'));
		return true;
	}

	reset(): void {
		this.failures = {};
		this.coverageByItem = {};
		this.resetting = true;
		this.resetGeneration += 1;
		for (const job of [...this.pending])
			void this.finishJob(job, abortError('Transcription cancelled'));
		this.pending.length = 0;
		const active = this.active;
		active?.controller.abort();
		if (active) void this.finishJob(active, abortError('Transcription cancelled'));
		this.pendingClipEnqueues.clear();
		this.sourceTranscriptLoads.clear();
		this.sourceTranscriptState = {};
		this.storage = null;
		this.resetting = false;
	}

	private async enqueueAfterSourceCheck(
		item: TimelineItem,
		media: MediaMetadata,
		source: TranscriptionSourceSnapshot,
		jobWindow: SourceRange,
		selection: TranscriptionSelection,
		key: string,
		generation: number,
		options: ClipTranscriptionOptions
	): Promise<TranscriptionResult> {
		const captions = options.captions !== false;
		const transcript = await this.loadSourceTranscript(media);
		if (generation !== this.resetGeneration) throw abortError('Transcription cancelled');
		const window = { start: source.sourceStartSeconds, end: source.sourceEndSeconds };
		// The saved source transcript is of the primary audio stream.
		if (
			!options.force &&
			item.audioStreamIndex === undefined &&
			transcript &&
			sourceTranscriptMatchesMedia(transcript, media) &&
			sourceTranscriptMatchesSelection(transcript, selection) &&
			coversWindow(transcript.coveredRanges ?? [{ start: 0, end: Infinity }], window)
		) {
			const words = wordsInSourceWindow(
				transcript.words,
				source.sourceStartSeconds,
				source.sourceEndSeconds
			);
			const subtitleItemId = captions
				? addGeneratedSubtitleItem(item.id, words, source, this.dependencies.getCanvas?.())
				: null;
			const coverage = storedTranscriptCoverage(transcript, window);
			this.recordCoverage(item.id, coverage);
			return { sourceItemId: item.id, subtitleItemId, coverage };
		}
		return this.enqueueUncached(
			item,
			media,
			source,
			jobWindow,
			selection,
			key,
			captions,
			options.force === true
		);
	}

	private clearPendingClipEnqueue(itemId: string, promise: Promise<TranscriptionResult>): void {
		if (this.pendingClipEnqueues.get(itemId)?.promise === promise) {
			this.pendingClipEnqueues.delete(itemId);
		}
	}

	private enqueueUncached(
		item: TimelineItem,
		media: MediaMetadata,
		source: TranscriptionSourceSnapshot,
		jobWindow: SourceRange,
		selection: TranscriptionSelection,
		key: string,
		captions: boolean,
		force: boolean
	): Promise<TranscriptionResult> {
		const currentTarget = this.targetByItemId.get(item.id);
		if (currentTarget) {
			return currentTarget.job.requestKey === key
				? currentTarget.target.promise
				: Promise.reject(new UserFacingError(m.video_editor_transcribe_already_queued()));
		}
		let job = this.jobsByRequestKey.get(key);
		const isNewJob = job === undefined;
		if (!job) {
			job = this.createJob(
				media,
				selection,
				jobWindow.start,
				jobWindow.end,
				key,
				item.audioStreamIndex,
				force
			);
			this.jobsByRequestKey.set(key, job);
		}
		const target = this.createTarget(job, item, source, captions);
		if (isNewJob) {
			this.pending.push(job);
			void this.drain();
		}
		return target.promise;
	}

	private captureStorage(): SourceTranscriptStorage {
		const next = (this.dependencies.getStorage ?? DEFAULT_DEPENDENCIES.getStorage!)();
		const previous = this.storage;
		const sameStorage =
			previous &&
			(next.kind === 'local'
				? previous.kind === 'local' && previous.root === next.root
				: previous.kind === 'cloud' &&
					previous.workspaceId === next.workspaceId &&
					previous.actorId === next.actorId &&
					previous.session.boundaryRevision === next.session.boundaryRevision &&
					previous.session.authorizationIdentity?.epoch ===
						next.session.authorizationIdentity?.epoch);
		if (previous && !sameStorage) this.reset();
		this.storage = next;
		return next;
	}

	private createJob(
		media: MediaMetadata,
		selection: TranscriptionSelection,
		sourceStartSeconds: number,
		sourceEndSeconds: number,
		key: string,
		audioStreamIndex?: number,
		force = false
	): QueuedTranscriptionJob {
		return {
			id: crypto.randomUUID(),
			requestKey: key,
			storage: this.captureStorage(),
			media,
			selection,
			sourceStartSeconds,
			sourceEndSeconds,
			force,
			audioStreamIndex,
			controller: new AbortController(),
			status: 'queued',
			progress: null,
			backend: null,
			fallback: null,
			targets: new Map(),
			sourceTarget: null
		};
	}

	private async loadSourceTranscript(media: MediaMetadata): Promise<SourceTranscript | null> {
		const storage = this.captureStorage();
		const current = this.sourceTranscriptState[media.id];
		if (current?.status === 'ready') return current.transcript ?? null;
		if (current?.status === 'idle') return null;
		const existingLoad = this.sourceTranscriptLoads.get(media.id);
		if (existingLoad) return existingLoad;
		const generation = this.resetGeneration;
		this.setSourceTranscriptEntry(media.id, { status: 'loading' });
		const load = this.dependencies
			.getSourceTranscript(media.id, storage)
			.then(async (transcript) => {
				if (generation !== this.resetGeneration) return null;
				if (transcript && !sourceTranscriptMatchesMedia(transcript, media)) {
					await this.dependencies.deleteSourceTranscript(media.id, storage);
					if (generation !== this.resetGeneration) return null;
					transcript = null;
				}
				this.setSourceTranscriptEntry(
					media.id,
					transcript ? { status: 'ready', transcript } : { status: 'idle' }
				);
				return transcript;
			})
			.catch((error) => {
				if (generation === this.resetGeneration) {
					this.setSourceTranscriptEntry(media.id, { status: 'idle' });
				}
				throw error;
			})
			.finally(() => {
				if (this.sourceTranscriptLoads.get(media.id) === load) {
					this.sourceTranscriptLoads.delete(media.id);
				}
			});
		this.sourceTranscriptLoads.set(media.id, load);
		return load;
	}

	private createSourceTarget(job: QueuedTranscriptionJob): SourceTranscriptionTarget {
		let resolve!: (transcript: SourceTranscript) => void;
		let reject!: (error: Error) => void;
		const promise = new Promise<SourceTranscript>((resolvePromise, rejectPromise) => {
			resolve = resolvePromise;
			reject = rejectPromise;
		});
		const target = {
			id: crypto.randomUUID(),
			mediaId: job.media.id,
			taskId: sourceTranscriptionTaskId(job.media.id),
			taskRevision: 0,
			promise,
			resolve,
			reject
		} satisfies SourceTranscriptionTarget;
		target.taskRevision = mediaTasks.start({
			id: target.taskId,
			kind: 'transcription',
			mediaId: job.media.id,
			label: job.media.fileName,
			stage: job.status === 'running' ? (job.progress?.stage ?? 'preparing') : 'queued',
			status: job.status,
			progress: job.progress?.progress ?? (job.status === 'queued' ? 0 : null),
			onCancel: () => this.cancelForMedia(job.media.id)
		});
		job.sourceTarget = target;
		this.targetByMediaId.set(job.media.id, { job, target });
		return target;
	}

	private removePendingJob(job: QueuedTranscriptionJob): void {
		const index = this.pending.findIndex((candidate) => candidate.id === job.id);
		if (index >= 0) this.pending.splice(index, 1);
	}

	private createTarget(
		job: QueuedTranscriptionJob,
		item: TimelineItem,
		source: TranscriptionSourceSnapshot,
		captions: boolean
	): TranscriptionTarget {
		let resolve!: (result: TranscriptionResult) => void;
		let reject!: (error: Error) => void;
		const promise = new Promise<TranscriptionResult>((resolvePromise, rejectPromise) => {
			resolve = resolvePromise;
			reject = rejectPromise;
		});
		const id = crypto.randomUUID();
		const taskId = mediaTaskId('transcription', item.id);
		const target = {
			id,
			item: $state.snapshot(item),
			source,
			captions,
			taskId,
			taskRevision: 0,
			promise,
			resolve,
			reject
		} satisfies TranscriptionTarget;
		target.taskRevision = mediaTasks.start({
			id: taskId,
			kind: 'transcription',
			mediaId: job.media.id,
			label: item.label || job.media.fileName,
			stage: job.status === 'running' ? (job.progress?.stage ?? 'preparing') : 'queued',
			status: job.status,
			progress: job.progress?.progress ?? (job.status === 'queued' ? 0 : null),
			onCancel: () => this.cancelForItem(item.id)
		});
		job.targets.set(id, target);
		this.targetByItemId.set(item.id, { job, target });
		this.state[id] = {
			id,
			itemId: item.id,
			mediaId: job.media.id,
			label: item.label || job.media.fileName,
			status: job.status,
			progress: job.progress,
			backend: job.backend,
			fallback: job.fallback
		};
		return target;
	}

	private async drain(): Promise<void> {
		if (this.active || this.resetting) return;
		const job = this.pending.shift();
		if (!job) return;
		this.active = job;
		job.status = 'running';
		for (const target of job.targets.values()) {
			this.updateTargetView(target, { status: 'running' });
			mediaTasks.update(
				target.taskId,
				{ status: 'running', stage: 'preparing', progress: null },
				target.taskRevision
			);
		}
		if (job.sourceTarget) {
			mediaTasks.update(
				job.sourceTarget.taskId,
				{ status: 'running', stage: 'preparing', progress: null },
				job.sourceTarget.taskRevision
			);
		}
		try {
			const generation = this.resetGeneration;
			const window = { start: job.sourceStartSeconds, end: job.sourceEndSeconds };
			const windowDuration = Math.max(0, window.end - window.start);

			// Resume partially checkpointed transcripts automatically when not forced.
			let existingPartial: SourceTranscript | null = null;
			let spansToTranscribe: SourceRange[] = [window];
			if (!job.force && job.audioStreamIndex === undefined && windowDuration > 0) {
				try {
					const stored = await this.dependencies.getSourceTranscript(job.media.id, job.storage);
					if (job.controller.signal.aborted || generation !== this.resetGeneration) {
						throw abortError('Transcription cancelled');
					}
					if (
						stored &&
						sourceTranscriptMatchesMedia(stored, job.media) &&
						sourceTranscriptMatchesSelection(stored, job.selection) &&
						stored.coveredRanges &&
						stored.coveredRanges.length > 0
					) {
						const missing = subtractSourceRanges([window], stored.coveredRanges).filter(
							(range) => range.end - range.start >= RESUME_MIN_GAP_SECONDS
						);
						if (missing.length === 0) {
							const cachedWords = wordsInSourceWindow(stored.words, window.start, window.end);
							const cachedSpeech = stored.speechRanges
								? intersectSourceRanges(stored.speechRanges, [window])
								: null;
							await this.finishJob(job, undefined, cachedWords, cachedSpeech);
							return;
						}
						const alreadyCovered = intersectSourceRanges(stored.coveredRanges, [window]).reduce(
							(sum, range) => sum + (range.end - range.start),
							0
						);
						if (alreadyCovered >= RESUME_MIN_GAP_SECONDS) {
							existingPartial = stored;
							spansToTranscribe = missing;
						}
					}
				} catch (error) {
					if (isAbortError(error)) throw error;
				}
			}

			const blob = await this.dependencies.resolveSource(job.media);
			if (job.controller.signal.aborted || generation !== this.resetGeneration) {
				throw abortError('Transcription cancelled');
			}
			const file =
				blob instanceof File
					? blob
					: new File([blob], job.media.fileName, {
							type: blob.type || job.media.mimeType
						});

			const useDefaultQuiet =
				!this.dependencies.detectQuietRanges ||
				this.dependencies.detectQuietRanges === DEFAULT_DEPENDENCIES.detectQuietRanges;
			const enableCheckpoints = windowDuration >= CHECKPOINT_MIN_WINDOW_SECONDS;

			const missingSecondsTotal = spansToTranscribe.reduce(
				(sum, span) => sum + Math.max(0, span.end - span.start),
				0
			);
			const preCoveredFraction =
				windowDuration > 0 && existingPartial
					? Math.max(0, Math.min(1, (windowDuration - missingSecondsTotal) / windowDuration))
					: 0;
			let completedMissingSeconds = 0;

			let allWords: TranscriptWord[] = existingPartial
				? wordsInSourceWindow(existingPartial.words, window.start, window.end)
				: [];
			let allSpeechRanges: SourceRange[] | null = existingPartial?.speechRanges
				? intersectSourceRanges(existingPartial.speechRanges, [window])
				: null;
			const allSounds: SourceRange[] = [];

			for (let spanIdx = 0; spanIdx < spansToTranscribe.length; spanIdx += 1) {
				const missingSpan = spansToTranscribe[spanIdx]!;
				const runStart =
					existingPartial && missingSpan.start > window.start
						? Math.max(window.start, missingSpan.start - RESUME_OVERLAP_SECONDS)
						: missingSpan.start;
				const runEnd = missingSpan.end;
				const spanLen = Math.max(0, missingSpan.end - missingSpan.start);
				const spanBaseFraction =
					windowDuration > 0 ? preCoveredFraction + completedMissingSeconds / windowDuration : 0;
				const spanWeight = windowDuration > 0 ? spanLen / windowDuration : 1;

				let streamedQuietRanges: SourceRange[] | null = null;
				let spanSounds: SourceRange[] = [];
				const spanStreamedWords: TranscriptWord[] = [];
				let lastCheckpointAudio = runStart;
				let lastCheckpointWall = performance.now();
				let checkpointChain: Promise<void> = Promise.resolve();

				const scaleProgress = (progress: TranscribeProgress): TranscribeProgress => {
					if (!existingPartial && spansToTranscribe.length === 1) return progress;
					if (progress.stage !== 'transcribing' && progress.stage !== 'decoding') return progress;
					if (progress.indeterminate) return progress;
					return {
						...progress,
						progress: Math.min(1, spanBaseFraction + progress.progress * spanWeight)
					};
				};

				const run = (model = job.selection.model): Promise<TranscriptWord[]> => {
					const opts: TranscribeOptions & {
						onQuietRanges?: (ranges: SourceRange[], sounds: SourceRange[]) => void;
					} = {
						...job.selection,
						model,
						sourceStartSeconds: runStart,
						sourceEndSeconds: runEnd,
						audioTrackIndex: job.audioStreamIndex,
						signal: job.controller.signal,
						onProgress: (progress) => this.publishProgress(job, scaleProgress(progress)),
						onRuntimeInfo: (runtime) => {
							if (!runtime.backend) return;
							job.backend = runtime.backend;
							for (const target of job.targets.values()) {
								this.updateTargetView(target, { backend: runtime.backend });
							}
						},
						onFallback: (fallback) => this.publishFallback(job, fallback),
						...(useDefaultQuiet && {
							onQuietRanges: (ranges: SourceRange[], sounds: SourceRange[]) => {
								streamedQuietRanges = ranges;
								spanSounds = sounds;
							}
						}),
						...(enableCheckpoints && {
							onSegment: (segment) => {
								if (job.controller.signal.aborted || generation !== this.resetGeneration) return;
								for (const w of segment.words ?? []) {
									spanStreamedWords.push({
										text: w.text,
										startSeconds: w.start + runStart,
										endSeconds: w.end + runStart
									});
								}
								const coveredEnd = Math.min(runEnd, segment.end + runStart);
								const now = performance.now();
								if (
									coveredEnd - lastCheckpointAudio >= CHECKPOINT_INTERVAL_AUDIO_SECONDS &&
									now - lastCheckpointWall >= CHECKPOINT_INTERVAL_WALL_MS
								) {
									lastCheckpointAudio = coveredEnd;
									lastCheckpointWall = now;
									const checkpointWindow = { start: runStart, end: coveredEnd };
									const snapshotWords = normalizeTranscriptWords(spanStreamedWords);
									checkpointChain = checkpointChain.then(async () => {
										if (job.controller.signal.aborted || generation !== this.resetGeneration) {
											return;
										}
										await this.saveWindow(job, checkpointWindow, snapshotWords, null).catch(
											() => undefined
										);
									});
								}
							}
						})
					};
					// SAFETY: transcribeSource forwards optional engine callbacks directly to BrowserTranscriber.
					return this.dependencies.transcribe(file, opts as TranscribeOptions);
				};

				let spanWords: TranscriptWord[];
				try {
					spanWords = await run();
				} catch (error) {
					if (
						job.selection.model !== 'whisper-large' ||
						job.controller.signal.aborted ||
						!isTranscriptionOutOfMemoryError(error)
					) {
						throw error;
					}
					this.publishFallback(job, {
						engine: 'whisper',
						model: 'whisper-small',
						fallbackReason: 'out-of-memory'
					});
					this.publishProgress(job, {
						stage: 'preparing',
						progress: 0,
						restarted: true
					});
					spanWords = await run('whisper-small');
				}
				await checkpointChain;
				if (job.controller.signal.aborted || generation !== this.resetGeneration) {
					throw abortError('Transcription cancelled');
				}

				const spanRange = { start: runStart, end: runEnd };
				let spanSpeech: SourceRange[] | null = null;
				if (streamedQuietRanges !== null) {
					spanSpeech = speechInWindow(spanRange, streamedQuietRanges);
				} else {
					try {
						const quiet = await (this.dependencies.detectQuietRanges ?? detectQuietRanges)(
							file,
							job.controller.signal
						);
						spanSpeech = speechInWindow(spanRange, quiet);
					} catch (error) {
						// Coverage is a check, not a step the transcript depends on.
						if (isAbortError(error)) throw error;
					}
				}
				if (job.controller.signal.aborted || generation !== this.resetGeneration) {
					throw abortError('Transcription cancelled');
				}

				allSounds.push(...spanSounds);
				const normalizedSpanWords = normalizeTranscriptWords(spanWords);
				if (spansToTranscribe.length === 1 && !existingPartial) {
					allWords = normalizedSpanWords;
					allSpeechRanges = spanSpeech;
				} else {
					const mediaSpanWords = wordsOnSounds(
						fitWordsToSpeech(
							normalizedSpanWords.map((word) => ({
								...word,
								startSeconds: word.startSeconds + runStart,
								endSeconds: word.endSeconds + runStart
							})),
							spanSpeech ?? []
						),
						spanSounds
					);
					const existingMediaWords = allWords.map((word) => ({
						...word,
						startSeconds: word.startSeconds + window.start,
						endSeconds: word.endSeconds + window.start
					}));
					const mergedSpan = mergeTranscriptWindow(
						{ words: existingMediaWords, coveredRanges: [] },
						spanRange,
						mediaSpanWords
					);
					allWords = wordsInSourceWindow(mergedSpan.words, window.start, window.end);
					if (spanSpeech || allSpeechRanges) {
						const keptSpeech = allSpeechRanges
							? subtractSourceRanges(allSpeechRanges, [spanRange])
							: [];
						allSpeechRanges = mergeSourceRanges([...keptSpeech, ...(spanSpeech ?? [])]);
					}
					if (spanIdx < spansToTranscribe.length - 1) {
						await this.saveWindow(job, spanRange, mediaSpanWords, spanSpeech).catch((err) => {
							if (isAbortError(err)) throw err;
						});
					}
				}
				completedMissingSeconds += spanLen;
			}

			await this.finishJob(
				job,
				undefined,
				normalizeTranscriptWords(allWords),
				allSpeechRanges,
				allSounds
			);
		} catch (error) {
			await this.finishJob(job, error instanceof Error ? error : new Error(String(error)));
		}
	}

	private publishFallback(
		job: QueuedTranscriptionJob,
		fallback: ResolvedTranscriptionEngine
	): void {
		job.fallback = fallback;
		for (const target of job.targets.values()) {
			this.updateTargetView(target, { fallback });
		}
	}

	private publishProgress(job: QueuedTranscriptionJob, progress: TranscribeProgress): void {
		job.progress = progress;
		for (const target of job.targets.values()) {
			this.updateTargetView(target, { progress });
			mediaTasks.update(
				target.taskId,
				{
					stage: progress.stage,
					progress: progress.indeterminate ? null : progress.progress,
					receivedBytes: progress.receivedBytes,
					totalBytes: progress.totalBytes
				},
				target.taskRevision
			);
		}
		if (job.sourceTarget) {
			mediaTasks.update(
				job.sourceTarget.taskId,
				{
					stage: progress.stage,
					progress: progress.indeterminate ? null : progress.progress,
					receivedBytes: progress.receivedBytes,
					totalBytes: progress.totalBytes
				},
				job.sourceTarget.taskRevision
			);
		}
	}

	private updateTargetView(
		target: TranscriptionTarget,
		patch: Partial<TranscriptionJobView>
	): void {
		const current = this.state[target.id];
		if (!current) return;
		this.state[target.id] = { ...current, ...patch };
	}

	private async finishJob(
		job: QueuedTranscriptionJob,
		error?: Error,
		windowWords?: TranscriptWord[],
		speech: SourceRange[] | null = null,
		sounds: readonly SourceRange[] = []
	): Promise<void> {
		if (this.jobsByRequestKey.get(job.requestKey)?.id !== job.id) return;
		this.jobsByRequestKey.delete(job.requestKey);
		let resultError = error;
		let sourceTranscript: SourceTranscript | undefined;
		if (!resultError && (!windowWords || windowWords.length === 0)) {
			resultError = new UserFacingError(m.video_editor_transcribe_no_result());
		}
		const window = { start: job.sourceStartSeconds, end: job.sourceEndSeconds };
		// Engines time words from the start of the decoded window; transcripts use media time.
		const words = wordsOnSounds(
			fitWordsToSpeech(
				(windowWords ?? []).map((word) => ({
					...word,
					startSeconds: word.startSeconds + window.start,
					endSeconds: word.endSeconds + window.start
				})),
				speech ?? []
			),
			sounds
		);
		let mediaWords = words;
		if (!resultError) {
			try {
				sourceTranscript = await this.saveWindow(job, window, words, speech);
				mediaWords = sourceTranscript.words;
			} catch (saveError) {
				// The source transcript is the result of a media job. A clip job still gets its
				// captions from this pass when the transcript store is unavailable.
				if (job.sourceTarget || isAbortError(saveError)) {
					resultError = saveError instanceof Error ? saveError : new Error(String(saveError));
				}
			}
		}
		for (const target of [...job.targets.values()]) {
			if (resultError) {
				this.settleTarget(job, target, resultError);
				continue;
			}
			try {
				const targetWindow = {
					start: target.source.sourceStartSeconds,
					end: target.source.sourceEndSeconds
				};
				const subtitleItemId = target.captions
					? addGeneratedSubtitleItem(
							target.item.id,
							wordsInSourceWindow(mediaWords, targetWindow.start, targetWindow.end),
							target.source,
							this.dependencies.getCanvas?.()
						)
					: null;
				const coverage = speech
					? transcriptCoverage({
							speechRanges: intersectSourceRanges(speech, [targetWindow]),
							wordRanges: wordsInSourceWindow(words, targetWindow.start, targetWindow.end).map(
								(word) => ({
									start: word.startSeconds + targetWindow.start,
									end: word.endSeconds + targetWindow.start
								})
							)
						})
					: null;
				this.recordCoverage(target.item.id, coverage);
				this.settleTarget(job, target, undefined, {
					sourceItemId: target.item.id,
					subtitleItemId,
					coverage
				});
			} catch (targetError) {
				this.settleTarget(
					job,
					target,
					targetError instanceof Error ? targetError : new Error(String(targetError))
				);
			}
		}
		if (job.sourceTarget) {
			// Caption layers of this media derive from its transcript; rebuild them from the new pass.
			if (sourceTranscript && !resultError && !this.resetting)
				resyncTranscriptCaptions(job.media.id, sourceTranscript.words);
			this.settleSourceTarget(job, job.sourceTarget, resultError, sourceTranscript);
		}
		if (this.active?.id === job.id) this.active = null;
		if (!this.resetting) void this.drain();
	}

	/** Merge one transcribed window into the media's stored transcript. */
	private async saveWindow(
		job: QueuedTranscriptionJob,
		window: SourceRange,
		words: TranscriptWord[],
		speech: SourceRange[] | null
	): Promise<SourceTranscript> {
		const generation = this.resetGeneration;
		const stored = await this.dependencies.getSourceTranscript(job.media.id, job.storage);
		const existing = stored && sourceTranscriptMatchesMedia(stored, job.media) ? stored : null;
		const merged = mergeTranscriptWindow(
			{
				words: existing?.words ?? [],
				coveredRanges: existing
					? (existing.coveredRanges ?? [{ start: 0, end: Math.max(0, job.media.duration) }])
					: []
			},
			window,
			words
		);
		const otherSpeech = existing?.speechRanges
			? subtractSourceRanges(existing.speechRanges, [window])
			: undefined;
		const speechRanges =
			speech || otherSpeech
				? mergeSourceRanges([...(otherSpeech ?? []), ...(speech ?? [])])
				: undefined;
		const transcript = await this.dependencies.saveSourceTranscript({
			media: job.media,
			selection: job.selection,
			resolvedModel: job.fallback?.model ?? job.selection.model,
			words: merged.words,
			coveredRanges: merged.coveredRanges,
			speechRanges,
			createdAt: existing?.createdAt,
			storage: job.storage,
			signal: job.controller.signal
		});
		if (generation !== this.resetGeneration || job.controller.signal.aborted)
			throw abortError('Transcription cancelled');
		this.setSourceTranscriptEntry(job.media.id, { status: 'ready', transcript });
		return transcript;
	}

	private recordCoverage(itemId: string, coverage: TranscriptCoverage | null): void {
		if (coverage && !coverage.complete) this.coverageByItem[itemId] = coverage;
		else delete this.coverageByItem[itemId];
	}

	private settleSourceTarget(
		job: QueuedTranscriptionJob,
		target: SourceTranscriptionTarget,
		error?: Error,
		transcript?: SourceTranscript
	): void {
		if (job.sourceTarget?.id === target.id) job.sourceTarget = null;
		mediaTasks.finish(target.taskId, target.taskRevision);
		const owned = this.targetByMediaId.get(target.mediaId);
		if (owned?.target.id === target.id) this.targetByMediaId.delete(target.mediaId);
		if (error) target.reject(error);
		else if (transcript) target.resolve(transcript);
	}

	private settleTarget(
		job: QueuedTranscriptionJob,
		target: TranscriptionTarget,
		error?: Error,
		result?: TranscriptionResult
	): void {
		job.targets.delete(target.id);
		mediaTasks.finish(target.taskId, target.taskRevision);
		const owned = this.targetByItemId.get(target.item.id);
		if (owned?.target.id === target.id) this.targetByItemId.delete(target.item.id);
		delete this.state[target.id];
		if (error) target.reject(error);
		else if (result) target.resolve(result);
	}
}

export const transcriptionService = new TranscriptionService();
