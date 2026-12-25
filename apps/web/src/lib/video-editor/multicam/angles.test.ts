import { expect, it } from 'vitest';
import type { SubComposition, TimelineItem } from '../project/types';
import { cameraGroup, coverRange, findAngle, pieceClock, pieceSpeed } from './angles';
import { cutsBySpeaker, cutsInTurn, everySeconds } from './auto-switch';

function clip(patch: Partial<TimelineItem>): TimelineItem {
	return {
		id: crypto.randomUUID(),
		type: 'video',
		trackId: 'one',
		mediaId: 'a',
		label: '',
		from: 0,
		durationInFrames: 300,
		sourceFps: 30,
		sourceStart: 0,
		sourceEnd: 300,
		...patch
	};
}

// Camera one records seconds 0 to 10 and camera two 4 to 8, at 60 frames per second.
const composition: SubComposition = {
	id: 'group',
	name: 'Group',
	multicam: {
		angles: [
			{ id: 'wide', name: 'Wide', trackId: 'one' },
			{ id: 'close', name: 'Close', trackId: 'two' }
		]
	},
	tracks: [],
	transitions: [],
	fps: 30,
	width: 1920,
	height: 1080,
	durationInFrames: 300,
	items: [
		clip({}),
		clip({
			trackId: 'two',
			mediaId: 'b',
			from: 120,
			durationInFrames: 120,
			sourceFps: 60,
			sourceEnd: 240
		})
	]
};
const group = cameraGroup(composition)!;
const [wide, close] = [group.angles[0]!, group.angles[1]!];
const seconds = (frame: number) => frame / 30;

it('finds an angle by number, name or id', () => {
	expect(['2', 2, 'close', 'CLOSE'].map((value) => findAngle(group, value)?.id)).toEqual(
		Array(4).fill('close')
	);
	expect(findAngle(group, 3)).toBeUndefined();
});

it('uses another camera before and after the chosen one was recording', () => {
	const stretches = coverRange({
		from: 60,
		to: 270,
		timeAt: seconds,
		wanted: close,
		angles: group.angles
	});
	expect(stretches.map(({ from, to, angle, fallback }) => [from, to, angle.id, fallback])).toEqual([
		[60, 120, 'wide', true],
		[120, 240, 'close', false],
		[240, 270, 'wide', true]
	]);
});

it('leaves out only what nobody recorded', () => {
	const stretches = coverRange({
		from: 0,
		to: 300,
		timeAt: seconds,
		wanted: close,
		angles: [close]
	});
	expect(stretches.map(({ from, to }) => [from, to])).toEqual([[120, 240]]);
});

it('reads the shared moment from the file a clip uses', () => {
	// One second into camera two is second five of the event; at double speed the event runs twice as fast.
	const piece = clip({
		mediaId: 'b',
		from: 900,
		sourceFps: 60,
		sourceStart: 60,
		sourceEnd: 180,
		speed: 2
	});
	expect(pieceClock(piece, close, 30)).toEqual({ from: 900, start: 5, rate: 2 });
	expect(pieceClock(clip({ mediaId: 'gone' }), wide, 30)).toBeNull();
});

it('corrects drift only when it would show', () => {
	// 100 ppm is 1 ms over ten seconds and 60 ms over ten minutes.
	expect(pieceSpeed(1.0001, 1, 10, 30)).toBe(1);
	expect(pieceSpeed(1.0001, 1, 600, 30)).toBe(1.0001);
});

/** Speech at -20 dB in the own microphone and -35 dB in the other one, with a gain per microphone. */
function conversation(turns: Array<['a' | 'b' | 'both' | 'none', number]>, bleed = 15) {
	const a: number[] = [];
	const b: number[] = [];
	for (const [who, duration] of turns)
		for (let step = 0; step < duration * 10; step++) {
			const wobble = Math.sin(step * 1.7) * 1.5;
			const quiet = -70;
			const speech = -20 + wobble;
			a.push(who === 'none' ? quiet : who === 'b' ? speech - bleed : speech);
			b.push((who === 'none' ? quiet : who === 'a' ? speech - bleed : speech) - 12);
		}
	return [
		{ angleId: 'a', levels: a },
		{ angleId: 'b', levels: b }
	];
}

it('follows the speaker whatever the gain, and ignores short interruptions', () => {
	const cuts = cutsBySpeaker(
		conversation([
			['a', 6],
			['b', 0.4],
			['a', 4],
			['none', 1],
			['b', 8],
			['a', 5]
		]),
		{ minSeconds: 2 }
	)!;
	expect(cuts.map((cut) => cut.angleId)).toEqual(['a', 'b', 'a']);
	expect(cuts[0]!.at).toBe(0);
	expect(Math.abs(cuts[1]!.at - 11.4)).toBeLessThanOrEqual(0.3);
	expect(Math.abs(cuts[2]!.at - 19.4)).toBeLessThanOrEqual(0.3);
});

it('shows the wide camera while people talk over each other', () => {
	const cuts = cutsBySpeaker(
		conversation([
			['a', 6],
			['both', 6],
			['b', 6]
		]),
		{ minSeconds: 2, wide: 'w' }
	)!;
	expect(cuts.map((cut) => cut.angleId)).toEqual(['a', 'w', 'b']);
});

it('says so when every microphone heard the same', () => {
	expect(
		cutsBySpeaker(
			conversation(
				[
					['a', 10],
					['b', 10]
				],
				1
			),
			{ minSeconds: 2 }
		)
	).toBeNull();
});

it('takes turns, keeps shots long enough and skips cameras that are off', () => {
	const cuts = cutsInTurn(['a', 'b', 'c'], everySeconds(2.5, 14), {
		minSeconds: 4,
		seconds: 14,
		available: (id, at) => id !== 'b' || at > 9
	});
	expect(cuts).toEqual([
		{ at: 0, angleId: 'a' },
		{ at: 5, angleId: 'c' },
		{ at: 10, angleId: 'a' }
	]);
});
