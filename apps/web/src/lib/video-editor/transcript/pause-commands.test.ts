/* oxlint-disable anti-slop/no-chained-type-assertions, anti-slop/require-safety-comment-for-type-assertion -- Each test names the reply fields of the one command it runs. */
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { createDefaultTracks } from '../project/defaults';
import { runLiveTimelineCheck } from '../commands/check-commands';
import { editorCommands } from '../commands/registry';
import { speechCommands } from '../commands/speech-commands';
import { timelineCommands } from '../commands/timeline-commands';
import type { EditorCommandArguments } from '../commands/types';
import { commandHistory } from '../timeline/commands/command-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { cutChecker, type CheckCutsResult } from './check-cuts';
import { __setRecordingLevelsForTesting } from './recording-levels.svelte';
import { soundLevels } from './sound-levels';
import { timelineTranscript } from './timeline-transcript.svelte';
import { transcriptionService } from './transcription-service.svelte';
import type { SourceTranscript } from '../workspace-fs/source-transcripts';

/** Listening needs a speech model; what the command makes of the answer is tested here. */
const hear = (result: CheckCutsResult) => vi.spyOn(cutChecker, 'check').mockResolvedValue(result);

const FPS = 30;
const ROOM = 0.0006;
const VOICE = 0.1;

let unregister: () => void;
beforeAll(() => {
	unregister = editorCommands.register([...speechCommands, ...timelineCommands]);
});
afterAll(() => unregister());
afterEach(() => {
	vi.restoreAllMocks();
	timelineStore.__resetForTesting();
	__setRecordingLevelsForTesting('talk', null);
});

let loudness = new Float32Array(0);

/** A recording with its transcript, in which each word sounds from `heard` to `until`. */
function talk(
	seconds: number,
	words: ReadonlyArray<{ text: string; at: [number, number]; heard?: [number, number] }>,
	speechRanges?: SourceTranscript['speechRanges']
) {
	timelineStore.setAll({
		fps: FPS,
		tracks: createDefaultTracks(),
		items: [
			{
				id: 'clip',
				type: 'video',
				trackId: 'track-video-main',
				mediaId: 'talk',
				label: 'Talk',
				from: 0,
				durationInFrames: seconds * FPS,
				sourceFps: FPS,
				sourceStart: 0,
				sourceEnd: seconds * FPS,
				sourceDuration: seconds * FPS
			}
		]
	});
	// SAFETY: cutting words reads only the recording's id and its words.
	const transcript = {
		schemaVersion: 1,
		mediaId: 'talk',
		...(speechRanges && { speechRanges, coveredRanges: [{ start: 0, end: seconds }] }),
		words: words.map(({ text, at: [startSeconds, endSeconds] }) => ({
			text,
			startSeconds,
			endSeconds
		}))
	} as SourceTranscript;
	vi.spyOn(transcriptionService, 'hydrateSourceTranscript').mockResolvedValue(transcript);
	vi.spyOn(transcriptionService, 'storedTranscript').mockReturnValue(transcript);
	loudness = new Float32Array(seconds * 100).fill(ROOM);
	for (const { at, heard = at } of words)
		loudness.fill(VOICE, Math.round(heard[0] * 100), Math.round(heard[1] * 100));
	__setRecordingLevelsForTesting('talk', soundLevels(loudness, 0.01));
	commandHistory.clearHistory();
}

const pieces = () =>
	timelineStore.items
		.filter((item) => item.type === 'video')
		.toSorted((left, right) => left.from - right.from);

/** Lengths of the quiet anyone hears between the sounds of the cut, the ends left out. */
function heardPauses(): number[] {
	const loud = pieces().flatMap((item) =>
		Array.from({ length: item.durationInFrames }, (_, frame) => {
			const at = Math.round(((item.sourceStart! + frame + 0.5) / FPS) * 100);
			return loudness[at]! > VOICE / 2;
		})
	);
	const quiet: number[] = [];
	let since = -1;
	for (const [frame, isLoud] of loud.entries()) {
		if (!isLoud) continue;
		if (since >= 0 && frame - since > 1) quiet.push((frame - since - 1) / FPS);
		since = frame;
	}
	return quiet;
}

const run = (id: string, args: EditorCommandArguments = {}) => editorCommands.invoke(id, args);

const lecture = () =>
	talk(20, [
		// The first word claims the 1.4 s of quiet after it.
		{ text: 'A', at: [1, 3.4], heard: [1, 2] },
		{ text: 'rede', at: [3.4, 4] },
		{ text: 'liga', at: [4.5, 5.2] },
		{ text: 'dois', at: [5.8, 7] },
		{ text: 'erro', at: [7.6, 8] },
		{ text: 'pontos.', at: [8.6, 9.6] },
		{ text: 'Fica', at: [10.8, 12] },
		{ text: 'assim.', at: [12.4, 13] }
	]);

it('leaves no pause longer than asked, wherever the transcript says the words end', async () => {
	lecture();
	const before = heardPauses();
	expect(before.filter((pause) => pause > 0.3)).toHaveLength(7);
	const result = await run('speech.shortenPauses', { keepSeconds: 0.25 });
	expect(result).toMatchObject({ ok: true, changed: true, undoable: true });
	expect(result).not.toHaveProperty('longer_pauses');
	const after = heardPauses();
	expect(after).toHaveLength(before.length);
	for (const pause of after) {
		expect(pause).toBeGreaterThan(0.2);
		expect(pause).toBeLessThan(0.31);
	}
	expect(await run('speech.shortenPauses', { keepSeconds: 0.25 })).toMatchObject({
		changed: false
	});
});

it('leaves nothing to shorten after a cleanup that also removes words, in one undo step', async () => {
	lecture();
	expect(await run('speech.cleanup', { remove: '5' })).toMatchObject({ ok: true, changed: true });
	const after = heardPauses();
	expect(after).toHaveLength(6);
	// Where "erro" was, its two pauses are one now.
	for (const pause of after) expect(pause).toBeLessThan(0.42);
	expect(await run('speech.suggestCleanup')).toMatchObject({
		sure: { pauses: { count: 0, seconds: 0 } }
	});
	expect(Math.min(...pieces().map((item) => item.durationInFrames))).toBeGreaterThan(3);
	commandHistory.undo();
	expect(pieces()).toHaveLength(1);
});

it('gives a new topic its longer rest, and leaves it there the next time', async () => {
	talk(40, [
		{ text: 'Isto', at: [1, 24] },
		{ text: 'chega', at: [24, 25] },
		{ text: 'Agora', at: [28, 29] },
		{ text: 'outra', at: [30, 38] }
	]);
	expect(await run('speech.shortenPauses')).not.toHaveProperty('longer_pauses');
	const paced = heardPauses();
	expect(paced).toEqual([expect.closeTo(1.2, 1), expect.closeTo(0.3, 1)]);
	await run('speech.shortenPauses');
	expect(heardPauses()).toEqual(paced);
});

it('takes a length for each place, and shortens only the pauses that were picked', async () => {
	lecture();
	await run('speech.shortenPauses', { keepSeconds: { inside: 0.1, sentence: 0.8 } });
	const paced = heardPauses();
	expect(paced.filter((pause) => pause > 0.5)).toEqual([expect.closeTo(0.8, 1)]);
	expect(paced.filter((pause) => pause < 0.17)).toHaveLength(6);

	lecture();
	const { pauses } = (await run('speech.suggestCleanup', { kinds: ['pause'] })) as unknown as {
		pauses: string[];
	};
	const id = pauses.at(-3)!.split(' | ').at(-1)!;
	await run('speech.cleanup', { candidateIds: [id] });
	expect(heardPauses().filter((pause) => pause < 0.42)).toHaveLength(2);
});

it('cuts the last words with the quiet beside them, and leaves short leads', async () => {
	lecture();
	await run('speech.removeWords', { words: '7-8' });
	const last = pieces().at(-1)!;
	expect(last.sourceEnd! / FPS).toBeCloseTo(9.9, 1);
	await run('speech.removeWords', { words: '1' });
	expect(pieces()[0]!.sourceStart! / FPS).toBeCloseTo(3.2, 1);
	expect(pieces()).toHaveLength(1);
});

it.each([5.5, 5.74])('cuts at the dip when the kept word is written until %s s', async (until) => {
	// The removed word sounds 0.18 s before its written time.
	talk(12, [
		{ text: 'dados', at: [5.44, until], heard: [4, 5.56] },
		{ text: 'então', at: [5.84, 6.4], heard: [5.66, 6.4] },
		{ text: 'seguem', at: [6.8, 9] }
	]);
	await run('speech.removeWords', { words: '2' });
	const [left, right] = pieces();
	expect(left!.sourceEnd! / FPS).toBeGreaterThanOrEqual(5.56);
	expect(left!.sourceEnd! / FPS).toBeLessThan(5.67);
	expect(right!.sourceStart! / FPS).toBeGreaterThan(6.39);
});

const longTalk = () =>
	talk(
		40,
		Array.from({ length: 60 }, (_, index) => ({
			text: `palavra${index + 1}`,
			at: [0.5 + index * 0.6, 0.9 + index * 0.6] as [number, number]
		}))
	);

it('sums up the joins and the pauses of a long edit', async () => {
	longTalk();
	const every = (step: number) => Array.from({ length: 15 }, (_, index) => (index + 1) * step - 1);
	expect(await run('speech.removeWords', { words: every(4).slice(0, 2).join(', ') })).toMatchObject(
		{
			joins: [expect.any(String), expect.any(String)]
		}
	);
	const cut = await run('speech.removeWords', { words: every(4).slice(2).join(', ') });
	expect(cut).toMatchObject({ join_count: 13, inspect: expect.any(String) });
	expect(cut).toHaveProperty('joins_sample.length', 5);
	expect(cut).not.toHaveProperty('joins');

	const pauses = every(4).map((word) => ({ afterWord: word - 1, seconds: 1 }));
	const added = await run('speech.addPauses', { pauses });
	expect(added).toMatchObject({ changed: true, pause_count: 15, inspect: expect.any(String) });
	expect(added).not.toHaveProperty('pauses');
	expect(added).not.toHaveProperty('unchanged_count');
	expect(JSON.stringify(added).length).toBeLessThan(1_500);
	expect(await run('speech.addPauses', { pauses })).toMatchObject({
		changed: false,
		pause_count: 15,
		unchanged_count: 15
	});
});

it('gives the repairs of several cuts in an order that can be sent as it is', async () => {
	// A piece of a removed word is left at the start of the second and of the third clip.
	talk(12, [
		{ text: 'um', at: [1, 2] },
		{ text: 'dois', at: [4, 5] },
		{ text: 'tres', at: [8, 9] }
	]);
	loudness.fill(VOICE, 300, 340);
	loudness.fill(VOICE, 700, 740);
	__setRecordingLevelsForTesting('talk', soundLevels(loudness, 0.01));
	const [clip] = timelineStore.items;
	const part = (id: string, from: number, start: number, end: number) => ({
		...clip!,
		id,
		from: from * FPS,
		durationInFrames: Math.round((end - start) * FPS),
		sourceStart: start * FPS,
		sourceEnd: end * FPS
	});
	timelineStore.setAll({
		fps: FPS,
		tracks: createDefaultTracks(),
		items: [part('a', 0, 0.5, 2.5), part('b', 2, 3.2, 5.2), part('c', 4, 7.2, 9.2)]
	});
	hear({
		ok: true,
		cuts: 2,
		words: 3,
		differences: [
			{ atSeconds: 2, expected: '[] dois', heard: '[o] dois' },
			// The same cut again, which one repair settles.
			{ atSeconds: 2.1, expected: '[dois]', heard: '[do dois]' },
			{ atSeconds: 4, expected: '[] tres', heard: '[o] tres' }
		]
	});
	const { differences, next_step } = (await run('speech.checkCuts')) as unknown as {
		differences: Array<{ fix?: { command: string; args: EditorCommandArguments } }>;
		next_step: string;
	};
	expect(next_step).toContain('in this order');
	const fixes = differences.flatMap(({ fix }) => fix ?? []);
	expect(fixes.map(({ args }) => args.itemId)).toEqual(['c', 'b']);
	for (const { command, args } of fixes)
		expect(await editorCommands.invoke(command, args)).toMatchObject({ ok: true });
	// Both pieces ended 0.2 s into their clip; 0.02 s of quiet stays before the word side.
	expect(pieces().map((item) => [item.id, item.sourceStart, item.from])).toEqual([
		['a', 15, 0],
		['b', 103, 60],
		['c', 223, 113]
	]);
});

it('pages what differs at the cuts, and listens again only after an edit', async () => {
	longTalk();
	const heard = Array.from({ length: 23 }, (_, index) => ({
		atSeconds: index,
		expected: `[palavra${index}]`,
		heard: 'palavras'
	}));
	const checkCuts = hear({ ok: true, cuts: 30, words: 60, differences: heard });
	const seen: unknown[] = [];
	let offset: number | undefined = 0;
	while (offset !== undefined) {
		const page = (await run('speech.checkCuts', { offset })) as unknown as {
			next_offset?: number;
			likely_misheard: unknown[];
			likely_misheard_count: number;
		};
		expect(page.likely_misheard_count).toBe(23);
		expect(page.likely_misheard.length).toBeLessThanOrEqual(10);
		seen.push(...page.likely_misheard);
		offset = page.next_offset;
	}
	expect(seen).toEqual(heard);
	expect(checkCuts).toHaveBeenCalledTimes(1);

	await run('speech.removeWords', { words: '5' });
	await run('speech.checkCuts');
	expect(checkCuts).toHaveBeenCalledTimes(2);
});

it('never glues two words together, however short a pause is asked for', async () => {
	lecture();
	await run('speech.shortenPauses', { keepSeconds: 0 });
	const left = heardPauses();
	expect(left).toHaveLength(7);
	for (const pause of left) expect(pause).toBeGreaterThanOrEqual(0.09);
	for (const pause of left) expect(pause).toBeLessThanOrEqual(0.17);
});

const midWordCuts = () => runLiveTimelineCheck({ checks: ['mid_word_cut'] }).findings.length;

it('calls a cut in the quiet beside a word clean, wherever the transcript says the word ends', async () => {
	lecture();
	await run('speech.shortenPauses');
	expect(pieces().length).toBeGreaterThan(5);
	expect(midWordCuts()).toBe(0);

	// One in the sound of a word is still found.
	lecture();
	const [whole] = pieces();
	timelineStore._setItems([
		{ ...whole!, durationInFrames: 342, sourceEnd: 342 },
		{ ...whole!, id: 'rest', from: 342, durationInFrames: 240, sourceStart: 360 }
	]);
	expect(midWordCuts()).toBe(1);
});

it('leaves a pause that is almost long enough, because a flash of other footage shows', async () => {
	lecture();
	// 0.6 s are quiet after "liga" already.
	await run('speech.addPauses', { pauses: [{ afterWord: 3, seconds: 0.7 }] });
	expect(pieces()).toHaveLength(1);
	await run('speech.addPauses', { pauses: [{ afterWord: 3, seconds: 1 }] });
	expect(pieces().length).toBeGreaterThan(1);
});

it('says how to cut a sound that has no words', async () => {
	lecture();
	expect(await run('speech.removeWords', { startSeconds: 15, endSeconds: 16 })).toMatchObject({
		ok: false,
		message: expect.stringContaining('range.extract')
	});
});

it('points to voice without words after a cleanup, which is often a false start', async () => {
	talk(
		12,
		[
			{ text: 'Vamos', at: [1, 1.6] },
			{ text: 'medir.', at: [1.8, 2.6] },
			{ text: 'Agora', at: [8, 8.6] },
			{ text: 'sim.', at: [8.8, 9.4] }
		],
		[
			{ start: 1, end: 2.6 },
			{ start: 5, end: 6.4 },
			{ start: 8, end: 9.4 }
		]
	);
	loudness.fill(VOICE, 500, 640);
	__setRecordingLevelsForTesting('talk', soundLevels(loudness, 0.01));
	expect(await run('speech.cleanup')).toMatchObject({
		ok: true,
		sounds_without_words: 1,
		next_step: expect.stringContaining('kinds: ["sound"]')
	});
	lecture();
	expect(await run('speech.cleanup')).not.toHaveProperty('sounds_without_words');
});

it('keeps a very short word when the word after it goes', async () => {
	talk(6, [
		{ text: 'Ora', at: [1.88, 1.96], heard: [1.7, 1.96] },
		{ text: 'boas,', at: [2.12, 2.46], heard: [1.96, 2.46] },
		{ text: 'começamos.', at: [4.2, 5] }
	]);
	// The voice drops inside the written time, but never goes quiet.
	loudness.fill(VOICE / 10, 186, 192);
	__setRecordingLevelsForTesting('talk', soundLevels(loudness, 0.01));
	expect(await run('speech.removeWords', { words: '2' })).toMatchObject({ removedCount: 1 });
	expect(timelineTranscript().map((word) => word.text)).toEqual(['Ora', 'começamos.']);
});
