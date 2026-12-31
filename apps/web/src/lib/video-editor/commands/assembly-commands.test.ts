import { afterEach, beforeEach, expect, it } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { analysisJobKey, savePersistedAnalysis } from '#lib/editor-agent/analysis-jobs.ts';
import { resolveEditorShortcuts } from '@openpost/editor-shared/settings';
import { mediaPool } from '../media/pool.svelte.ts';
import { createDefaultTracks } from '../project/defaults.ts';
import type { TimelineItem } from '../project/types.ts';
import { sequenceStore } from '../sequences/sequence-store.svelte.ts';
import { transitionsStore } from '../timeline/actions/transitions-store.svelte.ts';
import { commandHistory } from '../timeline/commands/command-store.svelte.ts';
import { timelineStore as store } from '../timeline/stores/timeline-store.svelte.ts';
import { assembleCommand, assemblyCommands } from './assembly-commands.ts';
import { EditorCommandRegistry } from './registry.ts';

const registry = new EditorCommandRegistry(() => resolveEditorShortcuts({}));
registry.register(assemblyCommands);

function media(patch: Partial<MediaMetadata> & { id: string; fileName: string }): MediaMetadata {
	return {
		storageType: 'handle',
		fileSize: 1,
		mimeType: 'video/mp4',
		duration: 600,
		width: 1920,
		height: 1080,
		fps: 30,
		codec: 'avc',
		bitrate: 0,
		hasAudio: true,
		tags: [],
		...patch
	};
}

function reset(): void {
	sequenceStore.reset();
	store.__resetForTesting();
	transitionsStore.setAll([]);
	mediaPool.clear();
	commandHistory.clearHistory();
}

beforeEach(() => {
	reset();
	sequenceStore.load(
		{ tracks: createDefaultTracks(), items: [] },
		{ width: 1920, height: 1080, fps: 30 }
	);
	mediaPool.loadAll([
		media({ id: 'take', fileName: 'take.mp4' }),
		media({
			id: 'mix',
			fileName: 'mix.mp3',
			mimeType: 'audio/mpeg',
			duration: 100,
			width: 0,
			height: 0,
			fps: 0,
			codec: ''
		})
	]);
});
afterEach(reset);

async function assemble(args: Parameters<typeof registry.invoke>[1]) {
	return registry.invoke('timeline.assemble', args);
}
const ofType = (type: TimelineItem['type']) =>
	store.items.filter((item) => item.type === type).sort((a, b) => a.from - b.from);
const timers = () => ofType('text').filter((item) => item.timer);

it('says whether the clips themselves are heard', async () => {
	const clip = { media: 'take.mp4', in: 10, seconds: 20 };
	const slate = { slate: '#000000', seconds: 5 };
	expect(await assemble({ segments: [{ ...clip, sound: 1 }, slate] })).toMatchObject({
		clipSound: 'on'
	});
	expect(
		await assemble({
			mode: 'replace',
			segments: [
				{ ...clip, sound: 0.5 },
				{ ...clip, sound: 0 }
			]
		})
	).toMatchObject({ clipSound: 'in some clips' });
});

it('leaves the sound of the clips on unless the edit brings music', async () => {
	const clip = { media: 'take.mp4', in: 10, seconds: 20 };
	expect(await assemble({ segments: [clip] })).toMatchObject({ clipSound: 'on' });
	expect(
		await assemble({ mode: 'replace', segments: [clip], defaults: { sound: 0 } })
	).toMatchObject({ clipSound: 'off' });
	expect(
		await assemble({ mode: 'replace', segments: [clip], music: [{ media: 'mix.mp3' }] })
	).toMatchObject({ clipSound: 'off' });
});

it('puts a black and white preview of the same moment before each exercise', async () => {
	const result = await assemble({
		defaults: { media: 'take.mp4', preview: 15 },
		segments: [
			{ name: 'Warm-up', in: 10, out: 20, preview: false },
			{ name: 'Squat', in: 100, seconds: 45 },
			{ name: 'Lunge', in: 200, seconds: 45 }
		]
	});
	expect(result).toMatchObject({
		ok: true,
		durationSeconds: 130,
		clipSound: 'in some clips',
		warnings: []
	});

	const clips = ofType('video');
	expect(clips.map((clip) => [clip.from, clip.durationInFrames, clip.sourceStart])).toEqual([
		[0, 300, 300],
		[300, 450, 3000],
		[750, 1350, 3000],
		[2100, 450, 6000],
		[2550, 1350, 6000]
	]);
	expect(clips.map((clip) => (clip.effects ?? []).length > 0)).toEqual([
		false,
		true,
		false,
		true,
		false
	]);
	expect(clips.map((clip) => clip.volume)).toEqual([1, 0, 1, 0, 1]);
	expect(timers().map((timer) => [timer.from, timer.durationInFrames])).toEqual([
		[300, 450],
		[750, 1350],
		[2100, 450],
		[2550, 1350]
	]);
	expect(store.markers.map((marker) => [marker.frame, marker.label])).toEqual([
		[0, 'Warm-up'],
		[300, 'Squat'],
		[2100, 'Lunge']
	]);

	commandHistory.undo();
	expect(store.items).toHaveLength(0);
});

it('gives every segment the shared length unless it has its own', async () => {
	await assemble({
		defaults: { media: 'take', seconds: 40, preview: 20 },
		segments: [
			{ name: 'Warm-up', in: 10, out: 25, preview: false },
			{ name: 'Squat', in: 100 },
			{ name: 'Round 2', slate: '#000000', seconds: 30 },
			{ name: 'Lunge', in: 200, seconds: 30 }
		]
	});
	expect(ofType('video').map((clip) => [clip.sourceStart, clip.durationInFrames])).toEqual([
		[300, 450],
		[3000, 600],
		[3000, 1200],
		[6000, 600],
		[6000, 900]
	]);
});

it('repeats the countdown over one uncut take', async () => {
	await assemble({
		segments: [{ media: 'take', in: 60, seconds: 100, timer: { every: 45 } }]
	});
	expect(ofType('video')).toHaveLength(1);
	expect(timers().map((timer) => [timer.from, timer.durationInFrames])).toEqual([
		[0, 1350],
		[1350, 1350],
		[2700, 300]
	]);
	// Trimming the long clip must leave the countdowns alone.
	expect(timers().every((timer) => timer.linkedGroupId === undefined)).toBe(true);
});

type MotionPart = readonly [kind: 'steady' | 'still', start: number, end: number];

/** Saves what `media_parts` found in the ten-minute recording. */
async function studyTake(parts: readonly MotionPart[]): Promise<void> {
	const take = mediaPool.get('take');
	if (!take) throw new Error('the recording is missing');
	await savePersistedAnalysis('media_parts', 'take', analysisJobKey(take), {
		range: { start: 0, end: 600 },
		sampleSeconds: 1,
		parts: parts.map(([kind, start, end]) => ({
			kind,
			start,
			end,
			settled: { start, end },
			pauses: [],
			drift: []
		}))
	});
}

/** Agents prepare a command before they run it; that is when the study is read. */
async function assembleAsAgent(raw: Parameters<typeof assemble>[0]) {
	const args = assembleCommand.args?.parse(raw);
	if (!args) throw new Error('the command takes no arguments');
	await assembleCommand.prepare?.(args);
	return assembleCommand.run({ source: 'agent' }, args);
}

it('points out stretches of a studied recording where nobody moves', async () => {
	await studyTake([
		['steady', 0, 200],
		['still', 200, 220],
		['steady', 220, 400],
		['still', 400, 404],
		['steady', 404, 600]
	]);
	expect(
		await assembleAsAgent({
			segments: [{ name: 'Work', media: 'take.mp4', in: 60, seconds: 500, timer: { every: 45 } }]
		})
	).toMatchObject({
		ok: true,
		warnings: [expect.stringContaining('"Work" uses 200.0 to 220.0 s of "take.mp4"')]
	});
	expect(
		await assembleAsAgent({
			mode: 'replace',
			segments: [
				{ name: 'Before', media: 'take.mp4', in: 60, out: 200 },
				{ name: 'After', media: 'take.mp4', in: 220, out: 560 }
			]
		})
	).toMatchObject({ ok: true, warnings: [] });
});

it('points out an exercise of a studied recording that the edit skips', async () => {
	await studyTake([
		['steady', 0, 50],
		['steady', 100, 150],
		['still', 150, 200],
		['steady', 200, 250],
		// Shorter than any clip in the edit, so it could not be used.
		['steady', 260, 275],
		['steady', 300, 350],
		['steady', 400, 450],
		['steady', 500, 550]
	]);
	const exercise = (start: number) => ({ media: 'take.mp4', in: start, seconds: 40 });
	const skipped = await assembleAsAgent({ segments: [105, 305, 405].map(exercise) });
	expect(skipped).toMatchObject({
		ok: true,
		warnings: [expect.stringContaining('200.0 to 250.0 s')]
	});
	expect(
		await assembleAsAgent({ mode: 'replace', segments: [105, 205, 305, 405].map(exercise) })
	).toMatchObject({ ok: true, warnings: [] });
	// A few highlights leave most of the recording out on purpose.
	expect(
		await assembleAsAgent({ mode: 'replace', segments: [5, 505].map(exercise) })
	).toMatchObject({ ok: true, warnings: [] });
});

it('fills the music range from the chosen point of a mix and repeats it', async () => {
	await assemble({
		segments: [
			{ name: 'Work', media: 'take', in: 0, seconds: 150 },
			{ name: 'Rest', media: 'take', in: 200, seconds: 30 }
		],
		music: [{ media: 'mix.mp3', in: 20, to: 'Rest', crossfade: 2, volume: 0.5 }]
	});
	const songs = ofType('audio');
	expect(songs.map((song) => [song.from, song.durationInFrames, song.volume])).toEqual([
		[0, 2400, 0.5],
		[2340, 2160, 0.5]
	]);
	expect(songs.every((song) => (song.sourceStart ?? 0) > 0)).toBe(true);
	expect(songs.at(-1)!.from + songs.at(-1)!.durationInFrames).toBe(4500);
});

it('joins clips with a transition and dips through black next to a slate', async () => {
	const result = await assemble({
		defaults: { media: 'take', transition: { type: 'fade', seconds: 1 } },
		segments: [
			{ in: 10, seconds: 10 },
			{ in: 100, seconds: 10 },
			{ slate: '#000000', seconds: 5, text: 'ROUND 2' },
			{ in: 200, seconds: 10 }
		]
	});
	expect(result).toMatchObject({ ok: true, warnings: [] });
	expect(transitionsStore.list).toHaveLength(1);
	expect(transitionsStore.list[0]).toMatchObject({ presentation: 'fade', durationInFrames: 30 });
	const [, before, after] = ofType('video');
	expect(before).toMatchObject({ fadeOut: 0.5 });
	expect(after).toMatchObject({ fadeIn: 0.5 });
	expect(ofType('shape')[0]).toMatchObject({ fadeIn: 0.5, fadeOut: 0.5 });
});

it('reports every problem once and changes nothing', async () => {
	const result = await assemble({
		defaults: { transition: { type: 'sparkle' } },
		segments: [
			{ name: 'A', media: 'missing.mp4', seconds: 10 },
			{ name: 'B', media: 'take', in: 595, seconds: 10 },
			{ name: 'C', media: 'take', seconds: 10 }
		],
		music: [{ media: 'mix.mp3', to: 'Nowhere' }]
	});
	if (result.ok) throw new Error('expected a failure');
	expect(result.message.match(/sparkle/g)).toHaveLength(1);
	expect(result.message).toContain('"missing.mp4" is not in the project');
	expect(result.message).toContain('past the end of the source (600.00 s)');
	expect(result.message).toContain('no segment is named "Nowhere"');
	expect(store.items).toHaveLength(0);
});

it('only replaces an existing edit when asked to', async () => {
	const segments = [{ media: 'take', in: 0, seconds: 10 }];
	await assemble({ segments });
	expect(await assemble({ segments })).toMatchObject({ ok: false });
	await assemble({ segments, mode: 'append' });
	expect(ofType('video').map((clip) => clip.from)).toEqual([0, 300]);
	await assemble({ segments, mode: 'replace' });
	expect(ofType('video').map((clip) => clip.from)).toEqual([0]);
});
