/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- MCP receipts are JSON records checked against the contract. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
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

it('times a diagram by the words it explains, where the cuts moved them', async () => {
	const box = { type: 'shape', shape: 'rectangle', fill: '#ffffff' };
	const receipt = await edit(
		{ kind: 'speech.removeWords', args: { words: '2' } },
		{
			kind: 'template.create',
			args: {
				name: 'Plan',
				words: '4-10',
				layers: [
					{ ...box, name: 'Card' },
					{
						...box,
						name: 'Price',
						start: 'w6',
						end: 'w8+0.3',
						keyframes: [
							{ at: 'w7', opacity: 0 },
							{ at: 'w7+0.2', opacity: 1 }
						]
					}
				]
			}
		}
	);
	expect(receipt.status).toBe('committed');
	const removed =
		SPOKEN.length * 15 -
		timelineStore.items
			.filter((item) => item.mediaId === 'take')
			.reduce((sum, item) => sum + item.durationInFrames, 0);
	const placed = timelineStore.items.find((item) => item.type === 'composition')!;
	// Words 4 to 10 are spoken from 1.5 s to 4.9 s of the recording, word 6 at 2.5 s.
	expect(placed).toMatchObject({ from: 45 - removed, durationInFrames: 102 });
	const price = sequenceStore.compositionById
		.get(placed.compositionId!)!
		.items.find(({ label }) => label === 'Price');
	expect(price).toMatchObject({ from: 30, durationInFrames: 39 });
	expect(price!.keyframes!.opacity!.frames).toEqual([15, 21]);
});

it('rebuilds a diagram on the same words without placing it twice', async () => {
	const plan = {
		name: 'Plan',
		words: '4-10',
		layers: [{ type: 'shape', shape: 'rectangle', name: 'Card', fill: '#ffffff' }]
	};
	const made = await edit({ kind: 'template.create', args: plan });
	expect(made.status).toBe('committed');
	const compositionId = sequenceStore.compositions[0]!.id;
	await edit({ kind: 'template.create', args: { ...plan, replaces: compositionId } });
	expect(timelineStore.items.filter((item) => item.type === 'composition')).toHaveLength(1);
	await edit({ kind: 'template.place', args: { compositionId, words: '12' } });
	expect(
		timelineStore.items.filter((item) => item.type === 'composition').map(({ from }) => from)
	).toEqual([45, 165]);
});

it('says what is wrong with a diagram on words', async () => {
	const create = (args: Record<string, unknown>) =>
		edit({
			kind: 'template.create',
			args: {
				name: 'Plan',
				layers: [{ type: 'shape', shape: 'rectangle', name: 'Card', start: 'w3' }],
				...args
			}
		});
	await expect(create({ words: '90' })).rejects.toThrow(/No word .* number 90/);
	await expect(create({ words: '4-10' })).rejects.toThrow(/w3 is spoken before the block starts/);
	await expect(create({ durationSeconds: 3 })).rejects.toThrow(/w3 needs words/);
	await expect(create({ layers: [{ type: 'text', name: 'A', text: 'A' }] })).rejects.toThrow(
		/durationSeconds or words/
	);
	expect(timelineStore.items).toHaveLength(1);
});

it.each([
	['pt', true, 'parakeet-tdt-v3'],
	['ja', true, 'whisper-base'],
	['pt', false, 'whisper-base']
])('picks the best speech model for %s, with WebGPU %s', async (language, webgpu, model) => {
	vi.stubGlobal('navigator', { ...globalThis.navigator, gpu: webgpu ? {} : undefined });
	const enqueue = vi.spyOn(transcriptionService, 'enqueue').mockResolvedValue({
		transcript,
		coverage: null
	} as never);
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
