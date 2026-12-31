import { describe, expect, it } from 'vitest';
import type { TimelineItem } from '../project/types';
import { cutEdge, quietCutRanges } from './cut-edges';
import { cutFix } from './cut-fixes';
import { quietRanges, soundLevels, type SoundLevels } from './sound-levels';
import {
	keptFrames,
	PAUSE_PACE,
	pauseCut,
	pauseSourceRanges,
	speechPauses,
	type PausePace,
	type SpeechPause
} from './speech-pauses';
import type { TranscriptSourceWord } from './source-transcript-model';

const FPS = 30;
const ROOM = 0.0006;
const VOICE = 0.1;
/** 20 dB under the voice, well above the room. */
const BREATH = 0.01;

type Sound = [from: number, to: number, level?: number];

/** A recording in which someone speaks during `sounds` and the room is heard in between. */
function recording(seconds: number, sounds: readonly Sound[]): SoundLevels {
	const levels = new Float32Array(Math.round(seconds * 100)).fill(ROOM);
	for (const [from, to, level = VOICE] of sounds)
		levels.fill(level, Math.round(from * 100), Math.round(to * 100));
	return soundLevels(levels, 0.01);
}

/** Pieces of the recording back to back, from source seconds. */
function clips(...pieces: Array<[from: number, to: number]>): TimelineItem[] {
	let from = 0;
	return pieces.map(([start, end], index) => {
		const durationInFrames = Math.round((end - start) * FPS);
		const clip: TimelineItem = {
			id: `clip${index + 1}`,
			type: 'video',
			trackId: 'video',
			mediaId: 'talk',
			label: 'Talk',
			from,
			durationInFrames,
			sourceFps: FPS,
			sourceStart: Math.round(start * FPS),
			sourceEnd: Math.round(end * FPS),
			sourceDuration: 100 * FPS
		};
		from += durationInFrames;
		return clip;
	});
}

function wordsOf(
	items: readonly TimelineItem[],
	spoken: ReadonlyArray<[text: string, start: number, end: number]>
): TranscriptSourceWord[] {
	return items.flatMap((clip) =>
		spoken
			.filter(([, start, end]) => {
				const middle = ((start + end) / 2) * FPS;
				return middle > clip.sourceStart! && middle < clip.sourceEnd!;
			})
			.map(([text, start, end], index) => ({
				id: `${clip.id}:${index}`,
				number: index + 1,
				mediaId: 'talk',
				sourceItemId: clip.id,
				text,
				start,
				end,
				timelineStartFrame: Math.round(clip.from + start * FPS - clip.sourceStart!),
				timelineEndFrame: Math.round(clip.from + end * FPS - clip.sourceStart!)
			}))
	);
}

function pausesOf(
	sound: SoundLevels,
	spoken: ReadonlyArray<[string, number, number]>,
	items = clips([0, sound.db.length / 100])
): SpeechPause[] {
	const quiet = quietRanges(sound, 0.05);
	return speechPauses({
		clips: items,
		fps: FPS,
		words: wordsOf(items, spoken),
		quiet: () => quiet,
		levels: () => sound
	});
}

const between = (pauses: readonly SpeechPause[]) =>
	pauses.filter(({ place }) => place !== 'start' && place !== 'end');
const seconds = (pause: SpeechPause) => (pause.to - pause.from) / FPS;
/** Seconds of a pause left after shortening it. */
function left(pause: SpeechPause, keep: number | PausePace = PAUSE_PACE): number {
	const cut = pauseCut(pause, keptFrames(pause, keep));
	return seconds(pause) - (cut ? (cut.end - cut.start) / FPS : 0);
}

describe('speechPauses', () => {
	it('hears a pause that the written word time covers', () => {
		// The transcript lets "rede" last until the next word.
		const [pause, ...more] = between(
			pausesOf(
				recording(6, [
					[1, 2],
					[3, 5]
				]),
				[
					['a', 1, 1.4],
					['rede', 1.4, 3],
					['leva', 3, 5]
				]
			)
		);
		expect(more).toEqual([]);
		expect(seconds(pause!)).toBeCloseTo(1, 1);
		expect(pause!.place).toBe('inside');
		expect(left(pause!, 0.25)).toBeCloseTo(0.25, 1);
	});

	it('shortens a short pause too, and never one below the length asked for', () => {
		const [half, small] = between(
			pausesOf(
				recording(5, [
					[0.5, 1.5],
					[2, 3],
					[3.2, 4.5]
				]),
				[
					['um', 0.5, 1.5],
					['sinal', 2, 3],
					['forte', 3.2, 4.5]
				]
			)
		);
		expect(left(half!, 0.25)).toBeCloseTo(0.25, 1);
		expect(left(half!, 0.25)).toBeGreaterThanOrEqual(0.23);
		expect(pauseCut(small!, keptFrames(small!, 0.25))).toBeNull();
	});

	it('keeps a longer rest at a new topic, but not where a full stop is the mistake', () => {
		const sound = recording(40, [
			[0.5, 25],
			[27, 30],
			[31.5, 33],
			[34.5, 39]
		]);
		const pauses = between(
			pausesOf(sound, [
				['Isto', 0.5, 12],
				['chega.', 12, 25],
				['Agora', 27, 28],
				['vemos', 28, 30],
				['outra.', 31.5, 32],
				// "de" ends no sentence, whatever the transcript wrote.
				['de.', 32, 33],
				['Agora', 34.5, 39]
			])
		);
		expect(pauses.map(({ place }) => place)).toEqual(['topic', 'inside', 'inside']);
		expect(left(pauses[0]!)).toBeCloseTo(PAUSE_PACE.topic, 1);
		expect(left(pauses[2]!)).toBeCloseTo(PAUSE_PACE.inside, 1);
	});

	it('never keeps more than was recorded', () => {
		const [pause] = between(
			pausesOf(
				recording(30, [
					[0, 24],
					[25, 30]
				]),
				[
					['Fim.', 0, 24],
					['Agora', 25, 30]
				]
			)
		);
		expect(pause!.place).toBe('topic');
		expect(left(pause!)).toBeCloseTo(1, 1);
	});

	it('takes a whole breath or leaves it whole', () => {
		const breath: Sound = [2.1, 2.5, BREATH];
		const sound = recording(6, [[1, 2], breath, [3, 5]]);
		const items = clips([0, 6]);
		const [pause] = between(
			pausesOf(
				sound,
				[
					['um', 1, 2],
					['dois', 3, 5]
				],
				items
			)
		);
		expect(pause!.breaths).toHaveLength(1);
		for (const keep of [0, 0.1, 0.25, 0.35, 0.5, 0.7]) {
			const cut = pauseCut(pause!, Math.round(keep * FPS));
			expect(left(pause!, keep)).toBeGreaterThanOrEqual(keep - 0.02);
			for (const edge of cut
				? pauseSourceRanges(pause!, cut).flatMap((range) => [range.start, range.end])
				: [])
				expect(edge > breath[0] + 0.04 && edge < breath[1] - 0.04).toBe(false);
		}
		expect(left(pause!, 0.25)).toBeCloseTo(0.25, 1);
	});

	it('measures one pause across a cut and drops the scrap of a removed word in it', () => {
		// "então" was cut, and 0.06 s of it is still there.
		const items = clips([0, 2.4], [2.94, 6]);
		const pauses = between(
			pausesOf(
				recording(6, [
					[1, 2],
					[2.6, 3],
					[3.6, 5]
				]),
				[
					['um', 1, 2],
					['dois', 3.6, 5]
				],
				items
			)
		);
		expect(pauses).toHaveLength(1);
		const cut = pauseCut(pauses[0]!, keptFrames(pauses[0]!, 0.3))!;
		const ranges = pauseSourceRanges(pauses[0]!, cut);
		expect(ranges).toEqual([
			{ sourceItemId: 'clip1', start: expect.closeTo(2.15, 1), end: expect.closeTo(2.4, 1) },
			{ sourceItemId: 'clip2', start: expect.closeTo(2.94, 1), end: expect.closeTo(3.45, 1) }
		]);
		expect(left(pauses[0]!, 0.3)).toBeCloseTo(0.3, 1);
	});

	it('leaves a sound that has no word, because it may be speech', () => {
		const pauses = between(
			pausesOf(
				recording(8, [
					[1, 2],
					[3.5, 3.9],
					[5, 7]
				]),
				[
					['um', 1, 2],
					['dois', 5, 7]
				]
			)
		);
		expect(pauses.map((pause) => seconds(pause).toFixed(1))).toEqual(['1.5', '1.1']);
	});

	it('finds the real pauses in a transcript gap full of speech, and the same without a transcript', () => {
		// talk-1080p.mp4: a small model returned words only for 0.3-1.8 s and 26.4-36 s, while
		// ffmpeg silencedetect finds speech between these quiet stretches.
		const quiet: Array<[number, number]> = [
			[2.93, 4.96],
			[9.68, 11.1],
			[14.65, 16.87],
			[22.12, 23.91],
			[29.15, 30.46]
		];
		const starts = [0, ...quiet.map(([, end]) => end)];
		const sound = recording(
			36,
			starts.map((from, index): Sound => [from, quiet[index]?.[0] ?? 36])
		);
		const transcripts: Array<Array<[string, number, number]>> = [
			[
				['um', 0.3, 1.8],
				['dois', 26.4, 29.15],
				['três', 30.96, 36]
			],
			[]
		];
		for (const spoken of transcripts) {
			const pauses = between(pausesOf(sound, spoken));
			expect(pauses).toHaveLength(quiet.length);
			for (const [index, [from, to]] of quiet.entries()) {
				expect(Math.abs(pauses[index]!.from / FPS - from)).toBeLessThan(0.05);
				expect(Math.abs(pauses[index]!.to / FPS - to)).toBeLessThan(0.05);
			}
		}
	});

	it('leaves a short lead before the first and after the last word', () => {
		const pauses = pausesOf(recording(9, [[3, 5]]), [['Olá', 3, 5]]);
		expect(pauses.map(({ place }) => place)).toEqual(['start', 'end']);
		expect(left(pauses[0]!)).toBeCloseTo(0.2, 1);
		expect(left(pauses[1]!)).toBeCloseTo(0.3, 1);
	});

	it('ignores how silent a muted microphone is', () => {
		const levels = new Float32Array(3000).fill(ROOM);
		levels.fill(0, 0, 2000);
		levels.fill(VOICE, 2100, 2400);
		levels.fill(VOICE, 2500, 2900);
		const sound = soundLevels(levels, 0.01);
		expect(quietRanges(sound, 0.2).map(({ start, end }) => [start, end])).toEqual([
			[0, expect.closeTo(21, 1)],
			[expect.closeTo(24, 1), expect.closeTo(25, 1)],
			[expect.closeTo(29, 1), 30]
		]);
	});
});

describe('cutEdge', () => {
	it('cuts in the dip before a removed word that sounds earlier than its written time', () => {
		// The word sounds from 5.68 s; the transcript says 5.84 s, and the dip is at 5.6 s.
		const sound = recording(8, [
			[4, 5.56],
			[5.66, 7]
		]);
		const at = cutEdge(sound, 5.5, 5.84, 'before');
		expect(at).toBeGreaterThan(5.56);
		expect(at).toBeLessThan(5.67);
	});

	it('takes the least loud moment when two words run together', () => {
		const levels = new Float32Array(800).fill(ROOM);
		levels.fill(VOICE, 200, 600);
		levels.fill(VOICE / 5, 402, 406);
		const at = cutEdge(soundLevels(levels, 0.01), 4, 4.02, 'before');
		expect(at).toBeGreaterThan(4);
		expect(at).toBeLessThan(4.08);
	});

	it('does not take a sound without a word along with a removed one', () => {
		const sound = recording(8, [
			[1, 2],
			[3, 3.8],
			[5, 6]
		]);
		expect(cutEdge(sound, 2, 5, 'before')).toBeGreaterThan(3.8);
	});

	it('never enters the words that stay, and leaves no scrap beside another cut', () => {
		const sound = recording(8, [
			[1, 2],
			[2.3, 3],
			[3.3, 4]
		]);
		const [cut] = quietCutRanges(
			[{ start: 2.35, end: 2.95 }],
			[
				{ start: 1, end: 2 },
				{ start: 3.3, end: 4 }
			],
			{},
			sound
		);
		expect(cut!.start).toBeGreaterThan(2);
		expect(cut!.start).toBeLessThan(2.31);
		expect(cut!.end).toBeGreaterThan(2.99);
		expect(cut!.end).toBeLessThan(3.3);
		expect(
			quietCutRanges([{ start: 2.35, end: 2.95 }], [{ start: 1, end: 2 }], { end: 3.05 }, sound)[0]!
				.end
		).toBe(3.05);
	});
});

describe('cutFix', () => {
	const fixOf = (
		sound: SoundLevels,
		items: TimelineItem[],
		spoken: Array<[string, number, number]>
	) => {
		const words = wordsOf(items, spoken);
		return cutFix({
			atSeconds: items[1]!.from / FPS,
			clips: items,
			fps: FPS,
			words: (id) => words.filter((word) => word.sourceItemId === id),
			levels: () => sound
		});
	};
	const sound = recording(8, [
		[1, 2],
		[3, 3.6],
		[4, 5]
	]);
	const spoken: Array<[string, number, number]> = [
		['um', 1, 2],
		['dois', 4, 5]
	];

	it('moves the edge past a piece of a removed word', () => {
		const items = clips([0, 2.2], [3.4, 6]);
		// The piece ends 0.2 s after the cut.
		expect(fixOf(sound, items, spoken)).toEqual({
			command: 'clip.trim',
			args: { itemId: 'clip2', edge: 'start', frame: items[1]!.from + 7, ripple: true }
		});
	});

	it('gives a word its start back', () => {
		const items = clips([0, 2.2], [4.2, 6]);
		expect(fixOf(sound, items, spoken)).toEqual({
			command: 'clip.trim',
			args: { itemId: 'clip2', edge: 'start', frame: items[1]!.from - 7, ripple: true }
		});
	});

	it('finds nothing to repair where both sides are whole', () => {
		expect(fixOf(sound, clips([0, 2.2], [3.8, 6]), spoken)).toBeNull();
	});
});
