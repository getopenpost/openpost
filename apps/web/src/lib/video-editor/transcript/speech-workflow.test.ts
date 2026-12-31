import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { createDefaultTracks } from '../project/defaults';
import { editorCommands } from '../commands/registry';
import { speechCommands } from '../commands/speech-commands';
import type { EditorCommandArguments, EditorCommandResult } from '../commands/types';
import { commandHistory } from '../timeline/commands/command-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { addGeneratedSubtitleItem } from './transcribe-action';
import { timelineTranscript } from './timeline-transcript.svelte';
import { deletedWordGaps } from './deleted-words';
import { applySpeechCleanup, speechPlainText, speechScopeClipIds } from './speech-workflow.svelte';
import {
	removeTranscriptItemRanges,
	restoreRemovedSourceRange
} from '../timeline/actions/range-removal';
import { cleanupCuts, speechCleanupCandidates } from './speech-cleanup-candidates';
import {
	CAPTION_STYLE_PRESETS,
	defaultCaptionStylePresetFor,
	resolveCaptionStylePatch
} from '../typography/caption-style-presets';

const FPS = 30;

let unregister: () => void;
beforeAll(() => {
	unregister = editorCommands.register(speechCommands);
});
afterAll(() => unregister());

function run(id: string, args: EditorCommandArguments = {}): Promise<EditorCommandResult> {
	return editorCommands.invoke(id, args);
}

/** A 12 s talking clip whose words come from its caption layer (no stored transcript). */
function talk(words: Array<[string, number, number]>) {
	timelineStore.setAll({
		fps: FPS,
		tracks: createDefaultTracks(),
		items: [
			{
				id: 'talk',
				type: 'video',
				trackId: 'track-video-main',
				mediaId: 'talk-media',
				label: 'Talk',
				from: 0,
				durationInFrames: 12 * FPS,
				sourceFps: FPS,
				sourceStart: 0,
				sourceEnd: 12 * FPS,
				sourceDuration: 12 * FPS
			}
		]
	});
	if (words.length)
		addGeneratedSubtitleItem(
			'talk',
			words.map(([text, startSeconds, endSeconds]) => ({ text, startSeconds, endSeconds }))
		);
	commandHistory.clearHistory();
}

const clipDuration = () => timelineStore.itemById.get('talk')?.durationInFrames;

beforeEach(() => {
	timelineStore.__resetForTesting();
	commandHistory.clearHistory();
});

afterEach(() => {
	timelineStore.__resetForTesting();
});

it('removes every filler as one undoable edit and reports the seconds removed', async () => {
	talk([
		['So', 0.2, 0.5],
		['um', 0.6, 1.1],
		['this', 1.2, 1.5],
		['is', 1.6, 1.8],
		['uh', 1.9, 2.4],
		['great', 2.5, 3]
	]);
	const result = await run('speech.removeFillers');
	expect(result).toMatchObject({ ok: true, undoable: true });
	expect(timelineTranscript().map((word) => word.text)).toEqual(['So', 'this', 'is', 'great']);
	// Two fillers of 0.5 s each plus the padding kept around them.
	expect('removedSeconds' in result && result.removedSeconds).toBeGreaterThan(0.9);
	expect(clipDuration()).toBeLessThan(12 * FPS);
	commandHistory.undo();
	expect(clipDuration()).toBe(12 * FPS);
	expect(timelineTranscript()).toHaveLength(6);
});

it('finds words a cut skipped and puts the whole range back in one step', () => {
	talk([]);
	const words = [
		['Keep', 0.2, 0.6],
		['these', 0.7, 1.1],
		['drop', 1.5, 1.9],
		['that', 2, 2.4],
		['and', 3, 3.3]
	].map(([text, startSeconds, endSeconds]) => ({
		text: String(text),
		startSeconds: Number(startSeconds),
		endSeconds: Number(endSeconds)
	}));
	const byMedia = new Map([['talk-media', words]]);
	removeTranscriptItemRanges({ talk: [{ start: 1.4, end: 2.5 }] });
	const shortened = timelineStore.items.reduce((sum, item) => sum + item.durationInFrames, 0);
	expect(shortened).toBe(12 * FPS - 33);
	const [gap] = deletedWordGaps(timelineStore.items, byMedia, FPS);
	expect(gap?.words.map((word) => word.text)).toEqual(['drop', 'that']);
	expect(restoreRemovedSourceRange(gap!.leftItemId, gap!.rightItemId)).toMatchObject({
		frames: 33
	});
	expect(timelineStore.items.reduce((sum, item) => sum + item.durationInFrames, 0)).toBe(12 * FPS);
	expect(deletedWordGaps(timelineStore.items, byMedia, FPS)).toEqual([]);
	commandHistory.undo();
	expect(timelineStore.items.reduce((sum, item) => sum + item.durationInFrames, 0)).toBe(shortened);
});

it('keeps a restore marker for a word whose edge a frame-snapped cut left behind', () => {
	talk([]);
	const words = [
		{ text: 'Keep', startSeconds: 0.2, endSeconds: 0.6 },
		{ text: 'basically,', startSeconds: 0.71, endSeconds: 1.1 },
		{ text: 'going', startSeconds: 1.2, endSeconds: 1.6 }
	];
	const byMedia = new Map([['talk-media', words]]);
	// The cut starts a few ms after the word: snapped to frames, the left piece keeps a sliver.
	removeTranscriptItemRanges({ talk: [{ start: 0.725, end: 1.1 }] });
	const visible = timelineStore.items.flatMap((item) =>
		words.filter((word) => {
			const span = {
				start: (item.sourceStart ?? 0) / FPS,
				end: (item.sourceEnd ?? 0) / FPS
			};
			return (
				Math.min(span.end, word.endSeconds) - Math.max(span.start, word.startSeconds) >= 1 / FPS
			);
		})
	);
	expect(visible.map((word) => word.text)).not.toContain('basically,');
	const gaps = deletedWordGaps(timelineStore.items, byMedia, FPS);
	expect(gaps.flatMap((gap) => gap.words.map((word) => word.text))).toEqual(['basically,']);
});

it('suggests pauses only where the audio is quiet and shortens them to 0.3 s', () => {
	talk([
		['First', 0.2, 0.8],
		['line', 0.9, 1.4],
		['second', 4, 4.6],
		['line', 4.7, 5.2],
		['third', 8, 8.5]
	]);
	const words = timelineTranscript();
	const candidates = speechCleanupCandidates({
		items: timelineStore.items,
		tracks: timelineStore.tracks,
		fps: FPS,
		words,
		// Quiet between the first two lines; the second gap has speech the transcript missed.
		quietRanges: () => [{ start: 1.5, end: 3.9 }],
		sensitivity: 'balanced'
	});
	expect(candidates.pause).toHaveLength(1);
	const pause = candidates.pause[0]!;
	expect(pause.start).toBeCloseTo(1.5, 2);
	expect(pause.end).toBeCloseTo(3.9, 2);
	const [cut] = cleanupCuts([pause], 0.3);
	expect(cut!.end - cut!.start).toBeCloseTo(pause.end - pause.start - 0.3, 5);
	const unknown = speechCleanupCandidates({
		items: timelineStore.items,
		tracks: timelineStore.tracks,
		fps: FPS,
		words,
		quietRanges: () => undefined,
		sensitivity: 'balanced'
	});
	expect(unknown).toMatchObject({ pause: [], pausesPending: true });
});

it('keeps the original tail of a recording when cutting the last word', async () => {
	talk([
		['Keep', 0, 1],
		['drop', 11, 11.8]
	]);
	expect((await run('speech.removeWords', { text: 'drop' })).ok).toBe(true);
	expect(
		timelineStore.items
			.filter((item) => item.type === 'video')
			.map((item) => [item.sourceStart, item.sourceEnd])
	).toEqual([
		[0, 330],
		[354, 360]
	]);
});

it.each([
	['drop', 'this'],
	['this', 'drop']
])(
	'leaves nothing between "%s" and "%s" when they are cut one after the other',
	async (...cuts) => {
		talk([
			['First', 0, 0.8],
			['drop', 4, 4.5],
			['this', 4.7, 5],
			['second', 7, 10]
		]);
		for (const text of cuts) expect((await run('speech.removeWords', { text })).ok).toBe(true);
		expect(
			timelineStore.items
				.filter((item) => item.type === 'video')
				.map((item) => [item.sourceStart! / FPS, item.sourceEnd! / FPS])
		).toEqual([
			[0, 4],
			[5, 12]
		]);
	}
);

it('leaves no silent scrap where a shortened pause meets an earlier cut', async () => {
	talk([
		['First', 0, 0.8],
		['drop', 4, 4.5],
		['second', 7, 10]
	]);
	expect((await run('speech.removeWords', { text: 'drop' })).ok).toBe(true);
	const { pause } = speechCleanupCandidates({
		items: timelineStore.items,
		tracks: timelineStore.tracks,
		fps: FPS,
		words: timelineTranscript(),
		// The voice is heard a moment before the removed word's own time.
		quietRanges: () => [
			{ start: 0.8, end: 3.94 },
			{ start: 4.5, end: 7 },
			{ start: 10, end: 12 }
		],
		sensitivity: 'balanced'
	});
	applySpeechCleanup(pause, { pauseKeep: 0.3 });
	const pieces = timelineStore.items
		.filter((item) => item.type === 'video')
		.map((item) => [item.sourceStart! / FPS, item.sourceEnd! / FPS]);
	// Only the 0.3 s the pause keeps is left between the words, half on each side of the cut.
	expect(pieces).toHaveLength(2);
	expect(pieces[0]![1]).toBeCloseTo(0.95, 1);
	expect(pieces[1]![0]).toBeCloseTo(6.85, 1);
	// The last word keeps all of it, because nothing follows.
	expect(pieces[1]![1]).toBeCloseTo(10.3, 1);
});

it('keeps a short sound without words beside a pause, because it may be speech', async () => {
	talk([
		['First', 0, 0.8],
		['drop', 4, 4.5],
		['second', 7, 10]
	]);
	expect((await run('speech.removeWords', { text: 'drop' })).ok).toBe(true);
	const { pause } = speechCleanupCandidates({
		items: timelineStore.items,
		tracks: timelineStore.tracks,
		fps: FPS,
		words: timelineTranscript(),
		// A sound the transcript missed plays from 3.8 s to the cut, and another ends the recording.
		quietRanges: () => [
			{ start: 0.8, end: 3.8 },
			{ start: 4.5, end: 7 },
			{ start: 10, end: 358 / FPS }
		],
		sensitivity: 'balanced'
	});
	expect(pause.map(({ start, end }) => [start, end])).toEqual([
		[0.8, 3.8],
		[4.5, 7],
		[10, 358 / FPS]
	]);
});

it('suggests a repeated start without picking a take', () => {
	talk(
		'we built this tool to we built this tool to help founders ship faster'
			.split(' ')
			.map((text, index): [string, number, number] => [
				text,
				index * 0.4 + (index >= 5 ? 0.6 : 0),
				index * 0.4 + 0.3 + (index >= 5 ? 0.6 : 0)
			])
	);
	const candidates = speechCleanupCandidates({
		items: timelineStore.items,
		tracks: timelineStore.tracks,
		fps: FPS,
		words: timelineTranscript(),
		quietRanges: () => [],
		sensitivity: 'balanced'
	});
	expect(candidates.repeat).toHaveLength(1);
	expect(candidates.repeat[0]!.text).toBe('we built this tool to');
	expect(candidates.repeat[0]!.wordIds).toHaveLength(5);
});

it('still finds a repeated start after a filler cut splits the take', async () => {
	talk(
		'we built this tool to um we built this tool to help founders ship faster'
			.split(' ')
			.map((text, index): [string, number, number] => [text, index * 0.4, index * 0.4 + 0.3])
	);
	expect(await run('speech.removeFillers')).toMatchObject({ ok: true });
	expect(timelineStore.items.filter((item) => item.type === 'video')).toHaveLength(2);
	const { repeat } = speechCleanupCandidates({
		items: timelineStore.items,
		tracks: timelineStore.tracks,
		fps: FPS,
		words: timelineTranscript(),
		quietRanges: () => [],
		sensitivity: 'balanced'
	});
	expect(repeat.map((candidate) => candidate.text)).toEqual(['we built this tool to']);
	expect(await run('speech.removeRepeats')).toMatchObject({ ok: true, undoable: true });
	expect(timelineTranscript().map((word) => word.text)).toEqual(
		'we built this tool to help founders ship faster'.split(' ')
	);
});

it('suggests a sentence said again after a short aside, without a pause before the retake', () => {
	const text =
		'You need to post every single week. Actually, let me say that again, you need to post every single week, no matter what.';
	let time = 0;
	talk(
		text.split(' ').map((word): [string, number, number] => {
			const timing: [string, number, number] = [word, time, time + 0.3];
			time += 0.4;
			return timing;
		})
	);
	const { repeat } = speechCleanupCandidates({
		items: timelineStore.items,
		tracks: timelineStore.tracks,
		fps: FPS,
		words: timelineTranscript(),
		quietRanges: () => [],
		sensitivity: 'balanced'
	});
	expect(repeat.map((candidate) => candidate.text)).toEqual([
		'You need to post every single week.'
	]);
});

it('finds a repeat when transcribed word timings overlap slightly', () => {
	// Whisper output from the talk fixture: "to" starts 20 ms before "need" ends.
	const timings: Array<[string, number, number]> = [
		['You', 20.44, 20.62],
		['need', 20.62, 20.78],
		['to', 20.78, 21.02],
		['post', 21.02, 21.36],
		['every', 21.36, 21.74],
		['single', 21.74, 22.06],
		['week.', 22.06, 23.16],
		['Actually,', 24.38, 24.78],
		['let', 24.96, 25.1],
		['me', 25.1, 25.34],
		['say', 25.34, 25.5],
		['that', 25.5, 25.84],
		['again,', 25.84, 26.22],
		['you', 26.32, 26.52],
		['need', 26.52, 26.7],
		['to', 26.68, 26.98],
		['post', 26.98, 27.26],
		['every', 27.26, 27.64],
		['single', 27.64, 28.02],
		['week,', 28.02, 28.32],
		['no', 28.52, 28.76],
		['matter', 28.76, 29.18],
		['what.', 29.18, 30]
	];
	talk(timings.map(([text, start, end]) => [text, start - 20, end - 20]));
	const { repeat } = speechCleanupCandidates({
		items: timelineStore.items,
		tracks: timelineStore.tracks,
		fps: FPS,
		words: timelineTranscript(),
		quietRanges: () => [],
		sensitivity: 'balanced'
	});
	expect(repeat.map((candidate) => candidate.text)).toEqual([
		'You need to post every single week.'
	]);
});

it('re-lays out caption cues by words per line and turns on karaoke', async () => {
	talk([
		['one', 0.1, 0.3],
		['two', 0.4, 0.6],
		['three', 0.7, 0.9],
		['four', 1, 1.2],
		['five', 1.3, 1.5]
	]);
	expect(await run('captions.style', { wordsPerLine: 2, maxLines: 1 })).toMatchObject({ ok: true });
	const caption = timelineStore.items.find((item) => item.type === 'subtitle')!;
	expect(caption.cues?.map((cue) => cue.text)).toEqual(['one two', 'three four', 'five']);
	expect(await run('captions.style', { highlight: 'karaoke' })).toMatchObject({ ok: true });
	expect(timelineStore.itemById.get(caption.id)?.captionHighlightMode).toBe('karaoke');
	commandHistory.undo();
	expect(timelineStore.itemById.get(caption.id)?.captionHighlightMode).toBeUndefined();
});

it('keeps vertical captions to the line count the renderer will draw', async () => {
	talk([]);
	const words = 'welcome back to the channel. Today we are going to talk about shipping'
		.split(' ')
		.map((text, index) => ({ text, startSeconds: index * 0.3, endSeconds: index * 0.3 + 0.25 }));
	addGeneratedSubtitleItem('talk', words, undefined, { width: 1080, height: 1920 });
	expect(await run('captions.style', { wordsPerLine: null, maxLines: 2 })).toMatchObject({
		ok: true
	});
	const caption = timelineStore.items.find((item) => item.type === 'subtitle')!;
	// TikTok on 9:16: Anton at 81 px in a 756 px box holds about 18 characters a line.
	expect(caption.fontSize).toBe(81);
	expect(caption.transform?.width).toBe(756);
	const lines = caption.cues!.map((cue) => cue.text.split('\n'));
	expect(Math.max(...lines.map((cue) => cue.length))).toBeLessThanOrEqual(2);
	expect(Math.max(...lines.flat().map((line) => line.length))).toBeLessThanOrEqual(18);
	expect(lines.flat().join(' ')).toBe(words.map((word) => word.text).join(' '));
});

it('places vertical captions clear of the TikTok, Reels and Shorts interface', () => {
	expect(defaultCaptionStylePresetFor(1080, 1920, 'netflix')).toBe('tiktok');
	expect(defaultCaptionStylePresetFor(1920, 1080, 'youtube')).toBe('youtube');
	for (const preset of CAPTION_STYLE_PRESETS) {
		const {
			y = 0,
			width = 0,
			height = 0
		} = resolveCaptionStylePatch(preset, 1080, 1920).transform ?? {};
		const top = 960 + y - height / 2;
		const bottom = 960 + y + height / 2;
		const right = 540 + width / 2;
		// Bottom caption band starts at 78 %, the top bar ends at 10 %, actions start at 86 %.
		expect(bottom).toBeLessThanOrEqual(1920 * 0.78);
		expect(top).toBeGreaterThanOrEqual(1920 * 0.1);
		expect(right).toBeLessThanOrEqual(1080 * 0.86);
	}
});

it('reads a talk filmed by two cameras once, from the microphone', () => {
	const clip = { sourceFps: FPS, sourceStart: 0 };
	const shot = (id: string, mediaId: string, from: number) => ({
		...clip,
		id,
		type: 'video' as const,
		trackId: 'track-video-main',
		mediaId,
		label: id,
		from,
		durationInFrames: 3 * FPS,
		audioDetached: true,
		multicam: { groupId: 'group', angleId: mediaId }
	});
	timelineStore.setAll({
		fps: FPS,
		tracks: createDefaultTracks(),
		items: [
			shot('shot-1', 'camera-a', 0),
			shot('shot-2', 'camera-b', 3 * FPS),
			{
				...clip,
				id: 'microphone',
				type: 'audio',
				trackId: 'track-audio-main',
				mediaId: 'microphone-media',
				label: 'microphone',
				from: 0,
				durationInFrames: 6 * FPS,
				multicam: { groupId: 'group', angleId: 'microphone' }
			}
		]
	});
	expect(speechScopeClipIds('timeline')).toEqual(['microphone']);
	expect(speechScopeClipIds('clip', ['shot-2'])).toEqual(['microphone']);
});

it('puts an answer in a paragraph of its own, but not a breath inside a sentence', () => {
	talk([
		['How', 0, 0.4],
		['many?', 0.4, 1],
		['About', 1.6, 2],
		['fifty', 2.6, 3],
		['loaves.', 3, 3.5]
	]);
	expect(speechPlainText(timelineTranscript(), FPS)).toBe('How many?\n\nAbout fifty loaves.');
});

function cleanupOf(
	quiet: Array<{ start: number; end: number }>,
	language?: string,
	clipIds = speechScopeClipIds('timeline')
) {
	return speechCleanupCandidates({
		items: timelineStore.items,
		tracks: timelineStore.tracks,
		fps: FPS,
		words: timelineTranscript(),
		clipIds,
		quietRanges: () => quiet,
		language: () => language,
		sensitivity: 'aggressive'
	});
}

it.each([
	['pt', 'ligados por um cabo em cinco camadas uh até ao fim', ['uh']],
	[undefined, 'ligados por um cabo em cinco camadas uh até ao fim', ['uh']],
	['de', 'er baut um zwei uhr äh das haus', ['äh']],
	['en', 'and um we send it er over the cable', ['um', 'er']],
	[undefined, 'and um we send it over the cable', ['um']]
])('knows filler sounds from words in %s: %s', (language, text, fillers) => {
	talk(
		text
			.split(' ')
			.map((word, index): [string, number, number] => [word, index * 0.5, index * 0.5 + 0.3])
	);
	expect(cleanupOf([], language).filler.map((candidate) => candidate.text)).toEqual(fillers);
});

it('lists a sound between words that the transcript has no word for, and leaves the pause', () => {
	talk([
		['a', 0, 0.5],
		['fibra', 0.5, 1],
		['também', 6, 7],
		['pode', 7, 12]
	]);
	// "eee" from 2 to 3.4 s, and a click too short to matter at 4.5 s.
	const { sound, pause } = cleanupOf([
		{ start: 1, end: 2 },
		{ start: 3.4, end: 4.5 },
		{ start: 4.6, end: 6 }
	]);
	expect(sound.map(({ start, end, text }) => [start, end, text])).toEqual([
		[2, 3.4, 'fibra … também']
	]);
	expect(pause.map(({ start, end }) => [start, end])).toEqual([
		[1, 2],
		[3.4, 4.5],
		[4.6, 6]
	]);
});

it('leaves the end of a word alone when the transcript ends the word too early', () => {
	// Measured in a Portuguese lecture: "importante" sounds until the next word 0.4 s later, and
	// "também" for 0.35 s more before a false start that lasts until 3.43 s.
	talk([
		['importante', 0.2, 0.52],
		['também', 0.92, 1.36],
		['ou', 1.36, 1.6],
		['também', 1.6, 2.36],
		['pode', 4, 12]
	]);
	const { sound } = cleanupOf([{ start: 3.43, end: 4 }]);
	expect(sound.map(({ start, end, text }) => [start, end, text])).toEqual([
		[expect.closeTo(2.71, 1), expect.closeTo(3.43, 1), 'também … pode']
	]);
});

it('offers to cut clips that earlier cuts left without any words', async () => {
	talk([
		['Olá', 4, 4.5],
		['bom', 7.5, 8],
		['dia', 8, 12]
	]);
	expect((await run('speech.removeWords', { text: 'Olá' })).ok).toBe(true);
	const [lead] = timelineStore.items.filter((item) => item.type === 'video');
	const silent = cleanupOf([
		{ start: 0, end: 4 },
		{ start: 4.5, end: 7.5 }
	]);
	// One wait before the first word, across the cut.
	expect(silent.pause).toHaveLength(1);
	expect(
		silent.pause[0]!.parts.map(({ sourceItemId, start, end }) => [sourceItemId, start, end])
	).toEqual([
		[lead!.id, 0, 4],
		[expect.any(String), 4.5, 7.5]
	]);
	// A noise in the lead-in takes the whole clip, because nothing is said in it.
	const noisy = cleanupOf([
		{ start: 0, end: 2 },
		{ start: 3, end: 4 },
		{ start: 4.5, end: 7.5 }
	]);
	expect(noisy.sound.map(({ start, end }) => [start, end])).toEqual([[0, 4]]);
	applySpeechCleanup(noisy.sound);
	expect(timelineStore.items.some((item) => item.id === lead!.id)).toBe(false);
});
