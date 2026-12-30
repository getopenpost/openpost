/*
 * Scale and operation-count regression tests for two-hour edits (~2,500 clips,
 * 350 overlays, 12,000 words). Asserts bounded store publish counts and exact
 * semantics rather than wall-clock timings.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { mediaPool } from '../media/pool.svelte';
import { createDefaultTracks } from '../project/defaults';
import type { TimelineItem } from '../project/types';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import type { TranscriptWord } from '../transcript/cues';
import { assembleTimeline, type AssemblySegment } from './actions/assemble-timeline';
import { placeTimeline, type PlaceEntryInput } from './actions/place-timeline';
import { removeTranscriptItemRanges, type ItemSourceRanges } from './actions/range-removal';
import { transitionsStore } from './actions/transitions-store.svelte';
import { checkTimeline } from './check-timeline';
import { commandHistory } from './commands/command-store.svelte';
import { insertTime } from './insert-time';
import { timelineStore } from './stores/timeline-store.svelte';

const FPS = 30;
const RAW_MEDIA: MediaMetadata = {
	id: 'raw-1',
	fileName: 'raw1.mp4',
	storageType: 'handle',
	fileSize: 4_000_000_000,
	mimeType: 'video/mp4',
	duration: 10_000,
	width: 1920,
	height: 1080,
	fps: FPS,
	codec: 'avc',
	bitrate: 0,
	hasAudio: true,
	tags: []
};
const GRAPHIC_MEDIA: MediaMetadata = {
	id: 'gfx-1',
	fileName: 'overlay.png',
	storageType: 'handle',
	fileSize: 12_000,
	mimeType: 'image/png',
	duration: 0,
	width: 1920,
	height: 1080,
	fps: 0,
	codec: '',
	bitrate: 0,
	hasAudio: false,
	tags: ['image']
};

function makeSegments(count: number, skipIndices = new Set<number>()): AssemblySegment[] {
	const list: AssemblySegment[] = [];
	for (let i = 0; i < count; i++) {
		if (skipIndices.has(i)) continue;
		list.push({
			name: `Cut ${i + 1}`,
			source: { media: RAW_MEDIA, inSeconds: i * 3 + 0.5 },
			seconds: 2.5,
			look: { grayscale: false },
			sound: 1,
			chapter: false
		});
	}
	return list;
}

function makeOverlays(count: number): PlaceEntryInput[] {
	return Array.from({ length: count }, (_, i) => ({
		media: 'overlay.png',
		at: i * 17 + 1,
		seconds: 3,
		track: 'V2',
		name: `Graphic ${i + 1}`
	}));
}

function makeWords(count: number): TranscriptWord[] {
	return Array.from({ length: count }, (_, i) => ({
		text: `word${i}`,
		startSeconds: i * 0.6 + 0.1,
		endSeconds: i * 0.6 + 0.45
	}));
}

function reset(): void {
	sequenceStore.reset();
	timelineStore.__resetForTesting();
	transitionsStore.setAll([]);
	mediaPool.clear();
	commandHistory.clearHistory();
}

beforeEach(() => {
	reset();
	sequenceStore.load(
		{ tracks: createDefaultTracks(), items: [] },
		{ width: 1920, height: 1080, fps: FPS }
	);
	mediaPool.loadAll([RAW_MEDIA, GRAPHIC_MEDIA]);
});

afterEach(() => {
	vi.restoreAllMocks();
	reset();
});

describe('long-edits timeline scale invariants', () => {
	it('assembles 2,500 clips and places 350 overlays with bounded store publishes', () => {
		const addSpy = vi.spyOn(timelineStore, '_addItem');
		const setSpy = vi.spyOn(timelineStore, '_setItems');

		const assembled = assembleTimeline({
			segments: makeSegments(2500),
			music: [],
			startFrame: 0,
			replace: false
		});
		expect(assembled.segments).toHaveLength(2500);
		expect(addSpy).not.toHaveBeenCalled();
		expect(setSpy).toHaveBeenCalledTimes(1);

		setSpy.mockClear();
		const placed = placeTimeline({ entries: makeOverlays(350), overlap: 'above' });
		expect(placed.ok).toBe(true);
		expect(addSpy).not.toHaveBeenCalled();
		expect(setSpy).toHaveBeenCalledTimes(1);
		expect(timelineStore.items).toHaveLength(2850);
	});

	it('replace assemble keeps unchanged clip ids/effects and re-anchors V2 graphics in one publish and one undo step', () => {
		assembleTimeline({
			segments: makeSegments(2500),
			music: [],
			startFrame: 0,
			replace: false
		});
		const placed = placeTimeline({ entries: makeOverlays(350), overlap: 'above' });
		expect(placed.ok).toBe(true);

		// Attach custom voice enhancement and an effect to clip #20 to verify preservation.
		const beforeV1 = timelineStore.items
			.filter((item) => item.mediaId === RAW_MEDIA.id)
			.toSorted((a, b) => a.from - b.from);
		const clip20Before = beforeV1[20]!;
		timelineStore._updateItems([
			{
				id: clip20Before.id,
				patch: {
					audioEnhanceVoice: { strength: 0.7 },
					effects: [
						{
							id: 'fx-keep',
							type: 'gpu',
							effectId: 'gpu-exposure',
							params: { exposure: 0.3 },
							enabled: true
						}
					]
				}
			}
		]);

		// Graphic 1 sits at t=1s (frame 30, inside clip 0: 0..75).
		// Graphic 2 sits at t=18s (frame 540, inside clip 7: 525..600).
		// Graphic 10 sits at t=154s (frame 4620, inside clip 61).
		const beforeOverlays = timelineStore.items
			.filter((item) => item.mediaId === GRAPHIC_MEDIA.id)
			.toSorted((a, b) => a.from - b.from);
		const g1Before = beforeOverlays[0]!;
		const g2Before = beforeOverlays[1]!;
		const g10Before = beforeOverlays[9]!;

		// Drop clips 5..9 (12.5 s = 375 frames removed, including clip 7 which hosts Graphic 2!).
		const setSpy = vi.spyOn(timelineStore, '_setItems');
		const addSpy = vi.spyOn(timelineStore, '_addItem');

		const receipt = assembleTimeline({
			segments: makeSegments(2500, new Set([5, 6, 7, 8, 9])),
			music: [],
			startFrame: 0,
			replace: true
		});

		expect(addSpy).not.toHaveBeenCalled();
		expect(setSpy).toHaveBeenCalledTimes(1);
		expect(receipt.replaceSummary).toMatchObject({
			kept: 2495,
			added: 0,
			removed: 5
		});
		expect(receipt.replaceSummary?.moved).toBe(2490);
		expect(receipt.replaceSummary?.overlays).toMatchObject({
			dropped: 1
		});

		// Clip 20 kept its exact id, audioEnhanceVoice, and custom effect, shifted left by 375 frames.
		const clip20After = timelineStore.itemById.get(clip20Before.id)!;
		expect(clip20After).toBeDefined();
		expect(clip20After.from).toBe(clip20Before.from - 375);
		expect(clip20After.audioEnhanceVoice).toEqual({ strength: 0.7 });
		expect(clip20After.effects?.[0]?.id).toBe('fx-keep');

		// Graphic 1 (before cut) kept its exact position and object identity!
		const g1After = timelineStore.itemById.get(g1Before.id)!;
		expect(g1After).toBe(g1Before);

		// Graphic 2 (only over dropped clips 7..8) was dropped cleanly.
		expect(timelineStore.itemById.get(g2Before.id)).toBeUndefined();

		// Graphic 10 (after cut) moved left by exact 375 frames onto the same source moment!
		const g10After = timelineStore.itemById.get(g10Before.id)!;
		expect(g10After).toBeDefined();
		expect(g10After.from).toBe(g10Before.from - 375);
		expect(g10After.durationInFrames).toBe(g10Before.durationInFrames);

		// Single undo restores the full 2,850-item timeline with Graphic 2 back in place!
		commandHistory.undo();
		expect(timelineStore.items).toHaveLength(2850);
		expect(timelineStore.itemById.get(g2Before.id)?.from).toBe(g2Before.from);
	});

	it('replace gives a clip played at another speed or without its own sound a fresh start', () => {
		assembleTimeline({ segments: makeSegments(3), music: [], startFrame: 0, replace: false });
		const [fast, silent, plain] = timelineStore.items.toSorted((a, b) => a.from - b.from);
		timelineStore._updateItems([
			// Twice the speed over the same length, so it uses twice the footage.
			{ id: fast!.id, patch: { speed: 2, sourceEnd: (fast!.sourceStart ?? 0) + 150 } },
			{ id: silent!.id, patch: { audioDetached: true, linkedGroupId: 'pair' } }
		]);
		timelineStore._addItem({
			...silent!,
			id: 'detached-sound',
			type: 'audio',
			trackId: timelineStore.tracks.find((track) => track.kind === 'audio')!.id,
			linkedGroupId: 'pair'
		});

		assembleTimeline({ segments: makeSegments(3), music: [], startFrame: 0, replace: true });

		const after = timelineStore.items.toSorted((a, b) => a.from - b.from);
		expect(after).toHaveLength(3);
		for (const clip of after) {
			expect(clip.speed ?? 1).toBe(1);
			expect(clip.audioDetached ?? false).toBe(false);
			expect(clip.sourceEnd! - clip.sourceStart!).toBe(clip.durationInFrames);
		}
		expect(after[2]!.id).toBe(plain!.id);
	});

	it('removes 500 transcript ranges across 2,500 clips and 350 sync-locked overlays with bounded publishes', () => {
		assembleTimeline({
			segments: makeSegments(2500),
			music: [],
			startFrame: 0,
			replace: false
		});
		placeTimeline({ entries: makeOverlays(350), overlap: 'above' });

		const v1Clips = timelineStore.items
			.filter((item) => item.mediaId === RAW_MEDIA.id)
			.toSorted((a, b) => a.from - b.from);
		const ranges: ItemSourceRanges = {};
		for (let i = 0; i < 500; i++) {
			const clip = v1Clips[i * 4]!;
			const s0 = (clip.sourceStart ?? 0) / FPS;
			ranges[clip.id] = [{ start: s0 + 0.5, end: s0 + 1.0 }];
		}

		const splitSpy = vi.spyOn(timelineStore, '_splitItem');
		const moveSpy = vi.spyOn(timelineStore, '_moveItems');
		const removeSpy = vi.spyOn(timelineStore, '_removeItems');
		const setSpy = vi.spyOn(timelineStore, '_setItems');

		const res = removeTranscriptItemRanges(ranges);
		expect(res.removedRangeCount).toBe(500);
		expect(res.splitCount).toBe(1000);
		// Must not split/move/remove per boundary in the store; at most 2 bulk _setItems publishes (direct + sync-lock).
		expect(splitSpy).not.toHaveBeenCalled();
		expect(moveSpy).not.toHaveBeenCalled();
		expect(removeSpy).not.toHaveBeenCalled();
		expect(setSpy.mock.calls.length).toBeLessThanOrEqual(2);
	});

	it('skips continuous cuts and intentional speech.addPauses fillers in timeline.check short_clips', () => {
		const tracks = timelineStore.tracks;
		const v1 = tracks.find((t) => t.kind === 'video')!;
		const words: TranscriptWord[] = [
			{ text: 'hello', startSeconds: 1.0, endSeconds: 1.5 },
			{ text: 'world', startSeconds: 1.55, endSeconds: 2.0 },
			{ text: 'later', startSeconds: 10.0, endSeconds: 10.6 }
		];
		const baseClip: TimelineItem = {
			id: 'c1',
			trackId: v1.id,
			type: 'video',
			label: 'raw1.mp4',
			mediaId: RAW_MEDIA.id,
			from: 0,
			durationInFrames: 90,
			sourceStart: 30,
			sourceEnd: 120,
			sourceDuration: 3000,
			sourceFps: FPS,
			volume: 1
		};
		// Insert a 12-frame (0.4s) pause inside baseClip at frame 45 (between "hello" and "world"),
		// pulling quiet footage from 5.0..7.0s (frames 150..210).
		const paused = insertTime({
			items: [baseClip],
			tracks,
			transitions: [],
			markers: [],
			compositions: [],
			fps: FPS,
			pauses: [{ frame: 45, frames: 12 }],
			quiet: () => [{ start: 5.0, end: 7.0 }]
		});
		expect(paused.items).toHaveLength(3);
		const filler = paused.items.find((item) => item.durationInFrames === 12);
		expect(filler).toBeDefined();

		// Add a 3-frame continuous continuation clip (no source jump after paused right piece ending at 120).
		const continuous: TimelineItem = {
			...baseClip,
			id: 'cont',
			from: 102,
			durationInFrames: 3,
			sourceStart: 120,
			sourceEnd: 123
		};
		// And a genuine 3-frame wordless leftover scrap after a source jump at the end.
		const scrap: TimelineItem = {
			...baseClip,
			id: 'scrap',
			from: 105,
			durationInFrames: 3,
			sourceStart: 270,
			sourceEnd: 273
		};

		const report = checkTimeline({
			items: [...paused.items, continuous, scrap],
			tracks,
			fps: FPS,
			canvasWidth: 1920,
			canvasHeight: 1080,
			mediaEntries: new Map([[RAW_MEDIA.id, mediaPool.entry(RAW_MEDIA.id)!]]),
			transcriptWordsByMedia: new Map([[RAW_MEDIA.id, words]]),
			checks: ['short_clips'],
			limits: { min_clip_frames: 5 }
		});
		const flaggedIds = report.findings.flatMap((f) => f.item_ids);
		expect(flaggedIds).not.toContain(filler!.id);
		expect(flaggedIds).not.toContain('cont');
		expect(flaggedIds).toContain('scrap');
	});

	it('runs checkTimeline across 2,500 clips and 12,000 words cleanly', () => {
		assembleTimeline({
			segments: makeSegments(2500),
			music: [],
			startFrame: 0,
			replace: false
		});
		placeTimeline({ entries: makeOverlays(350), overlap: 'above' });
		const report = checkTimeline({
			items: timelineStore.items,
			tracks: timelineStore.tracks,
			fps: FPS,
			canvasWidth: 1920,
			canvasHeight: 1080,
			mediaEntries: new Map([
				[RAW_MEDIA.id, mediaPool.entry(RAW_MEDIA.id)!],
				[GRAPHIC_MEDIA.id, mediaPool.entry(GRAPHIC_MEDIA.id)!]
			]),
			transcriptWordsByMedia: new Map([[RAW_MEDIA.id, makeWords(12000)]])
		});
		expect(report.checked.length).toBeGreaterThan(10);
	});
});
