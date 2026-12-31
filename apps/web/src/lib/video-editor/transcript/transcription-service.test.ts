import { describe, expect, it, vi } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { mediaPool } from '../media/pool.svelte';
import { createDefaultTracks } from '../project/defaults';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import type {
	SaveSourceTranscriptInput,
	SourceTranscript,
	SourceTranscriptStorage
} from '../workspace-fs/source-transcripts';
import { normalizeTranscriptWords } from './source-transcript-model';
import {
	canTranscribeMedia,
	recordingsWorthOnePass,
	sourceTranscriptionBlocker,
	TranscriptionService,
	type TranscriptionServiceDependencies
} from './transcription-service.svelte';

const recording = (id: string, duration: number): MediaMetadata => ({
	id,
	storageType: 'handle',
	fileName: `${id}.mp4`,
	fileSize: 999,
	mimeType: 'video/mp4',
	duration,
	width: 1920,
	height: 1080,
	fps: 30,
	codec: 'avc',
	bitrate: 0,
	tags: []
});

/** What the store keeps of a saved transcript. */
const savedTranscript = (input: SaveSourceTranscriptInput): SourceTranscript => ({
	schemaVersion: 1,
	mediaId: input.media.id,
	sourceFileSize: input.media.fileSize,
	model: input.selection.model,
	language: input.selection.language,
	quantization: input.selection.quantization,
	resolvedModel: input.resolvedModel,
	words: input.words,
	coveredRanges: input.coveredRanges,
	speechRanges: input.speechRanges,
	createdAt: input.createdAt ?? 1_700_000_000_000,
	updatedAt: 1_700_000_000_000
});

describe('source transcription eligibility', () => {
	it('accepts audio and video whose audio facts are unknown or supported', () => {
		expect(canTranscribeMedia({ mimeType: 'audio/mpeg' })).toBe(true);
		expect(
			canTranscribeMedia({ mimeType: 'video/mp4', hasAudio: true, audioCodecSupported: true })
		).toBe(true);
	});

	it('rejects files that are neither audio nor video', () => {
		expect(sourceTranscriptionBlocker({ mimeType: 'image/png', hasAudio: true })).toBe(
			'not_audio_or_video'
		);
	});

	it('rejects video known to have no audio, even with a supported codec', () => {
		expect(
			sourceTranscriptionBlocker({
				mimeType: 'video/mp4',
				hasAudio: false,
				audioCodecSupported: true
			})
		).toBe('no_audio');
	});

	it('rejects audio the browser cannot decode', () => {
		expect(sourceTranscriptionBlocker({ mimeType: 'video/webm', audioCodecSupported: false })).toBe(
			'unsupported_audio'
		);
	});
});

describe('a recording cut into many pieces', () => {
	const media = recording('talk', 600);
	const pieces = Array.from({ length: 30 }, (_, index) => ({
		id: `piece-${index}`,
		type: 'video' as const,
		trackId: 'track-video-main',
		mediaId: 'talk',
		label: 'Talk',
		from: index * 300,
		durationInFrames: 300,
		sourceFps: 30,
		sourceStart: index * 600,
		sourceEnd: index * 600 + 300,
		sourceDuration: 18_000
	}));

	it('is worth one pass, unless the pieces are a small part of it', () => {
		const seconds = (count: number) => Array.from({ length: count }, () => 10);
		const worth = (count: number, duration: number) =>
			recordingsWorthOnePass(
				seconds(count).map((length) => ({ mediaId: 'talk', seconds: length })),
				() => duration
			).has('talk');
		expect(worth(30, 600)).toBe(true);
		expect(worth(1, 600)).toBe(false);
		expect(worth(3, 5 * 3600)).toBe(false);
	});

	it('is read once, and every piece gets its own words', async () => {
		let stored: SourceTranscript | null = null;
		const storage: SourceTranscriptStorage = { kind: 'local', root: null };
		const transcribe = vi.fn(async () =>
			pieces.map((_, index) => ({
				text: `word${index}`,
				startSeconds: index * 20 + 1,
				endSeconds: index * 20 + 2
			}))
		);
		const service = new TranscriptionService({
			resolveSource: async () => new Blob(['sound']),
			transcribe,
			getSourceTranscript: async () => stored,
			saveSourceTranscript: async (input) => (stored = savedTranscript(input)),
			deleteSourceTranscript: async () => {},
			getStorage: () => storage,
			getCanvas: () => ({ width: 1920, height: 1080 }),
			// Every word is spoken for a second, and the rest is quiet.
			detectQuietRanges: async () =>
				pieces.flatMap((_, index) => [
					{ start: index * 20, end: index * 20 + 1 },
					{ start: index * 20 + 2, end: index * 20 + 20 }
				])
		});
		mediaPool.upsert(media, 'ready');
		timelineStore.setAll({ fps: 30, tracks: createDefaultTracks(), items: pieces });
		try {
			const results = await Promise.all(
				pieces.map((piece) =>
					service.enqueue(
						piece.id,
						{ model: 'parakeet-tdt-v3', quantization: 'hybrid' },
						{ captions: true, force: true, wholeRecording: true }
					)
				)
			);
			expect(transcribe).toHaveBeenCalledOnce();
			expect(results.every((result) => result.coverage?.complete)).toBe(true);
			expect(transcribe.mock.calls[0]).toMatchObject([
				{},
				{ sourceStartSeconds: 0, sourceEndSeconds: 600 }
			]);
			expect(
				results.map((result) => timelineStore.itemById.get(result.subtitleItemId!)?.cues?.[0]?.text)
			).toEqual(pieces.map((_, index) => `word${index}`));
		} finally {
			service.reset();
			mediaPool.remove('talk');
			timelineStore.__resetForTesting();
		}
	});
});

it('leaves out what a speech model writes for a sound it cannot spell', () => {
	const word = (text: string, startSeconds: number) => ({
		text,
		startSeconds,
		endSeconds: startSeconds + 0.4
	});
	const words = normalizeTranscriptWords([
		word('The', 1),
		word('<unk>'.repeat(500), 2),
		word('oven<unk>.', 3)
	]);
	expect(words.map(({ text }) => text)).toEqual(['The', 'oven.']);
});

it('times words from the quiet and the sounds heard while decoding, without a second pass', async () => {
	const storage: SourceTranscriptStorage = { kind: 'local', root: null };
	let stored: SourceTranscript | null = null;
	const media = recording('streamed-quiet', 12);
	const transcribe: TranscriptionServiceDependencies['transcribe'] = async (_file, options) => {
		expect(options.onQuietRanges).toBeTypeOf('function');
		options.onQuietRanges?.(
			[{ start: 2, end: 10 }],
			[
				{ start: 0.6, end: 1.1 },
				{ start: 1.4, end: 1.9 }
			]
		);
		return [
			{ text: 'ola', startSeconds: 0.5, endSeconds: 1.2 },
			// Written into the rest before its sound.
			{ text: 'mundo', startSeconds: 1.2, endSeconds: 1.36 }
		];
	};
	const service = new TranscriptionService({
		resolveSource: async () => new Blob(['audio']),
		transcribe,
		getSourceTranscript: async () => stored,
		saveSourceTranscript: async (input) => (stored = savedTranscript(input)),
		deleteSourceTranscript: async () => {},
		getStorage: () => storage
	});
	mediaPool.upsert(media, 'ready');
	try {
		const result = await service.enqueueMedia(media.id, {
			model: 'parakeet-tdt-v3',
			language: 'pt',
			quantization: 'hybrid'
		});
		expect(result.speechRanges).toEqual([
			{ start: 0, end: 2 },
			{ start: 10, end: 12 }
		]);
		expect(result.words).toMatchObject([
			{ text: 'ola', startSeconds: 0.6, endSeconds: 1.1 },
			{ text: 'mundo', startSeconds: 1.4, endSeconds: 1.9 }
		]);
	} finally {
		service.reset();
		mediaPool.remove(media.id);
	}
});

describe('long-recording checkpoint and resume', () => {
	const longMedia = recording('lecture', 3600);
	const selection = {
		model: 'parakeet-tdt-v3',
		language: 'pt',
		quantization: 'hybrid'
	} as const;

	it('resumes a partially covered source transcript from the missing tail with overlap', async () => {
		const storage: SourceTranscriptStorage = { kind: 'local', root: null };
		let stored: SourceTranscript | null = {
			schemaVersion: 1,
			mediaId: 'lecture',
			sourceFileSize: 999,
			model: selection.model,
			language: selection.language,
			quantization: selection.quantization,
			resolvedModel: selection.model,
			words: [
				{ text: 'inicio', startSeconds: 1, endSeconds: 1.5 },
				{ text: 'meio', startSeconds: 1799, endSeconds: 1799.6 }
			],
			coveredRanges: [{ start: 0, end: 1800 }],
			speechRanges: [{ start: 0, end: 1800 }],
			createdAt: 1_700_000_000_000,
			updatedAt: 1_700_000_000_000
		};
		const calls: Array<{ start?: number; end?: number }> = [];
		const service = new TranscriptionService({
			resolveSource: async () => new Blob(['audio']),
			transcribe: async (_file, opts) => {
				calls.push({ start: opts.sourceStartSeconds, end: opts.sourceEndSeconds });
				const offset = opts.sourceStartSeconds ?? 0;
				return [
					{ text: 'meio', startSeconds: 1799 - offset, endSeconds: 1799.6 - offset },
					{ text: 'fim', startSeconds: 3500 - offset, endSeconds: 3500.6 - offset }
				];
			},
			getSourceTranscript: async () => stored,
			saveSourceTranscript: async (input) => (stored = savedTranscript(input)),
			deleteSourceTranscript: async () => {},
			getStorage: () => storage,
			detectQuietRanges: async () => []
		});
		mediaPool.upsert(longMedia, 'ready');
		try {
			const result = await service.enqueueMedia('lecture', selection);
			expect(calls).toEqual([{ start: 1798, end: 3600 }]);
			expect(result.words.map((w) => w.text)).toEqual(['inicio', 'meio', 'fim']);
			expect(result.coveredRanges).toEqual([{ start: 0, end: 3600 }]);
		} finally {
			service.reset();
			mediaPool.remove('lecture');
		}
	});

	it('checkpoints long runs periodically while active and stops saving once cancelled', async () => {
		const storage: SourceTranscriptStorage = { kind: 'local', root: null };
		let stored: SourceTranscript | null = null;
		const saves: Array<{ covered: Array<{ start: number; end: number }>; words: number }> = [];
		const waitGate = Promise.withResolvers<void>();
		let nowMs = 1_000;
		const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => nowMs);

		const service = new TranscriptionService({
			resolveSource: async () => new Blob(['audio']),
			transcribe: async (_file, opts) => {
				nowMs += 20_000;
				opts.onSegment?.({
					text: 'parte um',
					start: 10,
					end: 90,
					words: [
						{ text: 'parte', start: 10, end: 11 },
						{ text: 'um', start: 89, end: 90 }
					]
				});
				await waitGate.promise;
				nowMs += 20_000;
				opts.onSegment?.({
					text: 'tarde',
					start: 180,
					end: 200,
					words: [{ text: 'tarde', start: 180, end: 200 }]
				});
				throw new DOMException('Transcription cancelled', 'AbortError');
			},
			getSourceTranscript: async () => stored,
			saveSourceTranscript: async (input) => {
				if (input.signal?.aborted) throw new DOMException('Transcription cancelled', 'AbortError');
				saves.push({ covered: input.coveredRanges ?? [], words: input.words.length });
				return (stored = savedTranscript(input));
			},
			deleteSourceTranscript: async () => {},
			getStorage: () => storage,
			detectQuietRanges: async () => []
		});
		mediaPool.upsert(longMedia, 'ready');
		const promise = service.enqueueMedia('lecture', selection).catch((err: Error) => err);
		try {
			await expect.poll(() => saves.length).toBe(1);
			expect(saves[0]).toEqual({ covered: [{ start: 0, end: 90 }], words: 2 });
			service.cancelForMedia('lecture');
			waitGate.resolve();
			expect(await promise).toMatchObject({ name: 'AbortError' });
			expect(saves).toHaveLength(1);
		} finally {
			nowSpy.mockRestore();
			waitGate.resolve();
			service.reset();
			mediaPool.remove('lecture');
		}
	});
});
