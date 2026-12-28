import { expect, it } from 'vitest';
import type { TimelineItem, TimelineTrack } from '../project/types';
import { anchorTo, areaFromPoints, footageAt, pictureLayersAt, placeOfNote } from './notes';

const FPS = 30;

function track(id: string, order: number, extra: Partial<TimelineTrack> = {}): TimelineTrack {
	return {
		id,
		name: id,
		kind: 'video',
		height: 60,
		order,
		visible: true,
		locked: false,
		muted: false,
		solo: false,
		...extra
	};
}

/** Seconds 10 to 20 of a 25 fps recording, at the start of the timeline. */
function footage(extra: Partial<TimelineItem> = {}): TimelineItem {
	return {
		id: 'talk',
		trackId: 'V1',
		type: 'video',
		label: 'talk.mp4',
		mediaId: 'talk-file',
		from: 0,
		durationInFrames: 300,
		sourceFps: 25,
		sourceStart: 250,
		sourceEnd: 500,
		sourceDuration: 5000,
		...extra
	};
}

function noteOn(item: TimelineItem, frame: number) {
	return { frame, anchor: anchorTo(item, frame, FPS) };
}

it('follows its words when an earlier cut moves the clip', () => {
	// Frame 90 is 3 s into the clip, second 13 of the recording.
	const note = noteOn(footage(), 90);
	expect(note.anchor.sourceSeconds).toBeCloseTo(13, 1);
	// Seconds 10 to 12 were cut from the front, so the moment now plays 1 s in.
	const shortened = footage({ sourceStart: 300, durationInFrames: 240 });
	expect(placeOfNote(note, [shortened], FPS)).toEqual({ frame: 30, present: true });
});

it('follows its words into the later half of a split, which has a new id', () => {
	const note = noteOn(footage(), 200);
	const left = footage({ durationInFrames: 150, sourceEnd: 375 });
	const right = footage({
		id: 'talk-2',
		from: 400,
		durationInFrames: 150,
		sourceStart: 375
	});
	expect(placeOfNote(note, [left, right], FPS)).toEqual({ frame: 450, present: true });
});

it('stays with the shot it was left on when that shot was cut out of a longer one', () => {
	// Left on the first frame of the later half, exactly where the split was.
	const note = noteOn(footage(), 150);
	const left = footage({ durationInFrames: 150, sourceEnd: 375 });
	const right = footage({ id: 'talk-2', from: 600, durationInFrames: 150, sourceStart: 375 });
	expect(placeOfNote(note, [left, right], FPS)).toEqual({ frame: 600, present: true });
});

it('says when the moment was cut out', () => {
	const note = noteOn(footage(), 200);
	const left = footage({ durationInFrames: 150, sourceEnd: 375 });
	expect(placeOfNote(note, [left], FPS)).toEqual({ frame: 200, present: false });
	expect(placeOfNote(note, [], FPS)).toEqual({ frame: 200, present: false });
});

it('stays on a graphic that moves, gets shorter, or is swapped from a still to a video', () => {
	const still: TimelineItem = {
		id: 'chart',
		trackId: 'V2',
		type: 'image',
		label: 'chart.png',
		mediaId: 'chart-still',
		from: 60,
		durationInFrames: 90
	};
	const note = noteOn(still, 100);
	expect(placeOfNote(note, [{ ...still, from: 600 }], FPS)).toEqual({ frame: 640, present: true });
	const animated = footage({
		...still,
		type: 'video',
		mediaId: 'chart-video',
		durationInFrames: 20,
		sourceStart: 0
	});
	expect(placeOfNote(note, [animated], FPS)).toEqual({ frame: 79, present: true });
});

it('keeps a note on slowed footage at the same word', () => {
	const half = footage({ speed: 0.5, durationInFrames: 600 });
	const note = noteOn(half, 180);
	expect(note.anchor.sourceSeconds).toBeCloseTo(13, 1);
	expect(placeOfNote(note, [footage()], FPS)).toEqual({ frame: 90, present: true });
});

it('puts a plain note on the footage and lists shown layers top first', () => {
	const tracks = [track('V3', 0, { visible: false }), track('V2', 1), track('V1', 2)];
	const title: TimelineItem = { ...footage(), id: 'title', trackId: 'V2', type: 'text' };
	const hidden: TimelineItem = { ...title, id: 'hidden', trackId: 'V3' };
	const mask: TimelineItem = { ...title, id: 'mask', type: 'shape', isMask: true };
	const items = [footage(), hidden, mask, title];
	expect(pictureLayersAt(items, tracks, 10).map((item) => item.id)).toEqual(['title', 'talk']);
	expect(footageAt(items, tracks, 10)?.id).toBe('talk');
});

it('passes over layers nobody sees: switched off clips and tracks of a hidden group', () => {
	const tracks = [
		track('group', 0, { isGroup: true, visible: false }),
		track('V3', 1, { parentTrackId: 'group' }),
		track('V2', 2),
		track('V1', 3)
	];
	const grouped: TimelineItem = { ...footage(), id: 'grouped', trackId: 'V3', type: 'text' };
	const off: TimelineItem = { ...grouped, id: 'off', trackId: 'V2', disabled: true };
	const items = [footage(), off, grouped];
	expect(pictureLayersAt(items, tracks, 10).map((item) => item.id)).toEqual(['talk']);
	const sound = footage({ id: 'sound', trackId: 'A1', type: 'audio' });
	expect(footageAt([{ ...sound, id: 'silent', disabled: true }, sound], tracks, 10)?.id).toBe(
		'sound'
	);
});

it('turns a drag in any direction into a box, and a click into a spot', () => {
	expect(areaFromPoints({ x: 0.8, y: 0.9 }, { x: 0.5, y: 1.4 })).toEqual({
		x: 0.5,
		y: 0.9,
		width: 0.3,
		height: 0.1
	});
	expect(areaFromPoints({ x: 0.5, y: 0.25 }, { x: 0.505, y: 0.252 })).toEqual({ x: 0.5, y: 0.25 });
});
