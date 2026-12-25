import { beforeEach, describe, expect, it } from 'vitest';
import { layeredTestTracks } from '../layered-tracks.fixture';
import type { TimelineItem } from '#lib/video-editor/project/types.ts';
import { commandHistory } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import {
	deleteClips,
	duplicateClips,
	moveClip,
	setClipFades,
	setClipGain,
	setClipSpeed,
	splitClips,
	transformItem,
	trimClip
} from './clip-edits';

function clip(overrides: Partial<TimelineItem>): TimelineItem {
	return {
		id: 'clip',
		trackId: 'track-video-main',
		from: 0,
		durationInFrames: 60,
		label: 'Clip',
		type: 'video',
		mediaId: 'media',
		sourceStart: 0,
		sourceEnd: 60,
		sourceDuration: 300,
		sourceFps: 30,
		...overrides
	};
}

function linkedPair(): void {
	timelineStore._setItems([
		clip({ id: 'video', linkedGroupId: 'pair' }),
		clip({
			id: 'audio',
			type: 'audio',
			trackId: 'track-audio',
			linkedGroupId: 'pair'
		})
	]);
}

function lockTrack(trackId: string): void {
	timelineStore._setTracks(
		timelineStore.tracks.map((track) => (track.id === trackId ? { ...track, locked: true } : track))
	);
}

beforeEach(() => {
	timelineStore.__resetForTesting();
	timelineStore._setTracks(layeredTestTracks());
	commandHistory.clearHistory();
});

describe('splitClips', () => {
	it('splits the listed clips and their linked companions at the frame', () => {
		linkedPair();
		const result = splitClips({
			itemIds: ['video'],
			frame: 20,
			includeLinked: true
		});
		expect(result).toMatchObject({ ok: true, left: ['video', 'audio'] });
		expect(timelineStore.items).toHaveLength(4);
		expect(timelineStore.itemById.get('audio')?.durationInFrames).toBe(20);
	});

	it('splits every clip under the frame when nothing is listed', () => {
		timelineStore._setItems([
			clip({ id: 'a' }),
			clip({ id: 'b', trackId: 'track-video-overlay' }),
			clip({ id: 'later', from: 100 })
		]);
		const result = splitClips({ itemIds: [], frame: 30, includeLinked: false });
		expect(result.ok && result.left.toSorted()).toEqual(['a', 'b']);
	});

	it('reports a frame outside a clip without splitting anything', () => {
		timelineStore._setItems([clip({ id: 'a' })]);
		expect(splitClips({ itemIds: ['a'], frame: 90, includeLinked: false })).toEqual({
			ok: false,
			code: 'nothing-split'
		});
		expect(timelineStore.items).toHaveLength(1);
	});

	it('in exact mode rejects a linked companion that does not contain the frame', () => {
		timelineStore._setItems([
			clip({ id: 'video', linkedGroupId: 'pair' }),
			clip({
				id: 'audio',
				type: 'audio',
				trackId: 'track-audio',
				linkedGroupId: 'pair',
				durationInFrames: 10
			})
		]);
		expect(
			splitClips({
				itemIds: ['video'],
				frame: 20,
				includeLinked: true,
				exact: true
			})
		).toEqual({ ok: false, code: 'outside-linked', itemId: 'audio' });
		expect(timelineStore.items).toHaveLength(2);
	});

	it('in exact mode names a locked companion', () => {
		linkedPair();
		lockTrack('track-audio');
		expect(
			splitClips({
				itemIds: ['video'],
				frame: 20,
				includeLinked: true,
				exact: true
			})
		).toEqual({ ok: false, code: 'locked', itemId: 'audio' });
	});
});

describe('deleteClips', () => {
	it('ripple delete closes the gap and reports the shifted clips', () => {
		timelineStore._setItems([clip({ id: 'first' }), clip({ id: 'second', from: 60 })]);
		const result = deleteClips({
			itemIds: ['first'],
			ripple: true,
			includeLinked: false
		});
		expect(result).toEqual({
			ok: true,
			removed: ['first'],
			shifted: ['second'],
			syncLockCuts: []
		});
		expect(timelineStore.itemById.get('second')?.from).toBe(0);
	});

	it('ripple delete reports what it cut from clips on sync-locked tracks', () => {
		timelineStore._setItems([
			clip({ id: 'first', trackId: 'track-video-overlay', from: 30, durationInFrames: 18 }),
			clip({
				id: 'music',
				type: 'audio',
				trackId: 'track-audio',
				label: 'music-120bpm.wav',
				durationInFrames: 300,
				sourceEnd: 300
			})
		]);
		const result = deleteClips({ itemIds: ['first'], ripple: true, includeLinked: false });

		expect(result).toMatchObject({
			ok: true,
			syncLockCuts: [{ itemId: 'music', label: 'music-120bpm.wav', frames: 18 }]
		});
		const music = timelineStore.items.filter((item) => item.trackId === 'track-audio');
		expect(music.reduce((sum, item) => sum + item.durationInFrames, 0)).toBe(282);
	});

	it('lift delete keeps later clips in place', () => {
		timelineStore._setItems([clip({ id: 'first' }), clip({ id: 'second', from: 60 })]);
		expect(deleteClips({ itemIds: ['first'], ripple: false, includeLinked: false })).toEqual({
			ok: true,
			removed: ['first'],
			shifted: [],
			syncLockCuts: []
		});
		expect(timelineStore.itemById.get('second')?.from).toBe(60);
	});

	it('removes nothing on a locked track', () => {
		timelineStore._setItems([clip({ id: 'first' })]);
		lockTrack('track-video-main');
		expect(deleteClips({ itemIds: ['first'], ripple: false, includeLinked: false })).toEqual({
			ok: false,
			code: 'nothing-removed'
		});
	});
});

describe('moveClip', () => {
	it('moves linked companions by the same offset', () => {
		linkedPair();
		expect(moveClip({ itemId: 'video', frame: 45, trackId: 'track-video-overlay' })).toEqual({
			ok: true,
			moved: ['video', 'audio']
		});
		expect(timelineStore.itemById.get('video')).toMatchObject({
			from: 45,
			trackId: 'track-video-overlay'
		});
		expect(timelineStore.itemById.get('audio')).toMatchObject({
			from: 45,
			trackId: 'track-audio'
		});
	});

	it('rejects an occupied destination', () => {
		timelineStore._setItems([clip({ id: 'a' }), clip({ id: 'b', from: 100 })]);
		expect(moveClip({ itemId: 'a', frame: 120, trackId: 'track-video-main' })).toEqual({
			ok: false,
			code: 'occupied'
		});
		expect(timelineStore.itemById.get('a')?.from).toBe(0);
	});

	it('rejects a video clip on an audio track', () => {
		timelineStore._setItems([clip({ id: 'a' })]);
		expect(moveClip({ itemId: 'a', frame: 0, trackId: 'track-audio' })).toEqual({
			ok: false,
			code: 'track-incompatible'
		});
	});

	it('rejects a locked destination track', () => {
		timelineStore._setItems([clip({ id: 'a' })]);
		lockTrack('track-video-overlay');
		expect(moveClip({ itemId: 'a', frame: 0, trackId: 'track-video-overlay' })).toEqual({
			ok: false,
			code: 'track-unavailable'
		});
	});
});

describe('single-clip edits', () => {
	it('trims a clip edge to a frame', () => {
		timelineStore._setItems([clip({ id: 'a' })]);
		expect(trimClip({ itemId: 'a', edge: 'end', frame: 40 })).toEqual({
			ok: true,
			trimmed: ['a']
		});
		expect(timelineStore.itemById.get('a')?.durationInFrames).toBe(40);
	});

	it('duplicates a clip after itself', () => {
		timelineStore._setItems([clip({ id: 'a' })]);
		const result = duplicateClips({
			itemIds: ['a'],
			includeLinked: false,
			placement: 'after'
		});
		expect(result.ok && result.created).toHaveLength(1);
		const copy = result.ok ? timelineStore.itemById.get(result.created[0]!) : undefined;
		expect(copy?.from).toBe(60);
	});

	it('changes speed only on media clips', () => {
		timelineStore._setItems([
			clip({ id: 'video' }),
			{
				id: 'title',
				type: 'text',
				text: 'Hi',
				label: 'Hi',
				trackId: 'track-video-overlay',
				from: 0,
				durationInFrames: 30
			}
		]);
		expect(setClipSpeed({ itemId: 'title', rate: 2 })).toMatchObject({
			ok: false,
			code: 'unsupported'
		});
		expect(setClipSpeed({ itemId: 'video', rate: 2 })).toMatchObject({
			ok: true,
			changed: ['video'],
			clips: [expect.objectContaining({ itemId: 'video', from: 0, durationInFrames: 30, speed: 2 })]
		});
		expect(timelineStore.itemById.get('video')?.durationInFrames).toBe(30);
	});

	it('transforms only the listed fields of a visual item', () => {
		timelineStore._setItems([clip({ id: 'a', transform: { x: 1, y: 2, opacity: 1 } })]);
		expect(transformItem({ itemId: 'a', frame: 0, transform: {} })).toEqual({
			ok: false,
			code: 'empty'
		});
		expect(transformItem({ itemId: 'a', frame: 0, transform: { x: 50 } })).toEqual({
			ok: true,
			changed: ['a']
		});
		expect(timelineStore.itemById.get('a')?.transform).toMatchObject({
			x: 50,
			y: 2
		});
	});

	it('sets gain only on clips with audio', () => {
		timelineStore._setItems([
			clip({ id: 'video' }),
			{
				id: 'title',
				type: 'text',
				text: 'Hi',
				label: 'Hi',
				trackId: 'track-video-overlay',
				from: 0,
				durationInFrames: 30
			}
		]);
		expect(setClipGain({ itemId: 'title', gain: 0.5 })).toEqual({
			ok: false,
			code: 'no-audio'
		});
		expect(setClipGain({ itemId: 'video', gain: 0.5 })).toEqual({
			ok: true,
			changed: ['video']
		});
	});

	it('rejects fades longer than the clip', () => {
		timelineStore._setItems([clip({ id: 'a' })]);
		expect(
			setClipFades({
				itemId: 'a',
				kind: 'visual',
				fadeInSeconds: 1.5,
				fadeOutSeconds: 1
			})
		).toEqual({ ok: false, code: 'too-long' });
		expect(
			setClipFades({
				itemId: 'a',
				kind: 'visual',
				fadeInSeconds: 0.5,
				fadeOutSeconds: 0.5
			})
		).toEqual({ ok: true, changed: ['a'] });
		expect(timelineStore.itemById.get('a')).toMatchObject({
			fadeIn: 0.5,
			fadeOut: 0.5
		});
	});
});
