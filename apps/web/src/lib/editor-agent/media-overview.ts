/* oxlint-disable anti-slop/no-unsafe-dictionary-type, anti-slop/no-runtime-typeof -- MCP arguments arrive as untrusted JSON; this module validates fields and returns structured records. */
/**
 * `media_overview` for up to 200 files in one call: one compact summary line per
 * file (length, size, frame rate, date filmed, speech & first words, loudness,
 * camera shake, darkness) plus an optional paged labelled contact sheet. Runs in
 * the background with bounded concurrency (several files at once) and bounded
 * memory, reusing per-file OPFS caches.
 */
import { ALL_FORMATS, BlobSource, CanvasSink, Input } from 'mediabunny';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { isAbortError } from '#lib/errors.ts';
import { resolveMediaBlob } from '#lib/video-editor/media/import.svelte.ts';
import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
import {
	probeMediaQuick,
	readCachedMediaQuickProbe,
	type MediaQuickProbe
} from '#lib/video-editor/media/media-quick-probe.ts';
import { ensureProResDecoderForCodec } from '#lib/video-editor/media/prores-decoder.ts';
import {
	getSourceTranscript,
	sourceTranscriptMatchesMedia,
	type SourceTranscriptStorage
} from '#lib/video-editor/workspace-fs/source-transcripts.ts';
import { registerAgentAnalysisCleanup, round } from './analysis-jobs';
import { EditorAgentOperationError } from './browser-relay';
import { encodeEditorSheet } from './preview';
import { StoryboardSheet, sheetLayout, sheetSeconds } from './storyboard';

export const MAX_OVERVIEW_FILES = 200;
const CONCURRENCY = 3;
const WAIT_MS = 8000;
const MAX_SHEET_CELLS = 48;
const MAX_FIRST_WORDS = 12;

export interface MediaOverviewItem {
	index: number;
	media_id: string;
	file_name: string;
	path: string | null;
	kind: 'video' | 'audio' | 'image';
	duration_seconds: number;
	file_size_bytes: number;
	fps: number | null;
	width_px: number | null;
	height_px: number | null;
	recorded_at: string | null;
	has_speech: boolean | null;
	speech_source: 'transcript' | 'audio_estimate' | 'unmeasured';
	first_words: string | null;
	loudness_lufs: number | null;
	camera_shake: 'low' | 'medium' | 'high' | null;
	darkness: number | null;
	dark: boolean | null;
	sharpness: number | null;
	measured: string[];
	unmeasured: string[];
}

interface OverviewJob {
	key: string;
	mediaIds: string[];
	controller: AbortController;
	completed: number;
	total: number;
	settled: Promise<void>;
	items?: MediaOverviewItem[];
	error?: string;
}

const activeJobs = new Map<string, OverviewJob>();

registerAgentAnalysisCleanup((mediaId) => {
	for (const [key, job] of activeJobs) {
		if (!job.mediaIds.includes(mediaId)) continue;
		job.controller.abort();
		activeJobs.delete(key);
	}
});

function formatBytesMb(bytes: number): string {
	if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))}KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

function mediaKind(media: MediaMetadata): 'video' | 'audio' | 'image' {
	if (media.mimeType.startsWith('image/')) return 'image';
	if (media.mimeType.startsWith('audio/')) return 'audio';
	return 'video';
}

/** One scannable line per file for fast agent triage of large folders. */
export function formatOverviewLine(item: MediaOverviewItem): string {
	const parts: string[] = [
		`${item.index}. [${item.media_id}] ${item.path ?? item.file_name}`,
		item.kind === 'image'
			? `${item.width_px ?? '?'}x${item.height_px ?? '?'}`
			: `${item.duration_seconds}s`,
		formatBytesMb(item.file_size_bytes)
	];
	if (item.fps) parts.push(`${round(item.fps, 1)}fps`);
	if (item.recorded_at) parts.push(item.recorded_at.slice(0, 16));
	if (item.first_words) {
		parts.push(`speech:"${item.first_words}"`);
	} else if (item.has_speech === true) {
		parts.push('speech:likely');
	} else if (item.has_speech === false) {
		parts.push('speech:no');
	} else {
		parts.push('speech:-');
	}
	parts.push(item.loudness_lufs !== null ? `${item.loudness_lufs} LUFS` : 'lufs:-');
	if (item.kind === 'video') {
		parts.push(`shake:${item.camera_shake ?? '-'}`);
		parts.push(`dark:${item.dark === null ? '-' : item.dark ? 'yes' : 'no'}`);
	} else if (item.kind === 'image') {
		parts.push(`dark:${item.dark === null ? '-' : item.dark ? 'yes' : 'no'}`);
	}
	return parts.join(' | ');
}

function selectTargetMedia(args: Record<string, unknown>): MediaMetadata[] {
	if (args.media_ids !== undefined) {
		if (!Array.isArray(args.media_ids) || args.media_ids.length === 0) {
			throw new EditorAgentOperationError(
				'invalid_operation',
				'media_ids must be a non-empty array'
			);
		}
		if (args.media_ids.length > MAX_OVERVIEW_FILES) {
			throw new EditorAgentOperationError(
				'invalid_operation',
				`media_overview accepts at most ${MAX_OVERVIEW_FILES} files per call`
			);
		}
		const unique = [...new Set(args.media_ids.map(String))];
		const found: MediaMetadata[] = [];
		for (const id of unique) {
			const media = mediaPool.get(id);
			if (!media)
				throw new EditorAgentOperationError('missing_source', `Media ${id} is unavailable`);
			found.push(media);
		}
		return found;
	}

	const folder =
		typeof args.folder === 'string' && args.folder.trim() !== ''
			? args.folder.trim().replace(/^\/+|\/+$/g, '')
			: null;

	const all = mediaPool.order
		.map((id) => mediaPool.get(id))
		.filter((media): media is MediaMetadata => Boolean(media && !media.tags.includes('font')));

	const filtered = folder
		? all.filter((media) => {
				const rel = (media.sourcePath ?? media.fileName).replace(/^\/+/, '');
				return rel === folder || rel.startsWith(`${folder}/`);
			})
		: all;

	return filtered.slice(0, MAX_OVERVIEW_FILES);
}

async function inspectOneFile(
	media: MediaMetadata,
	index: number,
	measureMode: 'cached' | 'quick',
	storage: SourceTranscriptStorage,
	signal: AbortSignal
): Promise<MediaOverviewItem> {
	signal.throwIfAborted();
	const kind = mediaKind(media);
	const transcript = await getSourceTranscript(media.id, storage).catch(() => null);
	const validTranscript =
		transcript && sourceTranscriptMatchesMedia(transcript, media) ? transcript : null;

	let probe: MediaQuickProbe | null = null;
	if (measureMode === 'cached') {
		probe = await readCachedMediaQuickProbe(media);
	} else {
		probe = await probeMediaQuick(media, { signal }).catch(() => null);
	}

	const measured = new Set<string>(['metadata']);
	const unmeasured = new Set<string>();
	if (probe) {
		for (const m of probe.measured) measured.add(m);
		for (const u of probe.unmeasured) unmeasured.add(u);
	} else if (measureMode === 'cached') {
		unmeasured.add('loudness_lufs (not measured yet; use measure: "quick")');
		if (kind === 'video') unmeasured.add('camera_shake (not measured yet)');
		if (kind !== 'audio') unmeasured.add('darkness (not measured yet)');
	}

	let hasSpeech: boolean | null = null;
	let speechSource: MediaOverviewItem['speech_source'] = 'unmeasured';
	let firstWords: string | null = null;
	if (validTranscript) {
		measured.add('transcript');
		hasSpeech = validTranscript.words.length > 0;
		speechSource = 'transcript';
		if (validTranscript.words.length > 0) {
			firstWords = validTranscript.words
				.slice(0, MAX_FIRST_WORDS)
				.map((word) => word.text)
				.join(' ');
		}
	} else if (probe && probe.speechLikely !== null) {
		hasSpeech = probe.speechLikely;
		speechSource = 'audio_estimate';
		unmeasured.add('transcript (run media_analyze for exact spoken words)');
	} else if (kind !== 'image' && media.hasAudio !== false) {
		unmeasured.add('transcript (run media_analyze for exact spoken words)');
	}

	return {
		index,
		media_id: media.id,
		file_name: media.fileName,
		path: media.sourcePath ?? null,
		kind,
		duration_seconds: round(media.duration ?? 0, 2),
		file_size_bytes: media.fileSize,
		fps: kind === 'video' && media.fps > 0 ? round(media.fps, 2) : null,
		width_px: media.width > 0 ? media.width : null,
		height_px: media.height > 0 ? media.height : null,
		recorded_at: media.recordedAt ?? null,
		has_speech: hasSpeech,
		speech_source: speechSource,
		first_words: firstWords,
		loudness_lufs: probe?.loudnessLufs ?? null,
		camera_shake: probe?.cameraShake ?? null,
		darkness: probe?.darkness ?? null,
		dark: probe?.dark ?? null,
		sharpness: probe?.sharpness ?? null,
		measured: [...measured],
		unmeasured: [...unmeasured]
	};
}

function shortLabel(fileName: string, index: number, timeSeconds: number | null): string {
	const base = fileName.replace(/\.[^.]+$/, '');
	const trimmed = base.length > 14 ? `${base.slice(0, 12)}..` : base;
	return timeSeconds === null
		? `#${index} ${trimmed}`
		: `#${index} ${trimmed} ${sheetSeconds(timeSeconds)}`;
}

async function renderOverviewContactSheet(
	medias: readonly MediaMetadata[],
	indices: readonly number[],
	framesPerFile: number,
	page: number,
	signal: AbortSignal
): Promise<Record<string, unknown>> {
	const visualEntries = medias
		.map((media, offset) => ({ media, index: indices[offset]! }))
		.filter(
			({ media }) => media.mimeType.startsWith('video/') || media.mimeType.startsWith('image/')
		);

	if (visualEntries.length === 0) {
		return {
			contact_sheet_status: 'no_visual_media',
			contact_sheet_page: 1,
			contact_sheet_pages: 1
		};
	}

	const filesPerPage = Math.max(1, Math.floor(MAX_SHEET_CELLS / framesPerFile));
	const totalPages = Math.max(1, Math.ceil(visualEntries.length / filesPerPage));
	const clampedPage = Math.max(1, Math.min(totalPages, page));
	const pageEntries = visualEntries.slice(
		(clampedPage - 1) * filesPerPage,
		clampedPage * filesPerPage
	);

	const totalCells = pageEntries.reduce(
		(sum, { media }) => sum + (media.mimeType.startsWith('image/') ? 1 : framesPerFile),
		0
	);
	const layout = sheetLayout(totalCells, 16 / 9);
	const sheet = new StoryboardSheet(layout);
	const maxEdge = Math.max(layout.cellWidth, layout.cellHeight);

	let cellIndex = 0;
	const shownMediaIds: string[] = [];

	for (const { media, index } of pageEntries) {
		signal.throwIfAborted();
		shownMediaIds.push(media.id);
		try {
			const blob = await resolveMediaBlob(media, { signal });
			if (media.mimeType.startsWith('image/')) {
				const bitmap = await createImageBitmap(blob);
				try {
					const scale = Math.min(1, maxEdge / Math.max(1, bitmap.width, bitmap.height));
					const imgCanvas = new OffscreenCanvas(
						Math.max(4, Math.round(bitmap.width * scale)),
						Math.max(4, Math.round(bitmap.height * scale))
					);
					const imgCtx = imgCanvas.getContext('2d', { alpha: false });
					imgCtx?.drawImage(bitmap, 0, 0, imgCanvas.width, imgCanvas.height);
					sheet.draw(cellIndex++, imgCanvas, shortLabel(media.fileName, index, null));
				} finally {
					bitmap.close();
				}
				continue;
			}
			const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) });
			try {
				const track = await input.getPrimaryVideoTrack();
				if (!track) {
					for (let k = 0; k < framesPerFile; k++) {
						sheet.draw(cellIndex++, null, shortLabel(media.fileName, index, 0));
					}
					continue;
				}
				await ensureProResDecoderForCodec(track.codec);
				const duration = media.duration > 0 ? media.duration : await track.computeDuration();
				const times =
					framesPerFile === 1
						? [Math.min(duration * 0.25, Math.max(0, duration - 0.1))]
						: Array.from(
								{ length: framesPerFile },
								(_, slot) => ((slot + 0.5) / framesPerFile) * Math.max(0.1, duration)
							);
				const scale = Math.min(1, maxEdge / Math.max(1, track.displayWidth, track.displayHeight));
				const width = Math.max(4, Math.round(track.displayWidth * scale));
				const height = Math.max(4, Math.round(track.displayHeight * scale));
				const sink = new CanvasSink(track, { width, height, fit: 'fill', poolSize: 1 });
				try {
					for (const time of times) {
						signal.throwIfAborted();
						const decoded = await sink.getCanvas(time);
						sheet.draw(
							cellIndex++,
							decoded?.canvas ?? null,
							shortLabel(media.fileName, index, decoded?.timestamp ?? time)
						);
					}
				} finally {
					// SAFETY: mediabunny CanvasSink exposes an optional dispose() in newer builds.
					(sink as CanvasSink & { dispose?: () => void }).dispose?.();
				}
			} finally {
				input.dispose?.();
			}
		} catch {
			const slots = media.mimeType.startsWith('image/') ? 1 : framesPerFile;
			for (let k = 0; k < slots; k++) {
				sheet.draw(cellIndex++, null, shortLabel(media.fileName, index, null));
			}
		}
	}

	return {
		contact_sheet_page: clampedPage,
		contact_sheet_pages: totalPages,
		contact_sheet_media_ids: shownMediaIds,
		columns: layout.columns,
		...(clampedPage < totalPages && {
			next: `Call media_overview with page ${clampedPage + 1} for the next contact sheet page`
		}),
		...(await encodeEditorSheet(sheet.canvas))
	};
}

/** Run `media_overview` for up to 200 files, with background progress and bounded concurrency. */
export async function mediaOverviewForAgent(
	args: Record<string, unknown>,
	storage: SourceTranscriptStorage
): Promise<Record<string, unknown>> {
	const measureMode = args.measure === 'cached' ? 'cached' : 'quick';
	const contactSheet = args.contact_sheet === true;
	const framesPerFile = args.frames_per_file === undefined ? 1 : Number(args.frames_per_file);
	if (!Number.isSafeInteger(framesPerFile) || framesPerFile < 1 || framesPerFile > 4) {
		throw new EditorAgentOperationError('invalid_operation', 'frames_per_file must be 1 to 4');
	}
	const page = args.page === undefined ? 1 : Number(args.page);
	if (!Number.isSafeInteger(page) || page < 1) {
		throw new EditorAgentOperationError('invalid_operation', 'page must be a positive integer');
	}

	const targets = selectTargetMedia(args);
	if (targets.length === 0) {
		return {
			status: 'completed',
			file_count: 0,
			lines: [],
			files: [],
			measured: [],
			unmeasured: ['no matching media files in project']
		};
	}

	const jobKey = JSON.stringify([
		measureMode,
		targets.map((m) => [m.id, m.fileSize, m.contentHash ?? m.fileLastModified ?? null])
	]);

	let job = activeJobs.get(jobKey);
	if (args.cancel === true) {
		if (!job || job.items) return { status: 'no_change' };
		job.controller.abort();
		activeJobs.delete(jobKey);
		return { status: 'cancelled' };
	}

	if (!job) {
		const controller = new AbortController();
		const created: OverviewJob = {
			key: jobKey,
			mediaIds: targets.map((m) => m.id),
			controller,
			completed: 0,
			total: targets.length,
			settled: Promise.resolve()
		};
		created.settled = (async () => {
			try {
				const results = new Array<MediaOverviewItem>(targets.length);
				let nextIndex = 0;
				const worker = async () => {
					while (nextIndex < targets.length) {
						controller.signal.throwIfAborted();
						const current = nextIndex++;
						results[current] = await inspectOneFile(
							targets[current]!,
							current + 1,
							measureMode,
							storage,
							controller.signal
						);
						created.completed++;
					}
				};
				await Promise.all(
					Array.from({ length: Math.min(CONCURRENCY, targets.length) }, () => worker())
				);
				created.items = results;
			} catch (error) {
				created.error = isAbortError(error)
					? 'cancelled'
					: error instanceof Error
						? error.message
						: String(error);
			}
		})();
		job = created;
		activeJobs.set(jobKey, job);
		while (activeJobs.size > 6) {
			const oldest = activeJobs.keys().next().value;
			if (!oldest || oldest === jobKey) break;
			if (activeJobs.get(oldest)?.items) activeJobs.delete(oldest);
			else break;
		}
	}

	let timer: ReturnType<typeof setTimeout> | undefined;
	await Promise.race([
		job.settled,
		new Promise<void>((resolve) => (timer = setTimeout(resolve, WAIT_MS)))
	]);
	clearTimeout(timer);

	if (job.error !== undefined) {
		if (activeJobs.get(jobKey) === job) activeJobs.delete(jobKey);
		throw new EditorAgentOperationError(
			job.error === 'cancelled' ? 'cancelled' : 'analysis_failed',
			job.error === 'cancelled' ? 'Media overview was cancelled' : job.error
		);
	}

	if (!job.items) {
		return {
			status: 'running',
			progress: round(job.completed / Math.max(1, job.total), 2),
			completed_files: job.completed,
			total_files: job.total,
			next: 'Call media_overview again with the same arguments for the result'
		};
	}

	const items = job.items;
	const lines = items.map(formatOverviewLine);
	const transcriptCount = items.filter((item) => item.speech_source === 'transcript').length;
	const loudnessCount = items.filter((item) => item.loudness_lufs !== null).length;
	const visualCount = items.filter((item) => item.kind !== 'audio').length;
	const measured = ['metadata'];
	const unmeasured: string[] = [];
	if (loudnessCount > 0) measured.push(`loudness_lufs (${loudnessCount}/${items.length})`);
	if (transcriptCount > 0) measured.push(`transcript (${transcriptCount}/${items.length})`);
	if (transcriptCount < items.length) {
		unmeasured.push(
			`transcript (${items.length - transcriptCount} file(s) not transcribed; run media_analyze for exact words)`
		);
	}
	if (visualCount > 0 && measureMode === 'quick') {
		measured.push('darkness', 'sharpness', 'camera_shake');
	} else if (visualCount > 0) {
		unmeasured.push('visual metrics on uncached files (use measure: "quick")');
	}

	const sheetRecord = contactSheet
		? await renderOverviewContactSheet(
				targets,
				items.map((item) => item.index),
				framesPerFile,
				page,
				new AbortController().signal
			)
		: {};

	return {
		status: 'completed',
		file_count: items.length,
		measure_mode: measureMode,
		lines,
		files: items,
		measured,
		unmeasured,
		...sheetRecord
	};
}
