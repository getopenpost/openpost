import { describe, expect, it } from 'vitest';
import type { SubComposition, TimelineItem, TimelineTrack } from '../project/types';
import { resolveAnimatedItemAt } from './animated-properties';
import { insertTime, type InsertTimeInput } from './insert-time';

const FPS = 30;
const track = (id: string, order: number, over: Partial<TimelineTrack> = {}): TimelineTrack => ({
	id,
	name: id,
	kind: id.startsWith('A') ? 'audio' : 'video',
	height: 60,
	locked: false,
	visible: true,
	muted: false,
	solo: false,
	order,
	...over
});
const tracks = [track('V2', 0), track('V1', 1), track('A1', 2), track('A2', 3)];

/** Seconds of the timeline and of the source, the way someone would describe the clip. */
function clip(
	id: string,
	trackId: string,
	[from, to]: [number, number],
	over: Partial<TimelineItem> & { source?: [number, number] } = {}
): TimelineItem {
	const { source, ...rest } = over;
	return {
		id,
		trackId,
		label: id,
		type: 'video',
		from: from * FPS,
		durationInFrames: (to - from) * FPS,
		...(source && {
			mediaId: 'talk',
			sourceStart: source[0] * FPS,
			sourceEnd: source[1] * FPS,
			sourceDuration: 100 * FPS,
			sourceFps: FPS
		}),
		...rest
	};
}

/** The talk is quiet between 10 and 13 s and between 40 and 45 s. */
const QUIET = [
	{ start: 10, end: 13 },
	{ start: 40, end: 45 }
];

function run(
	items: TimelineItem[],
	pauses: { at: number; seconds: number }[],
	over: Partial<InsertTimeInput> = {}
) {
	const result = insertTime({
		items,
		tracks,
		transitions: [],
		markers: [],
		compositions: [],
		fps: FPS,
		pauses: pauses.map(({ at, seconds }) => ({ frame: at * FPS, frames: seconds * FPS })),
		quiet: (mediaId) => (mediaId === 'talk' ? QUIET : undefined),
		...over
	});
	return {
		...result,
		/** `[from, to, source from, source to]` in seconds, in timeline order. */
		on: (trackId: string) =>
			result.items
				.filter((item) => item.trackId === trackId)
				.toSorted((left, right) => left.from - right.from)
				.map((item) => [
					item.from / FPS,
					(item.from + item.durationInFrames) / FPS,
					...(item.sourceStart === undefined ? [] : [item.sourceStart / FPS, item.sourceEnd! / FPS])
				])
	};
}

describe('insertTime', () => {
	it('gives back the quiet a cut removed, from both sides of it', () => {
		// Words stop at 10 s and start again at 13 s of the recording; the cut dropped the rest.
		const cut = [
			clip('a', 'V1', [0, 10], { source: [0, 10] }),
			clip('b', 'V1', [10, 20], { source: [13, 23] })
		];
		const added = run(cut, [{ at: 10, seconds: 2 }]);
		expect(added.on('V1')).toEqual([
			[0, 12, 0, 12],
			[12, 22, 13, 23]
		]);
		expect(added.pauses).toEqual([
			{ frame: 300, frames: 60, recording: 'continues', carried: [], slowed: [] }
		]);
	});

	it('shows another quiet moment where words follow directly', () => {
		const added = run([clip('a', 'V1', [0, 30], { source: [50, 80] })], [{ at: 20, seconds: 1 }]);
		// 1 s from the middle of the nearest quiet moment, 40 to 45 s.
		expect(added.on('V1')).toEqual([
			[0, 20, 50, 70],
			[20, 21, 42, 43],
			[21, 31, 70, 80]
		]);
		expect(added.pauses[0]!.recording).toBe('quiet moment');
	});

	it('never repeats or drops a word of a recording without quiet moments', () => {
		const added = run([clip('a', 'V1', [0, 30], { source: [50, 80] })], [{ at: 20, seconds: 1 }], {
			quiet: () => []
		});
		const pieces = added.items.toSorted((left, right) => left.from - right.from);
		expect(added.on('V1')[0]).toEqual([0, 20, 50, 70]);
		expect(added.on('V1')[2]).toEqual([21, 31, 70, 80]);
		expect(pieces[1]).toMatchObject({ audioDetached: true, from: 600, durationInFrames: 30 });
		expect(added.pauses[0]!.recording).toBe('slows down');
	});

	it('keeps the picture and the separate sound of one recording together', () => {
		const added = run(
			[
				clip('camera', 'V1', [0, 30], {
					source: [52, 82],
					mediaId: 'camera',
					linkedGroupId: 'g',
					audioDetached: true
				}),
				clip('voice', 'A1', [0, 30], { source: [50, 80], type: 'audio', linkedGroupId: 'g' })
			],
			[{ at: 20, seconds: 1 }]
		);
		expect(added.on('A1')[1]).toEqual([20, 21, 42, 43]);
		// The camera started 2 s before the sound, so the same moment is 2 s later in its file.
		expect(added.on('V1')[1]).toEqual([20, 21, 44, 45]);
	});

	it('keeps music playing as one clip, as far as its file goes', () => {
		const music = (sourceDuration: number) =>
			clip('music', 'A2', [0, 30], {
				source: [0, 30],
				mediaId: 'song',
				type: 'audio',
				sourceDuration: sourceDuration * FPS
			});
		const talk = clip('a', 'V1', [0, 30], { source: [50, 80] });
		expect(run([talk, music(60)], [{ at: 20, seconds: 2 }]).on('A2')).toEqual([[0, 32, 0, 32]]);
		expect(run([talk, music(31)], [{ at: 20, seconds: 2 }]).on('A2')).toEqual([[0, 31, 0, 31]]);
	});

	it('keeps a graphic on screen and moves its exit later', () => {
		const graphic = clip('title', 'V2', [15, 25], {
			type: 'text',
			keyframes: {
				opacity: { frames: [0, 15, 285, 300], values: [0, 1, 1, 0] }
			}
		});
		const added = run([graphic], [{ at: 20, seconds: 2 }]);
		const [title] = added.items;
		expect(added.on('V2')).toEqual([[15, 27]]);
		const opacity = (seconds: number) =>
			resolveAnimatedItemAt(title!, seconds * FPS).transform?.opacity;
		expect([15.5, 21, 26.5].map(opacity)).toEqual([1, 1, 1]);
		expect(opacity(26.75)).toBeCloseTo(0.5);
		expect(added.pauses[0]!.carried).toEqual(['title']);
	});

	it('lets an entrance finish and holds before an exit, never halfway', () => {
		const graphic = clip('title', 'V2', [10, 20], {
			type: 'text',
			keyframes: {
				opacity: { frames: [0, 30, 270, 300], values: [0, 1, 1, 0] }
			}
		});
		const at = (pause: number, seconds: number) =>
			resolveAnimatedItemAt(run([graphic], [{ at: pause, seconds: 3 }]).items[0]!, seconds * FPS)
				.transform?.opacity;
		expect(at(10.5, 11)).toBe(1);
		expect(at(10.5, 13)).toBe(1);
		expect(at(19.5, 19.5)).toBe(1);
		expect(at(19.5, 22)).toBe(1);
		expect(at(19.5, 22.5)).toBeCloseTo(0.5);
	});

	it('holds a move between two others at its corner', () => {
		const dot = clip('dot', 'V2', [0, 10], {
			type: 'shape',
			keyframes: { x: { frames: [0, 60, 120], values: [0, 100, 200], ids: ['a', 'b', 'c'] } }
		});
		const [longer] = run([dot], [{ at: 2, seconds: 1 }]).items;
		const x = (seconds: number) => resolveAnimatedItemAt(longer!, seconds * FPS).transform?.x;
		expect([1, 2, 2.5, 3, 4, 5].map(x)).toEqual([50, 100, 100, 100, 150, 200]);
		expect(new Set(longer!.keyframes!.x!.ids).size).toBe(4);
	});

	it('makes room inside a template instead of freezing it', () => {
		const diagram: SubComposition = {
			id: 'diagram',
			name: 'Diagram',
			fps: FPS,
			width: 1920,
			height: 1080,
			durationInFrames: 10 * FPS,
			tracks: [track('T1', 0), track('T2', 1)],
			transitions: [],
			items: [
				clip('box', 'T1', [0, 10], { type: 'shape' }),
				clip('arrow', 'T2', [6, 10], { type: 'shape' })
			]
		};
		const placed = clip('block', 'V2', [10, 20], {
			type: 'composition',
			compositionId: 'diagram',
			sourceStart: 0,
			sourceEnd: 300,
			sourceDuration: 300,
			speed: 1
		});
		const added = run(
			[placed],
			[
				{ at: 12, seconds: 1 },
				{ at: 18, seconds: 2 }
			],
			{ compositions: [diagram] }
		);
		expect(added.on('V2')).toEqual([[10, 23, 0, 13]]);
		// One longer copy holds both pauses, and the original is untouched.
		expect(added.compositions).toHaveLength(1);
		const [copy] = added.compositions;
		expect(added.items[0]!.compositionId).toBe(copy!.id);
		expect(copy!.id).not.toBe('diagram');
		expect(copy!.durationInFrames).toBe(13 * FPS);
		expect(copy!.items.map((item) => [item.from / FPS, item.durationInFrames / FPS])).toEqual([
			[0, 13],
			[7, 6]
		]);
		expect(diagram.durationInFrames).toBe(300);
	});

	it('keeps a graphic up when the next one starts after the pause', () => {
		const added = run(
			[
				clip('first', 'V2', [0, 10], { type: 'image' }),
				clip('second', 'V2', [10, 20], { type: 'image' }),
				clip('early', 'A2', [0, 10], { type: 'image' })
			],
			[{ at: 10, seconds: 2 }]
		);
		expect(added.on('V2')).toEqual([
			[0, 12],
			[12, 22]
		]);
		expect(added.on('A2')).toEqual([[0, 10]]);
	});

	it('plays silent footage slower and has it back in time after', () => {
		const footage = clip('screen', 'V2', [0, 30], {
			source: [0, 30],
			mediaId: 'screen'
		});
		const added = run([footage], [{ at: 10, seconds: 2 }]);
		expect(added.on('V2')).toEqual([
			[0, 10, 0, 10],
			[10, 14, 10, 12],
			[14, 32, 12, 30]
		]);
	});

	it('moves captions, markers and transitions with what they belong to', () => {
		const added = run(
			[
				clip('a', 'V1', [0, 30], { source: [50, 80] }),
				clip('b', 'V1', [30, 40], { source: [85, 95] }),
				clip('captions', 'V2', [0, 30], {
					type: 'subtitle',
					captionSource: { type: 'transcript', clipId: 'a', mediaId: 'talk' } as never,
					cues: [
						{ id: 'one', text: 'One', startFrame: 0, endFrame: 60 },
						{ id: 'two', text: 'Two', startFrame: 700, endFrame: 760 }
					]
				})
			],
			[{ at: 20, seconds: 1 }],
			{
				markers: [
					{ id: 'm1', frame: 100, color: 'red' },
					{ id: 'm2', frame: 600, color: 'red' }
				],
				transitions: [
					{ id: 't', type: 'crossfade', durationInFrames: 10, fromItemId: 'a', toItemId: 'b' }
				]
			}
		);
		const captions = added.items.filter((item) => item.type === 'subtitle');
		expect(
			captions.map((item) => item.cues!.map((cue) => [cue.text, item.from + cue.startFrame]))
		).toEqual([[['One', 0]], [['Two', 730]]]);
		expect(added.markers.map((marker) => marker.frame)).toEqual([100, 630]);
		const last = added.items.find(
			(item) => item.mediaId === 'talk' && item.from + item.durationInFrames === 31 * FPS
		);
		expect(added.transitions[0]!.fromItemId).toBe(last!.id);
	});

	it('leaves locked tracks and tracks without sync lock alone', () => {
		const items = [
			clip('a', 'V1', [0, 10], { type: 'image' }),
			clip('b', 'V2', [5, 10], { type: 'image' })
		];
		const own = [track('V1', 1, { locked: true }), track('V2', 0, { syncLock: false })];
		expect(run(items, [{ at: 2, seconds: 5 }], { tracks: own }).items).toEqual(items);
	});
});
