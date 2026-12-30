import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { TimelineItem } from '../project/types';
import { createBlankProject } from '../project/defaults';
import { editorSession } from '../editor.svelte';
import { mediaPool } from '../media/pool.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import type { SourceTranscript } from '../workspace-fs/source-transcripts';

const mockTranscribeCutWindows = vi.fn();
const mockTranscribePcmChunks = vi.fn();
const mockResolveMediaBlob = vi.fn(
	async () => new File(['audio'], 'talk.mp4', { type: 'video/mp4' })
);

vi.mock('./engine/transcriber', async (importOriginal) => {
	const actual = await importOriginal<typeof import('./engine/transcriber')>();
	return {
		...actual,
		transcribeCutWindows: (...args: unknown[]) => mockTranscribeCutWindows(...args),
		transcribePcmChunks: (...args: unknown[]) => mockTranscribePcmChunks(...args)
	};
});

vi.mock('../media/resolve-media-blob', () => ({
	resolveMediaBlob: (...args: unknown[]) => mockResolveMediaBlob(...args)
}));

vi.mock('./timeline-transcript.svelte', async (importOriginal) => {
	const actual = await importOriginal<typeof import('./timeline-transcript.svelte')>();
	return {
		...actual,
		loadTimelineTranscripts: async () => undefined
	};
});

import { checkCuts, clearCutCheckCache } from './check-cuts';
import { transcriptionService } from './transcription-service.svelte';

const media: MediaMetadata = {
	id: 'talk',
	storageType: 'local',
	fileName: 'talk.mp4',
	fileSize: 12345,
	fileLastModified: 1700000000,
	mimeType: 'video/mp4',
	duration: 120,
	width: 1920,
	height: 1080,
	fps: 30,
	codec: 'h264',
	bitrate: 1_000_000,
	tags: [],
	hasAudio: true
};

function makeClips(
	offsets: Array<{ id: string; fromSec: number; durSec: number; srcSec: number }>
): TimelineItem[] {
	return offsets.map((o) => ({
		id: o.id,
		type: 'video',
		trackId: 'track-video-main',
		mediaId: 'talk',
		label: o.id,
		from: Math.round(o.fromSec * 30),
		durationInFrames: Math.round(o.durSec * 30),
		sourceFps: 30,
		sourceStart: Math.round(o.srcSec * 30),
		sourceEnd: Math.round((o.srcSec + o.durSec) * 30),
		sourceDuration: 120 * 30
	}));
}

function setupProject(clips: TimelineItem[], words: SourceTranscript['words']) {
	const project = createBlankProject('Check cuts test');
	const tracks = project.timeline!.tracks;
	clips.forEach((c) => {
		c.trackId = tracks.find((t) => t.kind === 'video')!.id;
	});
	project.timeline!.items = clips;
	editorSession.project = project;
	timelineStore.setAll({ fps: 30, tracks, items: clips });
	mediaPool.upsert(media, 'ready');
	const stored: SourceTranscript = {
		mediaId: 'talk',
		sourceFileName: media.fileName,
		sourceFileSize: media.fileSize,
		model: 'parakeet-tdt-v3',
		language: 'pt',
		quantization: 'hybrid',
		resolvedModel: 'parakeet-tdt-v3',
		words,
		coveredRanges: [{ start: 0, end: 120 }],
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z'
	};
	vi.spyOn(transcriptionService, 'storedTranscript').mockReturnValue(stored);
}

afterEach(() => {
	clearCutCheckCache();
	mockTranscribeCutWindows.mockReset();
	mockTranscribePcmChunks.mockReset();
	editorSession.project = null;
	mediaPool.clear();
	timelineStore.__resetForTesting();
	vi.restoreAllMocks();
});

describe('checkCuts caching and window reuse', () => {
	it('reuses cached cut results on unchanged repeat and across ripple edits', async () => {
		const sourceWords = [
			{ text: 'um', startSeconds: 1.0, endSeconds: 1.4 },
			{ text: 'dois', startSeconds: 1.6, endSeconds: 2.0 },
			{ text: 'tres', startSeconds: 20.5, endSeconds: 21.0 },
			{ text: 'quatro', startSeconds: 21.2, endSeconds: 21.8 },
			{ text: 'cinco', startSeconds: 60.5, endSeconds: 61.0 },
			{ text: 'seis', startSeconds: 61.2, endSeconds: 61.8 }
		];
		const initialClips = makeClips([
			{ id: 'c1', fromSec: 0, durSec: 12, srcSec: 0 },
			{ id: 'c2', fromSec: 12, durSec: 12, srcSec: 20 },
			{ id: 'c3', fromSec: 24, durSec: 12, srcSec: 60 }
		]);
		setupProject(initialClips, sourceWords);

		mockTranscribeCutWindows.mockImplementation(
			async (_files, windows: Array<{ window: { start: number; end: number } }>) => {
				// Return expected words inside whichever timeline windows were requested.
				const timelineWords = [
					{ text: 'um', start: 1.0, end: 1.4 },
					{ text: 'dois', start: 1.6, end: 2.0 },
					{ text: 'tres', start: 12.5, end: 13.0 },
					{ text: 'quatro', start: 13.2, end: 13.8 },
					{ text: 'cinco', start: 24.5, end: 25.0 },
					{ text: 'seis', start: 25.2, end: 25.8 }
				];
				return timelineWords.filter((w) =>
					windows.some((plan) => w.end >= plan.window.start && w.start <= plan.window.end)
				);
			}
		);

		const first = await checkCuts();
		expect(first.ok).toBe(true);
		expect(mockTranscribeCutWindows).toHaveBeenCalledTimes(1);

		// Repeat unchanged: 100% cache hit, zero ASR calls!
		const second = await checkCuts();
		expect(second).toEqual(first);
		expect(mockTranscribeCutWindows).toHaveBeenCalledTimes(1);

		// Ripple-trim c1 shorter by 2 seconds: c2 and c3 shift earlier by 2 s.
		// The cut between c2 and c3 (now at 22 s instead of 24 s) is completely unchanged relative
		// to its cut start, so it hits cache and is NOT included in the windows sent to ASR!
		const rippledClips = makeClips([
			{ id: 'c1', fromSec: 0, durSec: 10, srcSec: 0 },
			{ id: 'c2', fromSec: 10, durSec: 12, srcSec: 20 },
			{ id: 'c3', fromSec: 22, durSec: 12, srcSec: 60 }
		]);
		setupProject(rippledClips, sourceWords);

		const third = await checkCuts();
		expect(third.ok).toBe(true);
		expect(mockTranscribeCutWindows).toHaveBeenCalledTimes(2);
		const requestedWindows = mockTranscribeCutWindows.mock.calls[1]![1] as Array<{
			window: { start: number; end: number };
		}>;
		// The unchanged cut at 22 s (and end at 34 s) must NOT be re-transcribed!
		expect(requestedWindows.some((w) => w.window.start <= 22 && w.window.end >= 22)).toBe(false);
		expect(requestedWindows.some((w) => w.window.start <= 10 && w.window.end >= 10)).toBe(true);
	});
});
