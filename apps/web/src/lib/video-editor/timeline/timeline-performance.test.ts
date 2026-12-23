import { beforeEach, describe, expect, it } from 'vitest';
import type { TimelineItem, TimelineTrack } from '../project/types';
import { peaksForWindow } from '../media/peaks';
import { planTimelineWaveformRenderWindow } from './waveform-render-window';
import { buildSnapTargets, calculateMoveSnap } from './snapping';
import {
	buildTimelineDensityBuckets,
	buildTimelineItemRangeIndex,
	buildTimelineTrackRenderPlan,
	DENSE_TIMELINE_TRACK_ITEM_THRESHOLD
} from './timeline-viewport';
import { timelineStore } from './stores/timeline-store.svelte';
import { commandHistory, execute } from './commands/command-store.svelte';
import { captureSnapshot, snapshotsEqual } from './commands/snapshot.svelte';

function makeTrack(id: string): TimelineTrack {
	return {
		id,
		name: id,
		kind: 'video',
		height: 64,
		locked: false,
		visible: true,
		muted: false,
		solo: false,
		order: 0
	};
}

function makeItem(
	id: string,
	trackId: string,
	from: number,
	durationInFrames: number
): TimelineItem {
	return {
		id,
		trackId,
		from,
		durationInFrames,
		label: id,
		type: 'video',
		mediaId: 'media-1',
		sourceStart: 0,
		sourceDuration: 9000,
		sourceFps: 30,
		speed: 1
	};
}

describe('timeline performance invariants', () => {
	beforeEach(() => {
		timelineStore.__resetForTesting();
		commandHistory.clearHistory();
	});

	it('peaksForWindow superblock index matches exact maxima across incremental loads', () => {
		const sampleCount = 12000;
		const peaks = new Float32Array(sampleCount);
		for (let i = 0; i < sampleCount; i++) {
			peaks[i] = ((i * 73) % 500) / 1000;
		}
		// Inject sharp spikes on block/superblock boundaries.
		peaks[63] = 0.991;
		peaks[4096] = 0.995;
		peaks[8191] = 0.999;

		const waveform = {
			peaks,
			samplesPerSecond: 500,
			durationSeconds: sampleCount / 500,
			loadedSamples: 4100,
			isComplete: false
		};

		// First query indexes up to loadedSamples = 4100.
		const partial = peaksForWindow(waveform, 0, 240, 30, 8);
		expect(partial[1]).toBeCloseTo(0.991, 3);

		// Second query advances loadedSamples incrementally across remaining superblocks.
		waveform.loadedSamples = sampleCount;
		waveform.isComplete = true;
		const full = peaksForWindow(waveform, 0, 720, 30, 6);
		const samplesPerCol = sampleCount / 6;
		for (let col = 0; col < 6; col++) {
			const start = Math.floor(col * samplesPerCol);
			const end = Math.min(sampleCount - 1, Math.floor((col + 1) * samplesPerCol) - 1);
			let expected = 0;
			for (let s = start; s <= end; s++) {
				if (peaks[s]! > expected) expected = peaks[s]!;
			}
			expect(full[col * 2 + 1]).toBeCloseTo(expected, 5);
		}
	});

	it('planTimelineWaveformRenderWindow stays stable across scroll and position moves for clips <= 2048px', () => {
		const a = planTimelineWaveformRenderWindow({
			clipFromFrame: 300,
			clipDurationFrames: 400,
			sourceStartFrame: 0,
			sourceEndFrame: 400,
			pixelsPerFrame: 1,
			scrollLeft: 0,
			viewportWidth: 1200,
			headerWidth: 160,
			reversed: false
		});
		const b = planTimelineWaveformRenderWindow({
			clipFromFrame: 600,
			clipDurationFrames: 400,
			sourceStartFrame: 0,
			sourceEndFrame: 400,
			pixelsPerFrame: 1,
			scrollLeft: 250,
			viewportWidth: 1200,
			headerWidth: 160,
			reversed: false
		});
		expect(a).toEqual(b);
		expect(a?.leftPx).toBe(0);
		expect(a?.widthPx).toBe(400);
	});

	it('command snapshots share immutable item references across undo and redo', () => {
		const track = makeTrack('v1');
		const items = Array.from({ length: 200 }, (_, i) => makeItem(`clip-${i}`, 'v1', i * 100, 90));
		timelineStore.setAll({ tracks: [track], items });
		const before = captureSnapshot();
		expect(before.items).toBe(timelineStore.items);

		execute('MOVE_ONE', () => {
			timelineStore._moveItems([{ id: 'clip-0', from: 5 }]);
		});
		expect(timelineStore.items[1]).toBe(before.items[1]);
		expect(snapshotsEqual(before, captureSnapshot())).toBe(false);

		commandHistory.undo();
		expect(timelineStore.items.length).toBe(before.items.length);
		expect(timelineStore.items[0]).toBe(before.items[0]);
		expect(timelineStore.items[199]).toBe(before.items[199]);
		expect(snapshotsEqual(before, captureSnapshot())).toBe(true);
	});

	it('cached buildSnapTargets stays sorted and excludes dragged items', () => {
		const track = makeTrack('v1');
		const items = Array.from({ length: 60 }, (_, i) => makeItem(`c-${i}`, 'v1', i * 100, 80));
		const targets = buildSnapTargets({
			items,
			tracks: [track],
			transitions: [],
			markers: [{ id: 'm1', frame: 250, color: '#fff' }],
			currentFrame: 125,
			durationInFrames: 6000,
			fps: 30,
			zoomLevel: 0.5,
			excludeItemIds: ['c-2']
		});
		for (let i = 1; i < targets.length; i++) {
			expect(targets[i]!.frame).toBeGreaterThanOrEqual(targets[i - 1]!.frame);
		}
		expect(targets.some((t) => t.itemId === 'c-2')).toBe(false);
		expect(calculateMoveSnap(298, 50, targets, 5).snappedFrame).toBe(300);
	});

	it('buildTimelineTrackRenderPlan switches from dense overview to native clips when zoomed in', () => {
		const items = Array.from({ length: DENSE_TIMELINE_TRACK_ITEM_THRESHOLD + 10 }, (_, i) =>
			makeItem(`d-${i}`, 'v1', i * 100, 80)
		);
		const index = buildTimelineItemRangeIndex(items);
		const buckets = buildTimelineDensityBuckets(items);

		const zoomedOut = buildTimelineTrackRenderPlan({
			index,
			range: { start: 0, end: 5000 },
			pixelsPerFrame: 0.1,
			selectedItemIds: [],
			densityBuckets: buckets
		});
		expect(zoomedOut.isDense).toBe(true);
		expect(zoomedOut.densityBuckets.length).toBeGreaterThan(0);

		const zoomedIn = buildTimelineTrackRenderPlan({
			index,
			range: { start: 0, end: 500 },
			pixelsPerFrame: 1,
			selectedItemIds: [],
			densityBuckets: buckets
		});
		expect(zoomedIn.isDense).toBe(false);
		expect(zoomedIn.densityBuckets.length).toBe(0);
		expect(zoomedIn.nativeItems.length).toBe(5);
	});
});
