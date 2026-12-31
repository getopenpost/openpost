/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- MCP receipts are JSON records checked against the contract. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { withShortIDs } from '#lib/editor-agent/short-ids.svelte.ts';
import { handleVideoAgentRequest } from '#lib/editor-agent/video-executor.svelte.ts';
import { editorSession } from '../editor.svelte.ts';
import { mediaPool } from '../media/pool.svelte.ts';
import { createDefaultTracks } from '../project/defaults.ts';
import type { Project, TimelineItem } from '../project/types.ts';
import { sequenceStore } from '../sequences/sequence-store.svelte.ts';
import { commandHistory } from '../timeline/commands/command-store.svelte.ts';
import { checkTimeline } from '../timeline/check-timeline.ts';
import { timelineStore } from '../timeline/stores/timeline-store.svelte.ts';
import { transcriptionService } from '../transcript/transcription-service.svelte.ts';
import type { SourceTranscript } from '../workspace-fs/source-transcripts.ts';
import { inspectorCommands } from './inspector-commands.ts';
import { placeTimelineCommand } from './place-commands.ts';
import { projectCommands } from './project-commands.ts';
import { editorCommands } from './registry.ts';
import { speechCommands } from './speech-commands.ts';
import { createTemplateCommand } from './template-create-command.ts';

const FPS = 30;
const SPOKEN = 'So the the pro plan costs nine dollars a month. That is it for now.'.split(' ');

/** One word every half second, 0.4 s long. */
// SAFETY: reading words by number uses only the recording's id and its words.
const transcript = {
	schemaVersion: 1,
	mediaId: 'take',
	words: SPOKEN.map((text, index) => ({
		text,
		startSeconds: index / 2,
		endSeconds: index / 2 + 0.4
	}))
} as SourceTranscript;

function media(id: string, fileName: string, duration: number): MediaMetadata {
	return {
		id,
		fileName,
		storageType: 'handle',
		fileSize: 1,
		mimeType: 'video/mp4',
		duration,
		width: 1920,
		height: 1080,
		fps: FPS,
		codec: 'avc',
		bitrate: 0,
		hasAudio: true,
		tags: []
	};
}

let unregister: () => void;

beforeEach(() => {
	unregister = editorCommands.register([
		...speechCommands,
		placeTimelineCommand,
		createTemplateCommand,
		...projectCommands.filter(({ id }) => id === 'template.place')
	]);
	const tracks = createDefaultTracks();
	const seconds = SPOKEN.length / 2;
	const items: TimelineItem[] = [
		{
			id: 'talk',
			type: 'video',
			trackId: 'track-video-main',
			mediaId: 'take',
			label: 'Talk',
			from: 0,
			durationInFrames: seconds * FPS,
			sourceFps: FPS,
			sourceStart: 0,
			sourceEnd: seconds * FPS,
			sourceDuration: seconds * FPS
		}
	];
	sequenceStore.load({ tracks, items }, { width: 1920, height: 1080, fps: FPS });
	timelineStore.setAll({ fps: FPS, tracks, items });
	mediaPool.loadAll([media('take', 'take.mp4', seconds), media('price', 'price.mp4', 60)]);
	editorSession.project = {
		id: 'numbers',
		name: 'Numbers',
		description: '',
		createdAt: 0,
		updatedAt: 0,
		duration: 0,
		metadata: { width: 1920, height: 1080, fps: FPS },
		timeline: { tracks, items }
	} satisfies Project;
	editorSession.loading = false;
	vi.spyOn(transcriptionService, 'hydrateSourceTranscript').mockResolvedValue(transcript);
	vi.spyOn(transcriptionService, 'storedTranscript').mockImplementation((mediaId) =>
		mediaId === 'take' ? transcript : undefined
	);
});

afterEach(() => {
	vi.restoreAllMocks();
	unregister();
	sequenceStore.reset();
	timelineStore.__resetForTesting();
	mediaPool.clear();
	commandHistory.clearHistory();
	editorSession.project = null;
});

function ask(operation: string, args: Record<string, unknown> = {}) {
	return handleVideoAgentRequest({
		id: crypto.randomUUID(),
		operation,
		status: 'running',
		arguments: { project_id: 'numbers', ...args }
	});
}
const edit = (...actions: Record<string, unknown>[]) => ask('video_edit', { actions });

it('cuts words by number, reports what meets, and keeps every other number', async () => {
	expect(await ask('transcript_inspect')).toMatchObject({
		word_count: 15,
		words: [
			'0.0-4.9 | 1:So 2:the 3:the 4:pro 5:plan 6:costs 7:nine 8:dollars 9:a 10:month.',
			'5.0-7.4 | 11:That 12:is 13:it 14:for 15:now.'
		]
	});

	const receipt = await edit({ kind: 'speech.removeWords', args: { words: '2, 11-13' } });
	expect(receipt).toMatchObject({
		status: 'committed',
		results: [
			{
				removedCount: 4,
				joins: [
					expect.stringMatching(/\| 1:So \| 3:the 4:pro 5:plan$/),
					expect.stringMatching(/\| 8:dollars 9:a 10:month\. \| 14:for 15:now\.$/)
				]
			}
		]
	});

	expect(await ask('transcript_inspect')).toMatchObject({
		word_count: 11,
		words: [
			expect.stringMatching(/\| 1:So 3:the 4:pro .* 10:month\.$/),
			expect.stringMatching(/\| 14:for 15:now\.$/)
		]
	});
	await expect(edit({ kind: 'speech.removeWords', args: { words: '11-13' } })).rejects.toThrow(
		/may be cut already/
	);
});

it('reads every number in one request as it was before that request', async () => {
	let words = transcript.words;
	vi.mocked(transcriptionService.storedTranscript).mockImplementation((mediaId) =>
		mediaId === 'take' ? { ...transcript, words } : undefined
	);
	vi.spyOn(transcriptionService, 'saveCorrectedWords').mockImplementation(
		async (_mediaId, corrected) => {
			words = corrected;
			return { ...transcript, words };
		}
	);
	const receipt = await edit(
		{ kind: 'speech.correctWords', args: { words: '7-8', text: '$9' } },
		{ kind: 'speech.removeWords', args: { words: '2, 11-13' } },
		{ kind: 'timeline.place', args: { entries: [{ media: 'price.mp4', words: '14-15' }] } }
	);
	expect(receipt.results).toMatchObject([
		{ renumbered: expect.stringMatching(/next request.*after 8.*1 lower/) },
		{
			joins: [
				expect.stringMatching(/\| 1:So \| 3:the 4:pro 5:plan$/),
				expect.stringMatching(/\| 7:\$9 8:a 9:month\. \| 13:for 14:now\.$/)
			]
		},
		{ kind: 'timeline.place' }
	]);
	// "for" is spoken at 6.5 s of the recording, and 0.4 s and 1.4 s before it are gone.
	expect(timelineStore.items.find((item) => item.mediaId === 'price')?.from).toBe(195 - 12 - 42);

	// The next request counts the corrected words.
	expect(await edit({ kind: 'speech.removeWords', args: { words: '13' } })).toMatchObject({
		results: [{ removedCount: 1 }]
	});
	expect((await ask('transcript_inspect')).words).toEqual([
		expect.stringMatching(/9:month\.$/),
		expect.stringMatching(/\| 14:now\.$/)
	]);
});

it('goes on with the request when there was nothing to clean up', async () => {
	const receipt = await edit(
		{ kind: 'speech.removeFillers', args: {} },
		{ kind: 'speech.removeWords', args: { words: '2' } }
	);
	expect(receipt).toMatchObject({
		status: 'committed',
		results: [{ removedCount: 0 }, { removedCount: 1 }]
	});
});

it('places a clip while words are spoken, where the cuts moved them', async () => {
	const receipt = await edit(
		{ kind: 'speech.removeWords', args: { words: '2' } },
		{
			kind: 'timeline.place',
			args: { entries: [{ media: 'price.mp4', words: '6-8' }] }
		}
	);
	expect(receipt.status).toBe('committed');
	const placed = timelineStore.items.find((item) => item.mediaId === 'price')!;
	const main = timelineStore.items.filter((item) => item.mediaId === 'take');
	const removed = SPOKEN.length * 15 - main.reduce((sum, item) => sum + item.durationInFrames, 0);
	// Words 6 to 8 are spoken from 2.5 s to 3.9 s of the recording.
	expect(removed).toBeGreaterThan(0);
	expect(placed).toMatchObject({ from: 75 - removed, durationInFrames: 42 });
});

it('says what is wrong with a placement on words', async () => {
	const place = (entry: Record<string, unknown>) =>
		edit({ kind: 'timeline.place', args: { entries: [{ media: 'price.mp4', ...entry }] } });
	await expect(place({ words: '90' })).rejects.toThrow(/entries\[0\]: No word .* number 90/);
	await expect(place({ words: '6-8', at: { seconds: 1 } })).rejects.toThrow(
		/words already says when/
	);
	expect(timelineStore.items).toHaveLength(1);
});

describe('a graphic that follows the speech', () => {
	const place = (entry: Record<string, unknown>) =>
		edit({ kind: 'timeline.place', args: { entries: [{ media: 'price.mp4', ...entry }] } });
	/** The clips of the graphic in order: start, length, source second and speed. */
	const graphic = () =>
		timelineStore.items
			.filter((item) => item.mediaId === 'price')
			.sort((a, b) => a.from - b.from)
			.map((item) => ({
				from: item.from,
				end: item.from + item.durationInFrames,
				source: Math.round(((item.sourceStart ?? 0) / FPS) * 10) / 10,
				speed: item.speed ?? 1,
				trackId: item.trackId
			}));

	it('puts the moments of a file on their words, wherever cuts moved them', async () => {
		await edit({ kind: 'speech.removeWords', args: { words: '2' } });
		const removed =
			SPOKEN.length * 15 -
			timelineStore.items.reduce((sum, item) => sum + item.durationInFrames, 0);
		const receipt = await place({
			out: 4,
			cues: [
				{ seconds: 1, word: 5 },
				{ seconds: 3, word: 13 }
			]
		});
		// Word 5 starts at 2 s of the recording and word 13 at 6 s.
		const [five, thirteen] = [60 - removed, 180 - removed];
		const parts = graphic();
		expect(parts.find(({ from }) => from === five)).toMatchObject({ source: 1 });
		expect(parts.find(({ from }) => from === thirteen)).toMatchObject({ source: 3, speed: 1 });
		// It starts at its own pace before the first word and ends a second after the last.
		expect(parts[0]).toMatchObject({ from: five - 30, source: 0, speed: 1 });
		expect(parts.at(-1)!.end).toBe(thirteen + 30);
		for (const [index, part] of parts.entries()) {
			expect(part.from).toBe(index === 0 ? five - 30 : parts[index - 1]!.end);
			expect(part.trackId).toBe(parts[0]!.trackId);
		}
		// Two seconds of the file in four of speech: it moves near its own pace, then waits.
		const between = parts.filter(({ from }) => from >= five && from < thirteen);
		expect(between).toHaveLength(2);
		expect(between[0]!.speed).toBeGreaterThan(0.75);
		expect(between[1]!.speed).toBeCloseTo(0.1, 5);

		expect(receipt).toMatchObject({
			results: [{ entries: [{ name: 'price.mp4', clips: 4 }] }]
		});
		expect(timelineStore.items.filter((item) => item.type === 'audio')).toEqual([]);
		commandHistory.undo();
		expect(graphic()).toEqual([]);
	});

	it('lets a short video wait on its last picture until the words end', async () => {
		mediaPool.loadAll([media('take', 'take.mp4', 7.5), media('price', 'price.mp4', 1)]);
		await place({ words: '3-10', fade_in: 0.1, fade_out: 0.2 });
		const parts = graphic();
		// Words 3 to 10 are spoken from 1 s to 4.9 s.
		expect(parts[0]).toMatchObject({ from: 30, source: 0 });
		expect(parts.at(-1)!.end).toBe(147);
		expect(parts.at(-1)!.speed).toBeCloseTo(0.1, 5);
		const clips = timelineStore.items
			.filter((item) => item.mediaId === 'price')
			.sort((a, b) => a.from - b.from);
		// Only the ends of the graphic fade, not the places where its clips meet.
		expect(clips.map((clip) => clip.fadeIn ?? 0)).toEqual([0.1, ...clips.slice(1).map(() => 0)]);
		expect(clips.map((clip) => clip.fadeOut ?? 0)).toEqual([...clips.slice(1).map(() => 0), 0.2]);
	});

	it('stays until the next graphic on its track when that one starts within a second', async () => {
		// Words 1-2 end at 0.9 s, 4 starts at 1.5 s. Words 4-5 end at 2.4 s, 9 starts at 4 s.
		await edit({
			kind: 'timeline.place',
			args: {
				entries: [
					{ media: 'price.mp4', words: '1-2', track: 'V2' },
					{ media: 'price.mp4', words: '4-5', track: 'V2' },
					{ media: 'price.mp4', words: '9', track: 'V2' }
				]
			}
		});
		const parts = graphic();
		const [first, second, third] = parts;
		expect(parts).toHaveLength(3);
		expect(first).toMatchObject({ from: 0, end: 45 });
		expect(second!.from).toBe(45);
		expect(second!.end).toBeLessThan(80);
		expect(third!.from).toBe(120);
	});

	it('says which moment cannot land', async () => {
		const cue = (seconds: number, word: number) => ({ seconds, word });
		await expect(place({ cues: [cue(3, 5), cue(1, 9)] })).rejects.toThrow(
			/entries\[0\]: cue 1s must come after cue 3s/
		);
		await expect(place({ cues: [cue(0, 5), cue(30, 6)] })).rejects.toThrow(/too close together/);
		await expect(place({ cues: [cue(61, 5)] })).rejects.toThrow(/not in the part that plays/);
		await expect(place({ cues: [cue(1, 90)] })).rejects.toThrow(/number 90/);
		await expect(place({ words: '3-6', cues: [cue(1, 9)] })).rejects.toThrow(/not among words/);
		await expect(place({ cues: [cue(1, 5)], rate: 2 })).rejects.toThrow(/leave out rate/);
		expect(timelineStore.items).toHaveLength(1);
	});
});

it('places a title when words are spoken', async () => {
	const made = await edit({
		kind: 'template.create',
		args: {
			name: 'Title',
			durationSeconds: 1,
			layers: [{ type: 'shape', shape: 'rectangle', name: 'Card', fill: '#ffffff' }]
		}
	});
	expect(made.status).toBe('committed');
	const compositionId = sequenceStore.compositions[0]!.id;
	await edit({ kind: 'template.place', args: { compositionId, words: '12' } });
	const placed = timelineStore.items.filter((item) => item.type === 'composition');
	expect(placed.map(({ from }) => from)).toEqual([165]);
	await expect(edit({ kind: 'template.place', args: { compositionId } })).rejects.toThrow(
		/either frame or words/
	);
});

it('makes a pause as long as asked, with the quiet the recording already has', async () => {
	// Word 10 sounds until 4.7 s although its time says 4.9 s, and word 11 starts at 5.1 s.
	vi.mocked(transcriptionService.storedTranscript).mockReturnValue({
		...transcript,
		speechRanges: [
			{ start: 0, end: 4.7 },
			{ start: 5.1, end: 7.4 }
		]
	});
	const pause = (seconds: number) =>
		edit({ kind: 'speech.addPauses', args: { pauses: [{ afterWord: 10, seconds }] } });
	const length = () =>
		Math.max(...timelineStore.items.map((item) => item.from + item.durationInFrames));
	const before = length();

	expect(await pause(1)).toMatchObject({
		results: [{ addedSeconds: 0.6, pauses: [{ seconds: 1, between: expect.any(String) }] }]
	});
	expect(length() - before).toBe(18);

	// Asking for less than people already hear changes nothing and says so.
	expect(await pause(0.5)).toMatchObject({
		results: [{ addedSeconds: 0, pauses: [{ unchanged: 'already this long' }] }]
	});
	expect(length() - before).toBe(18);
});

it.each([
	['pt', true, 'parakeet-tdt-v3'],
	['ja', true, 'whisper-base'],
	['pt', false, 'whisper-base']
])('picks the best speech model for %s, with WebGPU %s', async (language, webgpu, model) => {
	vi.stubGlobal('navigator', { ...globalThis.navigator, gpu: webgpu ? {} : undefined });
	const enqueue = vi.spyOn(transcriptionService, 'enqueue').mockResolvedValue({
		sourceItemId: 'talk',
		subtitleItemId: null,
		coverage: null
	});
	await edit({ kind: 'speech.transcribe', args: { language } });
	expect(enqueue.mock.calls.map(([, selection]) => selection.model)).toEqual([model]);
	await edit({ kind: 'speech.transcribe', args: { language, model: 'whisper-small' } });
	expect(enqueue.mock.lastCall![1].model).toBe('whisper-small');
	vi.unstubAllGlobals();
});

it('reports a leftover of a cut in which nothing is said, but not a short word', () => {
	const piece = (id: string, from: number, sourceStart: number, frames: number) => ({
		...timelineStore.items[0]!,
		id,
		from,
		durationInFrames: frames,
		sourceStart,
		sourceEnd: sourceStart + frames
	});
	// Word 3 is spoken from frame 30 to 42, the quiet after it lasts until frame 45.
	const report = checkTimeline({
		items: [piece('quiet', 0, 42, 3), piece('word', 3, 60, 12), piece('rest', 15, 90, 90)],
		tracks: timelineStore.tracks,
		fps: FPS,
		canvasWidth: 1920,
		canvasHeight: 1080,
		mediaEntries: new Map(),
		transcriptWordsByMedia: new Map([['take', transcript.words]]),
		checks: ['short_clips'],
		limits: { min_clip_frames: 1 }
	});
	expect(report.findings.map(({ item_ids, fix }) => [item_ids, fix?.command])).toEqual([
		[['quiet'], 'clip.rippleDelete']
	]);
});

it('improves every voice clip at once and leaves the music alone', async () => {
	const remove = editorCommands.register(inspectorCommands);
	const music = {
		...timelineStore.items[0]!,
		id: 'music',
		type: 'audio' as const,
		trackId: 'track-audio-main',
		mediaId: 'price'
	};
	timelineStore.setAll({
		fps: FPS,
		tracks: timelineStore.tracks,
		items: [...timelineStore.items, music]
	});
	await edit({ kind: 'speech.removeWords', args: { words: '6-8' } });
	await edit({ kind: 'audio.enhanceVoice', args: { scope: 'timeline', enabled: true } });
	const enhanced = (mediaId: string) =>
		timelineStore.items
			.filter((item) => item.mediaId === mediaId)
			.map((item) => item.audioEnhanceVoice !== undefined);
	expect(enhanced('take')).toEqual([true, true]);
	expect(enhanced('price')).not.toContain(true);
	// Already on is no reason to stop the actions after it.
	const again = await edit(
		{ kind: 'audio.enhanceVoice', args: { scope: 'timeline', enabled: true } },
		{ kind: 'speech.removeWords', args: { words: '1' } }
	);
	expect(again.status).toBe('committed');
	remove();
});

// An agent reads every reply again in each later request, so a few long ones made a video cost
// three times as much. These are the ones every video needs.
it('keeps the replies every video needs short', async () => {
	const size = async (operation: string, args: Record<string, unknown>) => {
		const request = {
			id: crypto.randomUUID(),
			operation,
			status: 'running',
			arguments: { project_id: 'numbers', ...args }
		};
		return JSON.stringify(await withShortIDs(request, handleVideoAgentRequest)).length;
	};
	const editSize = (...actions: Record<string, unknown>[]) => size('video_edit', { actions });
	expect(await size('transcript_inspect', {})).toBeLessThan(SPOKEN.length * 20);
	expect(await editSize({ kind: 'speech.removeWords', args: { words: '2, 11-13' } })).toBeLessThan(
		450
	);
	const entries = [{ media: 'price.mp4', words: '6-8' }];
	expect(await editSize({ kind: 'timeline.place', args: { entries } })).toBeLessThan(450);
	expect(await size('editor_commands', { query: 'speech' })).toBeLessThan(4_500);
});

describe('repeats', () => {
	const SAID =
		'The baker opens at dawn. The baker opens at dawn every day. The old oven burns oak wood. The old oven burns pine wood. Bread is ready.'.split(
			' '
		);

	beforeEach(() => {
		// SAFETY: reading words by number uses only the recording's id and its words.
		const takes = {
			schemaVersion: 1,
			mediaId: 'take',
			speechRanges: [{ start: 0, end: 60 }],
			words: SAID.map((text, index) => ({
				text,
				startSeconds: index / 2,
				endSeconds: index / 2 + 0.4
			}))
		} as SourceTranscript;
		vi.mocked(transcriptionService.hydrateSourceTranscript).mockResolvedValue(takes);
		vi.mocked(transcriptionService.storedTranscript).mockImplementation((mediaId) =>
			mediaId === 'take' ? takes : undefined
		);
		const frames = SAID.length * 15;
		const [talk] = timelineStore.items;
		timelineStore.setAll({
			fps: FPS,
			tracks: timelineStore.tracks,
			items: [{ ...talk!, durationInFrames: frames, sourceEnd: frames, sourceDuration: frames }]
		});
	});

	const spokenNow = async () =>
		z
			.array(z.string())
			.parse((await ask('transcript_inspect')).words)
			.flatMap((line) => line.split(' | ')[1]!.split(' '))
			.map((word) => word.split(':')[1])
			.join(' ');

	it('shows the takes that need a choice side by side, with their word numbers', async () => {
		const receipt = await edit({ kind: 'speech.suggestCleanup', args: {} });
		expect(receipt.results).toMatchObject([
			{
				sure: { repeats: { count: 1 } },
				undecided: 1,
				takes: [
					{
						at: 6,
						goes: ['13-18 The old oven burns oak wood. (only said here: oak)'],
						stays: '19-24 The old oven burns pine wood.'
					}
				]
			}
		]);
	});

	it('cuts what is sure and leaves the doubtful take', async () => {
		const receipt = await edit({ kind: 'speech.removeRepeats', args: {} });
		expect(receipt.results).toMatchObject([{ removedCount: 1, undecided: 1 }]);
		expect(await spokenNow()).toBe(SAID.slice(5).join(' '));
	});

	it('takes the choices of an agent in one edit', async () => {
		const receipt = await edit({
			kind: 'speech.cleanup',
			args: { keep: '1-5', remove: '6-11, 13-18' }
		});
		expect(receipt.status).toBe('committed');
		expect(receipt.results).toEqual([
			expect.not.objectContaining({ undecided: expect.anything() })
		]);
		expect(await spokenNow()).toBe(
			'The baker opens at dawn. day. The old oven burns pine wood. Bread is ready.'
		);
		commandHistory.undo();
		expect(await spokenNow()).toBe(SAID.join(' '));
	});

	it('refuses a word that should both stay and go', async () => {
		await expect(
			edit({ kind: 'speech.cleanup', args: { keep: '1-5', remove: '5-6' } })
		).rejects.toThrow(/Word 5 is in remove and in keep/);
	});
});

it('answers a long transcription with a sample and what to do next', async () => {
	const words = Array.from({ length: 1_200 }, (_, index) => ({
		text: `word${index}`,
		startSeconds: index / 100,
		endSeconds: index / 100 + 0.008
	}));
	vi.mocked(transcriptionService.storedTranscript).mockImplementation((mediaId) =>
		mediaId === 'take' ? { ...transcript, words } : undefined
	);
	// SAFETY: the command reads only the coverage of a finished job.
	const finished = { transcript, coverage: null } as never;
	vi.spyOn(transcriptionService, 'enqueue').mockResolvedValue(finished);
	const receipt = await edit({ kind: 'speech.transcribe', args: { language: 'pt' } });
	expect(receipt.results).toMatchObject([
		{ next_step: expect.stringMatching(/speech\.suggestCleanup/) }
	]);
	expect(JSON.stringify(receipt.results).length).toBeLessThan(3_000);
});
