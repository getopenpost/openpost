import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { resolveEditorShortcuts } from '@openpost/editor-shared/settings';
import type { SyncMediaResult } from '../audio/sync/types.ts';
import { mediaPool } from '../media/pool.svelte.ts';
import { planMediaDeletion } from '../media/media-deletion.ts';
import { removePlannedMediaReferences } from '../media/media-deletion-action.ts';
import { createDefaultTracks } from '../project/defaults.ts';
import { cloneSubCompositionDocument } from '../project/project-clone.ts';
import type { TimelineItem } from '../project/types.ts';
import { nestSequence } from '../sequences/sequence-actions.ts';
import { sequenceStore } from '../sequences/sequence-store.svelte.ts';
import { transitionsStore } from '../timeline/actions/transitions-store.svelte.ts';
import { commandHistory } from '../timeline/commands/command-store.svelte.ts';
import { timelineStore as store } from '../timeline/stores/timeline-store.svelte.ts';
import { createMulticamCommands } from './multicam-commands.ts';
import { EditorCommandRegistry } from './registry.ts';

const sync = vi.fn<(mediaIds: string[]) => Promise<SyncMediaResult>>();

const registry = new EditorCommandRegistry(() => resolveEditorShortcuts({}));
registry.register(createMulticamCommands(sync));

function media(patch: Partial<MediaMetadata> & { id: string }): MediaMetadata {
	return {
		fileName: `${patch.id}.mp4`,
		storageType: 'handle',
		fileSize: 1,
		mimeType: 'video/mp4',
		duration: 60,
		width: 1920,
		height: 1080,
		fps: 30,
		codec: 'avc',
		bitrate: 0,
		hasAudio: true,
		tags: ['video'],
		...patch
	};
}

function reset(): void {
	sequenceStore.reset();
	store.__resetForTesting();
	transitionsStore.setAll([]);
	mediaPool.clear();
	commandHistory.clearHistory();
	sync.mockReset();
}

/*
 * The event, in seconds of the wide camera:
 *   wide   0 to 60, 30 fps
 *   close  5 to 45, 60 fps, portrait
 *   phone  -2 to 58, 25 fps
 *   sound  -4 to 96, a recorder without a picture
 */
beforeEach(() => {
	reset();
	sequenceStore.load(
		{ tracks: createDefaultTracks(), items: [] },
		{ width: 1920, height: 1080, fps: 30 }
	);
	mediaPool.loadAll([
		media({ id: 'wide' }),
		media({ id: 'close', fps: 60, duration: 40, width: 1080, height: 1920 }),
		media({ id: 'phone', fps: 25 }),
		media({
			id: 'sound',
			fileName: 'recorder.wav',
			mimeType: 'audio/wav',
			duration: 100,
			width: 0,
			height: 0,
			fps: 0,
			tags: ['audio']
		})
	]);
});
afterEach(reset);

const OFFSETS = [
	{ media_id: 'wide', offset_seconds: 0 },
	{ media_id: 'close', offset_seconds: 5 },
	{ media_id: 'phone', offset_seconds: -2 },
	{ media_id: 'sound', offset_seconds: -4 }
];

interface Reply {
	ok: boolean;
	code?: string;
	message?: string;
	item_id: string;
	group_id: string;
	pieces: Array<{ at: number; seconds: number; angle: number; item_id: string }>;
	fallbacks: Array<{ from: number; to: number; wanted: string; used: string }>;
	no_sound: unknown[];
	sound_fallbacks: Array<{ from: number; to: number; wanted: string; used: string }>;
	sound: string;
	changed?: boolean;
}
/** JSON as an agent sends it; the commands validate it. */
type Args = Readonly<Record<string, JsonValue>>;
type JsonValue = string | number | boolean | JsonValue[] | { [key: string]: JsonValue };

async function run(id: string, args: Args): Promise<Reply> {
	// SAFETY: each test asserts the fields it reads.
	return (await registry.invoke(id, args)) as Reply;
}
const create = (args: Args = {}) =>
	run('multicam.create', {
		mediaIds: ['wide', 'close', 'phone', 'sound'],
		names: ['Wide', 'Close', 'Phone'],
		offsets: OFFSETS,
		...args
	});

const byTime = (type: TimelineItem['type']) =>
	store.items.filter((item) => item.type === type).sort((a, b) => a.from - b.from);
const pictures = () => byTime('video');

/** The second of the event a clip shows at a frame, from the numbers in the comment above. */
const STARTS = new Map([
	['wide', 0],
	['close', 5],
	['phone', -2],
	['sound', -4]
]);
function eventTime(item: TimelineItem, frame: number): number {
	return (
		STARTS.get(item.mediaId!)! +
		item.sourceStart! / item.sourceFps! +
		((frame - item.from) / 30) * (item.speed ?? 1)
	);
}
/** The earliest picture is the phone at -2 s, which is where the group starts. */
const expectInSync = () => {
	for (const item of store.items)
		for (const frame of [item.from, item.from + item.durationInFrames - 1])
			expect(Math.abs(eventTime(item, frame) - (frame / 30 - 2))).toBeLessThanOrEqual(0.0201);
};

it('places the first angle with one continuous sound, and fills where it was off', async () => {
	const reply = await create();
	expect(reply).toMatchObject({ ok: true, sound: 'recorder', no_sound: [] });
	// Wide starts two seconds after the phone and stops with it still ahead of nobody.
	expect(pictures().map((item) => [item.mediaId, item.from, item.durationInFrames])).toEqual([
		['phone', 0, 60],
		['wide', 60, 1800]
	]);
	expect(reply.fallbacks).toEqual([{ from: 0, to: 2, wanted: 'Wide', used: 'Phone' }]);
	expect(byTime('audio').map((item) => [item.mediaId, item.from, item.durationInFrames])).toEqual([
		['sound', 0, 1860]
	]);
	expect(pictures().every((item) => item.audioDetached && item.compositionId === undefined)).toBe(
		true
	);
	expectInSync();
	expect(commandHistory.canUndo).toBe(true);
	commandHistory.undo();
	expect(store.items).toEqual([]);
	expect(sequenceStore.compositions).toEqual([]);
});

it('sets a whole list of cuts in one undo step, in sync at every cut', async () => {
	const { item_id: itemId } = await create();
	const before = JSON.stringify(store.items);
	const sound = JSON.stringify(byTime('audio'));
	const reply = await run('multicam.setAngles', {
		itemId,
		cuts: [
			{ at: 0, angle: 3 },
			{ at: 10, angle: 'Close' },
			{ at: 12.5, angle: 1 },
			{ at: 20, angle: 2 }
		]
	});
	// Close stops at second 45 of the event, which is 47 s into the group.
	expect(reply.pieces.map(({ at, seconds, angle }) => [at, seconds, angle])).toEqual([
		[0, 10, 3],
		[10, 2.5, 2],
		[12.5, 7.5, 1],
		[20, 27, 2],
		[47, 15, 1]
	]);
	expect(reply.fallbacks).toEqual([{ from: 47, to: 62, wanted: 'Close', used: 'Wide' }]);
	expectInSync();
	expect(JSON.stringify(byTime('audio'))).toBe(sound);
	const close = pictures()[1]!;
	expect(close).toMatchObject({ label: 'Close', sourceFps: 60, sourceStart: 180, speed: 1 });
	// Portrait video fits the height of the canvas.
	expect(close.transform).toMatchObject({ width: 608, height: 1080 });

	commandHistory.undo();
	expect(JSON.stringify(store.items)).toBe(before);

	// A second list replaces the first instead of adding to it.
	commandHistory.redo();
	const again = await run('multicam.setAngles', { itemId, cuts: [{ at: 0, angle: 3 }] });
	expect(again.pieces.map(({ at, angle }) => [at, angle])).toEqual([
		[0, 3],
		[60, 1]
	]);
	expectInSync();
});

it('reports every mistake in a list and changes nothing', async () => {
	const { item_id: itemId } = await create();
	const before = JSON.stringify(store.items);
	const reply = await run('multicam.setAngles', {
		itemId,
		cuts: [
			{ at: 1, angle: 'Drone' },
			{ at: 2, angle: 4 },
			{ at: 900, angle: 1 }
		]
	});
	expect(reply).toMatchObject({ ok: false, code: 'invalid-plan' });
	for (const part of ['cuts[0]', 'cuts[1]', 'cuts[2]']) expect(reply.message).toContain(part);
	expect(JSON.stringify(store.items)).toBe(before);
});

it('cuts live at the playhead, one undo step per cut, and never cuts to a camera that is off', async () => {
	await create();
	const cutAt = async (frame: number, angle: number) => {
		store._setCurrentFrame(frame);
		return run('multicam.switch', { angle });
	};
	await cutAt(300, 2);
	await cutAt(450, 3);
	const shots = () => pictures().map((item) => [item.mediaId, item.from]);
	expect(shots()).toEqual([
		['phone', 0],
		['wide', 60],
		['close', 300],
		['phone', 450],
		['wide', 1800]
	]);
	expectInSync();
	expect(await cutAt(460, 3)).toMatchObject({ ok: true, changed: false });
	expect(await cutAt(90, 2)).toMatchObject({ ok: false, code: 'not-recording' });
	commandHistory.undo();
	expect(shots()).toEqual([
		['phone', 0],
		['wide', 60],
		['close', 300],
		['wide', 1410]
	]);
	commandHistory.undo();
	expect(shots()).toEqual([
		['phone', 0],
		['wide', 60]
	]);
});

it('changes a piece without a new cut', async () => {
	const { item_id: itemId } = await create();
	await run('multicam.setAngles', {
		itemId,
		cuts: [
			{ at: 0, angle: 3 },
			{ at: 10, angle: 1 },
			{ at: 20, angle: 3 }
		]
	});
	const count = pictures().length;
	const middle = pictures()[1]!;
	await run('multicam.switch', { itemId: middle.id, angle: 2 });
	expect(pictures()).toHaveLength(count);
	expect(pictures()[1]).toMatchObject({ id: middle.id, mediaId: 'close', from: 300 });
	expectInSync();
});

it('keeps a clip in sync after it was trimmed, moved and sped up', async () => {
	await create({ place: false });
	const [composition] = sequenceStore.compositions;
	nestSequence(composition!.id, 0);
	const wide = pictures()[1]!;
	expect(wide.mediaId).toBe('wide');
	// Seconds 10 to 30 of the wide camera, twice as fast, somewhere else entirely.
	store._updateItems([
		{
			id: wide.id,
			patch: { from: 4000, durationInFrames: 300, sourceStart: 300, sourceEnd: 900, speed: 2 }
		}
	]);
	await run('multicam.switch', { itemId: wide.id, angle: 2 });
	expect(store.itemById.get(wide.id)).toMatchObject({
		mediaId: 'close',
		speed: 2,
		// Ten seconds into the event is five seconds into the close camera.
		sourceStart: 300,
		sourceEnd: 1500
	});
});

it('changes the sound without touching the picture', async () => {
	const { item_id: itemId } = await create();
	const before = JSON.stringify(pictures());
	const reply = await run('multicam.setSound', { itemId, sound: 'Wide' });
	expect(reply.sound).toBe('Wide');
	expect(JSON.stringify(pictures())).toBe(before);
	// The recorder keeps playing for the two seconds before the wide camera started.
	expect(byTime('audio').map((item) => [item.mediaId, item.from])).toEqual([
		['sound', 0],
		['wide', 60]
	]);
	expectInSync();
});

it('corrects a drifting clock in a long take but not in a short shot', async () => {
	mediaPool.loadAll([
		media({ id: 'a', duration: 3600 }),
		media({ id: 'b', duration: 3600, hasAudio: false })
	]);
	const { item_id: itemId } = await run('multicam.create', {
		mediaIds: ['a', 'b'],
		offsets: [
			{ media_id: 'a', offset_seconds: 0 },
			{ media_id: 'b', offset_seconds: 0, drift_ppm: 100 }
		]
	});
	const cuts = [
		{ at: 1800, angle: 2 },
		{ at: 1805, angle: 1 }
	];
	await run('multicam.setAngles', { itemId, cuts });
	const short = pictures()[1]!;
	expect(short.speed).toBe(1);
	// After 1800 s a clock 100 ppm slow is 0.18 s behind: 5 frames.
	expect(short.sourceStart).toBe(53_995);
	await run('multicam.setAngles', { itemId, cuts: [{ at: 0, angle: 2 }] });
	expect(pictures()[0]!.speed).toBeCloseTo(1 / 1.0001, 8);
});

it('is never silent while any recording has sound', async () => {
	// Close starts 7 s into the group and stops at 47 s. The recorder ran the whole time.
	const { item_id: itemId, ...reply } = await create({ sound: 'close' });
	const heard = () =>
		byTime('audio').map((item) => [item.mediaId, item.from, item.from + item.durationInFrames]);
	expect(heard()).toEqual([
		['sound', 0, 210],
		['close', 210, 1410],
		['sound', 1410, 1860]
	]);
	expect(reply.no_sound).toEqual([]);
	expect(reply.sound_fallbacks).toEqual([
		{ from: 0, to: 7, wanted: 'Close', used: 'recorder' },
		{ from: 47, to: 62, wanted: 'Close', used: 'recorder' }
	]);
	expectInSync();
	// A sound that covers everything becomes one clip again.
	await run('multicam.setSound', { itemId, sound: 'recorder' });
	expect(heard()).toEqual([['sound', 0, 1860]]);
	expectInSync();
});

it('replaces timeline clips and uses only the trimmed parts', async () => {
	sync.mockResolvedValue({
		referenceMediaId: 'wide',
		sources: [
			{ mediaId: 'wide', offsetSeconds: 0, driftPpm: 0, confidence: 0.8, status: 'matched' },
			{ mediaId: 'close', offsetSeconds: 5, driftPpm: 0, confidence: 0.4, status: 'unsure' }
		]
	});
	const clip = (id: string, mediaId: string, patch: Partial<TimelineItem>): TimelineItem => ({
		id,
		mediaId,
		type: 'video',
		trackId: 'track-video-main',
		label: id,
		from: 90,
		durationInFrames: 300,
		sourceFps: 30,
		sourceStart: 300,
		sourceEnd: 600,
		...patch
	});
	store._setItems([
		clip('one', 'wide', {}),
		clip('two', 'close', { from: 600, sourceFps: 60, sourceStart: 300, sourceEnd: 900 })
	]);
	const reply = await run('multicam.create', { itemIds: ['one', 'two'] });
	expect(reply).toMatchObject({ ok: true, unsure: ['close.mp4'], sound: 'Camera 1' });
	expect(sync).toHaveBeenCalledWith(['wide', 'close']);
	// Both parts show seconds 10 to 20 of the event.
	expect(store.items.map((item) => [item.type, item.from, item.durationInFrames])).toEqual([
		['video', 90, 300],
		['audio', 90, 300]
	]);
	commandHistory.undo();
	expect(store.items.map((item) => item.id)).toEqual(['one', 'two']);
});

it('drops the tracks it empties in the same undo step, never one that was empty before', async () => {
	const track = (id: string, kind: 'video' | 'audio', order: number) => ({
		...createDefaultTracks()[0]!,
		id,
		kind,
		order
	});
	const clip = (id: string, trackId: string, type: 'video' | 'audio'): TimelineItem => ({
		id: `clip-${id}`,
		mediaId: id,
		trackId,
		type,
		label: id,
		from: 0,
		durationInFrames: 900
	});
	const tracks = [
		track('spare', 'video', 0),
		track('v2', 'video', 1),
		track('v1', 'video', 2),
		track('a1', 'audio', 3),
		track('a2', 'audio', 4)
	];
	store._setTracks(tracks);
	store._setItems([
		clip('close', 'v2', 'video'),
		clip('wide', 'v1', 'video'),
		clip('sound', 'a2', 'audio')
	]);

	await create({
		mediaIds: undefined,
		names: undefined,
		itemIds: ['clip-wide', 'clip-close', 'clip-sound'],
		offsets: OFFSETS.filter(({ media_id }) => media_id !== 'phone')
	});

	expect(pictures().every((item) => item.trackId === 'v1')).toBe(true);
	expect(store.tracks.map(({ id }) => id)).toEqual(['spare', 'v1', 'a1']);
	commandHistory.undo();
	expect(store.tracks.map(({ id }) => id)).toEqual(tracks.map(({ id }) => id));
	expect(store.items).toHaveLength(3);
});

it('names the files without a matching sound and changes nothing', async () => {
	sync.mockResolvedValue({
		referenceMediaId: 'wide',
		sources: [
			{ mediaId: 'wide', offsetSeconds: 0, driftPpm: 0, confidence: 1, status: 'matched' },
			{ mediaId: 'phone', offsetSeconds: 0, driftPpm: 0, confidence: 0, status: 'unmatched' }
		]
	});
	const reply = await run('multicam.create', { mediaIds: ['wide', 'phone'] });
	expect(reply).toMatchObject({ ok: false, code: 'no-shared-sound' });
	expect(reply.message).toContain('phone.mp4');
	expect(sequenceStore.compositions).toEqual([]);
});

it('makes two angles from a file listed twice', async () => {
	const reply = await run('multicam.create', {
		mediaIds: ['wide', 'wide', 'phone'],
		offsets: OFFSETS
	});
	const { pieces } = await run('multicam.setAngles', {
		itemId: reply.item_id,
		cuts: [
			{ at: 5, angle: 1 },
			{ at: 6, angle: 2 }
		]
	});
	expect(pieces.map(({ angle }) => angle)).toEqual([3, 1, 2]);
});

it('moves shots and sound to another recording when a file is deleted', async () => {
	const { item_id: itemId } = await create({ sound: 'close' });
	await run('multicam.setAngles', {
		itemId,
		cuts: [
			{ at: 10, angle: 2 },
			{ at: 20, angle: 1 }
		]
	});
	removePlannedMediaReferences(planMediaDeletion(sequenceStore.projectTimeline(), ['close']));
	expect(store.items.some((item) => item.mediaId === 'close')).toBe(false);
	const shots = pictures();
	expect(shots[0]!.from).toBe(0);
	for (const [index, shot] of shots.entries())
		expect(shot.from + shot.durationInFrames).toBe(shots[index + 1]?.from ?? 1860);
	expect(byTime('audio').length).toBeGreaterThan(0);
	expectInSync();
	expect(sequenceStore.compositions[0]!.multicam!.angles.map(({ name }) => name)).toEqual([
		'Wide',
		'Phone',
		'recorder'
	]);
});

it('separates into ordinary clips and survives a copy to another project', async () => {
	const { item_id: itemId } = await create();
	const copy = cloneSubCompositionDocument(sequenceStore.compositions[0]!);
	expect(copy.multicam!.angles.map(({ trackId }) => trackId)).toEqual(
		copy.tracks.map(({ id }) => id)
	);
	const before = store.items.map(({ multicam: _tag, ...item }) => JSON.stringify(item));
	await run('multicam.flatten', { itemId });
	expect(store.items.map(({ multicam: _tag, ...item }) => JSON.stringify(item))).toEqual(before);
	expect(await run('multicam.switch', { itemId, angle: 2 })).toMatchObject({ code: 'no-group' });
});

it('takes turns between the cameras that are recording', async () => {
	const { item_id: itemId } = await create();
	const reply = await run('multicam.autoSwitch', { itemId, mode: 'interval', minSeconds: 20 });
	// Close records from 7 s to 47 s of the group.
	expect(reply.pieces.map(({ at, angle }) => [at, angle])).toEqual([
		[0, 3],
		[20, 1],
		[40, 2],
		[47, 1]
	]);
	expectInSync();
});
