import { beforeEach, describe, expect, it } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { MatchedRecordings, MatchedSource } from '../../audio/sync/match-recordings';
import { mediaPool } from '../../media/pool.svelte';
import type { TimelineItem, TimelineTrack } from '../../project/types';
import { commandHistory } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { nudgeSound, placeSyncedMedia, syncClips } from './sync-clips';

const FPS = 30;

function track(id: string, kind: 'video' | 'audio', order: number, locked = false): TimelineTrack {
	return {
		id,
		name: id,
		kind,
		height: 60,
		locked,
		visible: true,
		muted: false,
		solo: false,
		order
	};
}

function clip(id: string, patch: Partial<TimelineItem> = {}): TimelineItem {
	return {
		id,
		trackId: 'V1',
		type: 'video',
		mediaId: `${id}-file`,
		label: id,
		from: 0,
		durationInFrames: 300,
		sourceStart: 0,
		sourceEnd: 300,
		sourceDuration: 3000,
		sourceFps: 30,
		...patch
	};
}

function source(
	id: string,
	offsetSeconds: number,
	patch: Partial<MatchedSource> = {}
): MatchedSource {
	return {
		mediaId: `${id}-file`,
		offsetSeconds,
		driftPpm: 0,
		confidence: 0.9,
		status: 'matched',
		...patch
	};
}

function match(sources: MatchedSource[], otherGroups: MatchedRecordings['otherGroups'] = []) {
	return { referenceMediaId: sources[0]!.mediaId, sources, otherGroups };
}

function open(items: TimelineItem[], tracks = [track('V1', 'video', 0), track('A1', 'audio', 1)]) {
	commandHistory.clearHistory();
	timelineStore.setAll({ fps: FPS, currentFrame: 0, tracks, items });
	for (const item of items)
		if (item.mediaId)
			mediaPool.upsert(
				{
					id: item.mediaId,
					storageType: 'workspace',
					fileName: `${item.mediaId}.mp4`,
					fileSize: 1,
					mimeType: item.type === 'audio' ? 'audio/wav' : 'video/mp4',
					duration: 100,
					width: 1920,
					height: 1080,
					fps: item.type === 'audio' ? 0 : 30,
					codec: '',
					bitrate: 0,
					hasAudio: true,
					tags: [item.type]
				} satisfies MediaMetadata,
				'ready'
			);
}

const at = (id: string) => timelineStore.itemById.get(id)!;

describe('syncClips', () => {
	beforeEach(() => open([]));

	it('moves a clip with its linked sound to a free track, in one undo step', () => {
		open([
			clip('wide'),
			clip('close', { from: 300, linkedGroupId: 'pair' }),
			clip('close-sound', {
				type: 'audio',
				trackId: 'A1',
				from: 300,
				mediaId: 'close-file',
				linkedGroupId: 'pair'
			})
		]);
		const reports = syncClips(['wide', 'close'], match([source('wide', 0), source('close', 2.01)]));
		// 2.01 s is frame 60.3: picture goes to 60 and the exact time stays in the answer.
		expect(at('wide').from).toBe(0);
		expect(at('close').from).toBe(60);
		expect(at('close-sound').from).toBe(60);
		expect(at('close').trackId).not.toBe('V1');
		expect(reports).toMatchObject([
			{ itemId: 'wide', outcome: 'kept', movedFrames: 0 },
			{ itemId: 'close', outcome: 'moved', movedFrames: -240, confidence: 0.9 }
		]);
		expect(reports[1]!.exactStartSeconds).toBeCloseTo(2.01, 6);
		commandHistory.undo();
		expect(at('close')).toMatchObject({ from: 300, trackId: 'V1' });
		expect(timelineStore.tracks).toHaveLength(2);
	});

	it('uses the trimmed start of each clip and leaves room before the first one', () => {
		open([
			clip('late', { from: 30, sourceStart: 600, sourceEnd: 900 }),
			clip('early', { from: 400, sourceStart: 90, sourceEnd: 390 })
		]);
		// late plays shared second 20, early shared second 5 + 3 = 8: twelve seconds sooner.
		syncClips(['late', 'early'], match([source('late', 0), source('early', 5)]));
		expect(at('late').from - at('early').from).toBe(360);
		expect(at('early').from).toBe(400);
	});

	it('places sound between frames by reading its source from there', () => {
		open([
			clip('camera'),
			clip('mic', { type: 'audio', trackId: 'A1', from: 90, sourceStart: 60, sourceEnd: 360 })
		]);
		syncClips(['camera', 'mic'], match([source('camera', 0), source('mic', 1.01)]));
		// The mic's frame 60 is shared second 3.01, frame 90.3. It starts on 90, 0.3 frames sooner.
		expect(at('mic').from).toBe(90);
		expect(at('mic').sourceStart).toBeCloseTo(59.7, 6);
		const again = syncClips(['camera', 'mic'], match([source('camera', 0), source('mic', 1.01)]));
		expect(again.map(({ outcome }) => outcome)).toEqual(['kept', 'kept']);
	});

	it('corrects a drifting clock only when it would show', () => {
		const hour = 60 * 60 * FPS;
		const long = { durationInFrames: hour, sourceEnd: hour, sourceDuration: hour };
		open([
			clip('camera', long),
			clip('recorder', { ...long, type: 'audio', trackId: 'A1' }),
			clip('short', { type: 'audio', trackId: 'A1' })
		]);
		const reports = syncClips(
			['camera', 'recorder', 'short'],
			match([
				source('camera', 0),
				source('recorder', 0, { driftPpm: 50 }),
				source('short', 0, { driftPpm: 50 })
			])
		);
		// An hour of a clock 50 ppm slow lasts 180 ms longer, 5.4 frames.
		expect(at('recorder').speed).toBeCloseTo(1 / 1.00005, 9);
		expect(at('recorder').durationInFrames - hour).toBe(5);
		expect(reports[1]).toMatchObject({ outcome: 'moved', speed: at('recorder').speed });
		expect(at('short').speed).toBeUndefined();
	});

	it('keeps a locked clip still and never changes a locked track', () => {
		const tracks = [
			track('V1', 'video', 1),
			track('V2', 'video', 0, true),
			track('V3', 'video', -1, true),
			track('A1', 'audio', 2)
		];
		open(
			[
				clip('free'),
				clip('fixed', { trackId: 'V2', from: 200 }),
				clip('stuck', { trackId: 'V3', from: 10 })
			],
			tracks
		);
		const reports = syncClips(
			['free', 'fixed', 'stuck'],
			match([source('free', 0), source('fixed', 1), source('stuck', 2)])
		);
		expect(at('fixed').from).toBe(200);
		expect(at('stuck').from).toBe(10);
		expect(at('free').from).toBe(170);
		expect(reports.map(({ outcome }) => outcome)).toEqual(['moved', 'kept', 'locked']);
		expect(reports[2]!.problem).toContain('locked track');
	});

	it('lines up separate takes separately and explains what it left alone', () => {
		open([
			clip('cam1'),
			clip('mic1', { type: 'audio', trackId: 'A1' }),
			clip('cam2', { from: 300 }),
			clip('mic2', { type: 'audio', trackId: 'A1', from: 300 }),
			clip('stranger', { from: 600 }),
			clip('maybe', { from: 900 }),
			clip('fast', { from: 1200, speed: 2 })
		]);
		const reports = syncClips(
			['cam1', 'mic1', 'cam2', 'mic2', 'stranger', 'maybe', 'fast'],
			match(
				[
					source('cam1', 0),
					source('mic1', 1),
					source('cam2', 0, { status: 'unmatched', confidence: 0 }),
					source('mic2', 0, { status: 'unmatched', confidence: 0 }),
					source('stranger', 0, { status: 'unmatched', confidence: 0 }),
					source('maybe', 4, { status: 'unsure', confidence: 0.3, candidates: [4, 6] }),
					source('fast', 3)
				],
				[{ referenceMediaId: 'cam2-file', sources: [source('cam2', 0), source('mic2', 2)] }]
			)
		);
		expect(at('mic1').from).toBe(30);
		expect(at('mic2').from).toBe(360);
		expect(Object.fromEntries(reports.map((report) => [report.itemId, report.outcome]))).toEqual({
			cam1: 'kept',
			mic1: 'moved',
			cam2: 'kept',
			mic2: 'moved',
			stranger: 'unmatched',
			maybe: 'unsure',
			fast: 'speed'
		});
		expect(reports.find(({ itemId }) => itemId === 'maybe')!.candidateStartSeconds).toEqual([4, 6]);
		expect(at('maybe').from).toBe(900);
	});

	it('leaves a clip alone when it changed while listening', () => {
		open([clip('a'), clip('b', { from: 300 }), clip('c', { from: 600 })]);
		const before = new Map([
			['a', 'a-file:0:300:'],
			['b', 'b-file:0:300:'],
			['c', 'c-file:0:300:'],
			['gone', 'x']
		]);
		timelineStore._updateItems([{ id: 'c', patch: { sourceStart: 50 } }]);
		const reports = syncClips(
			['a', 'b', 'c', 'gone'],
			match([source('a', 0), source('b', 1), source('c', 2)]),
			before
		);
		expect(at('b').from).toBe(30);
		expect(at('c').from).toBe(600);
		expect(reports.find(({ itemId }) => itemId === 'c')!.outcome).toBe('changed');
		expect(reports.find(({ itemId }) => itemId === 'gone')!.outcome).toBe('changed');
	});
});

describe('placeSyncedMedia', () => {
	it('adds matching files lined up on free tracks in one undo step', () => {
		open([clip('one'), clip('two'), clip('three')]);
		timelineStore._setItems([]);
		const ids = placeSyncedMedia(
			match([
				source('one', 0),
				source('two', -3),
				source('three', 0, { status: 'unmatched', confidence: 0 })
			]),
			45
		);
		expect(ids.map((id) => [at(id).mediaId, at(id).from])).toEqual([
			['two-file', 45],
			['one-file', 135]
		]);
		expect(at(ids[0]!).trackId).not.toBe(at(ids[1]!).trackId);
		commandHistory.undo();
		expect(timelineStore.items).toHaveLength(0);
	});
});

describe('nudgeSound', () => {
	it('shifts sound by milliseconds in both directions and back', () => {
		open([
			clip('camera'),
			clip('mic', { type: 'audio', trackId: 'A1', from: 90, sourceStart: 60, sourceEnd: 360 })
		]);
		// When the mic's second 2 is heard, in timeline milliseconds.
		const heard = () => ((at('mic').from - (at('mic').sourceStart! - 60)) / FPS) * 1000;
		expect(nudgeSound(['camera', 'mic'], 7)).toEqual(['mic']);
		expect(heard()).toBeCloseTo(3007, 6);
		nudgeSound(['mic'], -50);
		expect(heard()).toBeCloseTo(2957, 6);
		nudgeSound(['mic'], 43);
		expect(heard()).toBeCloseTo(3000, 6);
		expect(at('camera').from).toBe(0);
	});
});
