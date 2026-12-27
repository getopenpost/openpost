/* oxlint-disable anti-slop/no-unsafe-dictionary-type, anti-slop/require-safety-comment-for-type-assertion, anti-slop/no-chained-type-assertions -- Boundary tests inspect JSON responses returned by the video agent executor and stub the shell they run in. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { editorSession } from '#lib/video-editor/editor.svelte.ts';
import { editorSelection } from '#lib/video-editor/editor-selection.svelte.ts';
import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
import { mediaTasks } from '#lib/video-editor/media/media-tasks.svelte.ts';
import { upscaleService } from '#lib/video-editor/media/processing/upscale/upscale-service.svelte.ts';
import { frameInterpolationService } from '#lib/video-editor/media/processing/interpolation/frame-interpolation-service.svelte.ts';
import type { Project, TimelineItem, TimelineTrack } from '#lib/video-editor/project/types.ts';
import { sequenceStore } from '#lib/video-editor/sequences/sequence-store.svelte.ts';
import { commandHistory } from '#lib/video-editor/timeline/commands/command-store.svelte.ts';
import { transitionsStore } from '#lib/video-editor/timeline/actions/transitions.svelte.ts';
import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
import { editorCommands } from '#lib/video-editor/commands/registry.ts';
import { contentCommands } from '#lib/video-editor/commands/content-commands.ts';
import { cutCommands } from '#lib/video-editor/commands/cut-commands.ts';
import { inspectorCommands } from '#lib/video-editor/commands/inspector-commands.ts';
import { lookCommands } from '#lib/video-editor/commands/look-commands.ts';
import { speechCommands } from '#lib/video-editor/commands/speech-commands.ts';
import { timelineCommands } from '#lib/video-editor/commands/timeline-commands.ts';
import { createShellCommands } from '#lib/video-editor/commands/shell-commands.ts';
import { EditorTasks } from '#lib/video-editor/shell/editor-tasks.svelte.ts';
import type { EditorShell } from '#lib/video-editor/shell/editor-shell.svelte.ts';
import { handleVideoAgentRequest } from './video-executor.svelte';
import { videoAgentRevision } from './video-revision.svelte';

const videoTrack: TimelineTrack = {
	id: 'track-video',
	name: 'V1',
	kind: 'video',
	height: 60,
	order: 1,
	visible: true,
	locked: false,
	muted: false,
	solo: false,
	syncLock: true
};

const overlayTrack: TimelineTrack = {
	id: 'track-overlay',
	name: 'V2',
	kind: 'video',
	height: 60,
	order: 0,
	visible: true,
	locked: false,
	muted: false,
	solo: false,
	syncLock: true
};

const audioTrack: TimelineTrack = {
	id: 'track-audio',
	name: 'A1',
	kind: 'audio',
	height: 48,
	order: 2,
	visible: true,
	locked: false,
	muted: false,
	solo: false,
	syncLock: true
};

function makeMedia(id: string, extra: Partial<MediaMetadata> = {}): MediaMetadata {
	return {
		id,
		storageType: 'handle',
		fileName: `${id}.mp4`,
		fileSize: 1024,
		mimeType: 'video/mp4',
		duration: 10,
		width: 1280,
		height: 720,
		fps: 30,
		codec: 'avc1',
		bitrate: 1_000_000,
		tags: [],
		...extra
	};
}

function makeClip(id: string, extra: Partial<TimelineItem> = {}): TimelineItem {
	return {
		id,
		type: 'video',
		label: id,
		trackId: videoTrack.id,
		mediaId: 'm1',
		from: 0,
		durationInFrames: 60,
		sourceStart: 0,
		sourceEnd: 60,
		sourceDuration: 150,
		sourceFps: 30,
		speed: 1,
		...extra
	};
}

async function edit(actions: Array<Record<string, unknown>>) {
	return handleVideoAgentRequest({
		id: crypto.randomUUID(),
		operation: 'video_edit',
		status: 'running',
		arguments: {
			project_id: 'project',
			expected_revision: await videoAgentRevision(),
			actions
		}
	});
}

let unregisterCommands: (() => void) | null = null;
let freezeCalls: Array<{ itemId: string; frame?: number }> = [];
let parentReturned = false;
let hasParent = true;

function registerTestCommands() {
	freezeCalls = [];
	parentReturned = false;
	hasParent = true;

	const tasks = new EditorTasks(
		{ projectId: 'project', importAsset: undefined },
		// SAFETY: test stub only exercises freezeFrame and enhance task paths.
		{} as never
	);
	tasks.freezeFrame = async (itemId: string, frame?: number) => {
		freezeCalls.push({ itemId, frame });
		return {
			ok: true,
			itemId: `freeze-${itemId}-${frame ?? timelineStore.currentFrame}`,
			changed: true
		};
	};

	// SAFETY: minimal EditorShell stub providing only the handlers shell commands invoke in tests.
	const shell = {
		env: { project: editorSession.project, workspaceId: 'ws', cloudStorage: false },
		layout: { quickTrim: false, theaterActive: false, theaterMode: false },
		dialogs: {},
		tasks,
		get parentSequenceIds() {
			return hasParent ? ['parent-seq'] : [];
		},
		returnToParentSequence() {
			if (!hasParent) return false;
			parentReturned = true;
			return true;
		}
	} as unknown as EditorShell;

	return editorCommands.register([
		...createShellCommands(shell),
		...timelineCommands,
		...contentCommands,
		...cutCommands,
		...inspectorCommands,
		...lookCommands,
		...speechCommands
	]);
}

beforeEach(() => {
	commandHistory.clearHistory();
	transitionsStore.setAll([]);
	editorSelection.clear();
	mediaPool.clear();
	mediaTasks.reset();
	timelineStore.setAll({
		tracks: [overlayTrack, videoTrack, audioTrack],
		items: [],
		currentFrame: 0,
		fps: 30
	});
	const project: Project = {
		id: 'project',
		name: 'Project',
		description: '',
		createdAt: 1,
		updatedAt: 1,
		duration: 10,
		metadata: { width: 1920, height: 1080, fps: 30 },
		timeline: {
			tracks: [overlayTrack, videoTrack, audioTrack],
			items: [],
			currentFrame: 0,
			zoomLevel: 1,
			scrollPosition: 0
		}
	};
	editorSession.project = project;
	editorSession.loading = false;
	sequenceStore.load(project.timeline!, { width: 1920, height: 1080, fps: 30 });
	unregisterCommands = registerTestCommands();
});

afterEach(() => {
	unregisterCommands?.();
	unregisterCommands = null;
	vi.restoreAllMocks();
	mediaTasks.reset();
	mediaPool.clear();
	editorSession.project = null;
	sequenceStore.reset();
	commandHistory.clearHistory();
	transitionsStore.setAll([]);
	editorSelection.clear();
});

it('swaps several stills for their animations in one undo step', async () => {
	const still = { type: 'image', sourceStart: undefined, sourceEnd: undefined } as const;
	for (const id of ['price', 'plans']) {
		mediaPool.upsert(makeMedia(id, { mimeType: 'image/png', fileName: `${id}.png` }), 'ready');
		mediaPool.upsert(makeMedia(`${id}-moving`, { mimeType: 'video/webm' }), 'ready');
	}
	timelineStore._setItems([
		makeClip('a', { ...still, mediaId: 'price' }),
		makeClip('b', { ...still, mediaId: 'plans', from: 60 })
	]);

	await edit([
		{ kind: 'clip.replaceMedia', args: { itemId: 'a', mediaId: 'price-moving' } },
		{ kind: 'clip.replaceMedia', args: { itemId: 'b', mediaId: 'plans-moving' } }
	]);

	const clips = () =>
		['a', 'b'].map((id) => {
			const { type, mediaId, from, durationInFrames } = timelineStore.itemById.get(id)!;
			return { type, mediaId, from, durationInFrames };
		});
	expect(clips()).toEqual([
		{ type: 'video', mediaId: 'price-moving', from: 0, durationInFrames: 60 },
		{ type: 'video', mediaId: 'plans-moving', from: 60, durationInFrames: 60 }
	]);
	commandHistory.undo();
	expect(clips().map((clip) => clip.mediaId)).toEqual(['price', 'plans']);
});

describe('clip.trim extend, ripple, limits and special clip types', () => {
	it('extends start and end outward up to available source and fails with limit frame past bounds', async () => {
		timelineStore._setItems([
			makeClip('a', {
				from: 40,
				durationInFrames: 50,
				sourceStart: 20,
				sourceEnd: 70,
				sourceDuration: 100
			})
		]);

		// Extend end outward from frame 90 to 120 (uses all 30 remaining source frames).
		await edit([{ kind: 'clip.trim', args: { itemId: 'a', edge: 'end', frame: 120 } }]);
		expect(timelineStore.itemById.get('a')).toMatchObject({
			from: 40,
			durationInFrames: 80,
			sourceStart: 20,
			sourceEnd: 100
		});

		// Extending past source end fails with furthest reachable frame (120) and leaves clip untouched.
		await expect(
			edit([{ kind: 'clip.trim', args: { itemId: 'a', edge: 'end', frame: 140 } }])
		).rejects.toThrow(/120/);
		expect(timelineStore.itemById.get('a')?.durationInFrames).toBe(80);

		// Extend start outward from frame 40 to 25 (15 source frames earlier -> sourceStart 5).
		await edit([{ kind: 'clip.trim', args: { itemId: 'a', edge: 'start', frame: 25 } }]);
		expect(timelineStore.itemById.get('a')).toMatchObject({
			from: 25,
			durationInFrames: 95,
			sourceStart: 5,
			sourceEnd: 100
		});

		// Asking to extend start past remaining 5 source frames fails reporting frame 20.
		await expect(
			edit([{ kind: 'clip.trim', args: { itemId: 'a', edge: 'start', frame: 10 } }])
		).rejects.toThrow(/20/);
		expect(timelineStore.itemById.get('a')?.from).toBe(25);
	});

	it('stops at neighbour without ripple (reporting limit frame) and shifts later clips when ripple is true', async () => {
		timelineStore._setItems([
			makeClip('a', {
				from: 0,
				durationInFrames: 60,
				sourceStart: 0,
				sourceEnd: 60,
				sourceDuration: 120
			}),
			makeClip('b', {
				from: 70,
				durationInFrames: 50,
				sourceStart: 0,
				sourceEnd: 50,
				sourceDuration: 120
			}),
			makeClip('sync-audio', {
				type: 'audio',
				trackId: audioTrack.id,
				from: 70,
				durationInFrames: 50,
				sourceStart: 0,
				sourceEnd: 50,
				sourceDuration: 120
			})
		]);

		// Without ripple, extending A end to 90 is blocked by B at 70 and fails with frame 70.
		await expect(
			edit([{ kind: 'clip.trim', args: { itemId: 'a', edge: 'end', frame: 90 } }])
		).rejects.toThrow(/70/);
		expect(timelineStore.itemById.get('a')?.durationInFrames).toBe(60);
		expect(timelineStore.itemById.get('b')?.from).toBe(70);

		// With ripple: true, A extends to 90 (+30) and B + sync-locked audio shift right by 30 to 100.
		const res = await edit([
			{ kind: 'clip.trim', args: { itemId: 'a', edge: 'end', frame: 90, ripple: true } }
		]);
		expect(timelineStore.itemById.get('a')?.durationInFrames).toBe(90);
		expect(timelineStore.itemById.get('b')?.from).toBe(100);
		expect(timelineStore.itemById.get('sync-audio')?.from).toBe(100);
		const results = res.results as Array<Record<string, unknown>>;
		expect(results[0]?.shifted).toEqual(expect.arrayContaining(['b', 'sync-audio']));
	});

	it('keeps overlays and captions over the same picture when the start is rippled', async () => {
		timelineStore._setItems([
			makeClip('a', { from: 0, durationInFrames: 60, sourceStart: 20, sourceEnd: 80 }),
			makeClip('b', { from: 60, durationInFrames: 30, sourceStart: 10, sourceEnd: 40 }),
			makeClip('title', {
				type: 'text',
				mediaId: undefined,
				text: 'Hello',
				trackId: overlayTrack.id,
				from: 30,
				durationInFrames: 20
			}),
			makeClip('words', {
				type: 'subtitle',
				mediaId: undefined,
				trackId: audioTrack.id,
				from: 0,
				durationInFrames: 60,
				captionSource: { type: 'subtitle-import', clipId: 'a', mediaId: 'm1' },
				cues: [
					{ id: 'early', startFrame: 0, endFrame: 6, text: 'gone' },
					{ id: 'late', startFrame: 30, endFrame: 45, text: 'kept' }
				]
			})
		]);
		await edit([
			{ kind: 'clip.trim', args: { itemId: 'a', edge: 'start', frame: 15, ripple: true } }
		]);
		expect(timelineStore.itemById.get('a')).toMatchObject({
			from: 0,
			durationInFrames: 45,
			sourceStart: 35
		});
		expect(timelineStore.itemById.get('b')?.from).toBe(45);
		expect(timelineStore.itemById.get('title')).toMatchObject({ from: 15, durationInFrames: 20 });
		const words = timelineStore.itemById.get('words')!;
		expect(words).toMatchObject({ from: 0, durationInFrames: 45 });
		expect(words.cues).toEqual([
			expect.objectContaining({ text: 'kept', startFrame: 15, endFrame: 30 })
		]);

		// Showing earlier source keeps the clip in place and makes it longer.
		await edit([
			{ kind: 'clip.trim', args: { itemId: 'b', edge: 'start', frame: 35, ripple: true } }
		]);
		expect(timelineStore.itemById.get('b')).toMatchObject({
			from: 45,
			durationInFrames: 40,
			sourceStart: 0
		});
	});

	it('preserves reversed clips, speed ramps, linked audio, multicam tags and locked track rules', async () => {
		// Reversed clip: sourceStart 30, sourceEnd 90, sourceDuration 120 -> 30 frames available at end.
		timelineStore._setItems([
			makeClip('rev', {
				from: 0,
				durationInFrames: 60,
				isReversed: true,
				sourceStart: 30,
				sourceEnd: 90,
				sourceDuration: 120
			})
		]);
		await edit([{ kind: 'clip.trim', args: { itemId: 'rev', edge: 'end', frame: 80 } }]);
		expect(timelineStore.itemById.get('rev')).toMatchObject({
			durationInFrames: 80,
			sourceStart: 10,
			sourceEnd: 90
		});
		await expect(
			edit([{ kind: 'clip.trim', args: { itemId: 'rev', edge: 'end', frame: 100 } }])
		).rejects.toThrow(/90/);

		// Speed ramp clip: constant-ish 2x ramp over 120 source frames = 60 timeline frames max.
		timelineStore._setItems([
			makeClip('ramp', {
				from: 0,
				durationInFrames: 40,
				sourceStart: 0,
				sourceEnd: 80,
				sourceDuration: 120,
				speedRamp: [
					{ id: 'p1', sourceFrame: 0, speed: 2, easing: 'linear' },
					{ id: 'p2', sourceFrame: 120, speed: 2, easing: 'linear' }
				]
			})
		]);
		await edit([{ kind: 'clip.trim', args: { itemId: 'ramp', edge: 'end', frame: 50 } }]);
		expect(timelineStore.itemById.get('ramp')?.durationInFrames).toBe(50);
		await expect(
			edit([{ kind: 'clip.trim', args: { itemId: 'ramp', edge: 'end', frame: 75 } }])
		).rejects.toThrow(/60/);

		// Linked audio + multicam tag: both clips extend together and multicam metadata is preserved.
		timelineStore._setItems([
			makeClip('mc-v', {
				from: 0,
				durationInFrames: 60,
				sourceStart: 0,
				sourceEnd: 60,
				sourceDuration: 100,
				linkedGroupId: 'grp-1',
				multicam: { groupId: 'group-1', angleId: 'angle-1' }
			}),
			makeClip('mc-a', {
				type: 'audio',
				trackId: audioTrack.id,
				from: 0,
				durationInFrames: 60,
				sourceStart: 0,
				sourceEnd: 60,
				sourceDuration: 100,
				linkedGroupId: 'grp-1'
			})
		]);
		await edit([{ kind: 'clip.trim', args: { itemId: 'mc-v', edge: 'end', frame: 85 } }]);
		expect(timelineStore.itemById.get('mc-v')).toMatchObject({
			durationInFrames: 85,
			multicam: { groupId: 'group-1', angleId: 'angle-1' }
		});
		expect(timelineStore.itemById.get('mc-a')?.durationInFrames).toBe(85);

		// Locked linked track blocks trimming.
		timelineStore._setTracks([overlayTrack, videoTrack, { ...audioTrack, locked: true }]);
		await expect(
			edit([{ kind: 'clip.trim', args: { itemId: 'mc-v', edge: 'end', frame: 95 } }])
		).rejects.toThrow(/locked/i);
		expect(timelineStore.itemById.get('mc-v')?.durationInFrames).toBe(85);
	});
});

describe('freezeFrame, adjustment.add, upscale/smoothMotion batch, exclusivity and deduplication', () => {
	it('passes optional frame to clip.freezeFrame and frame/durationInFrames to adjustment.add', async () => {
		timelineStore.setAll({ currentFrame: 15 });
		timelineStore._setItems([makeClip('v1', { from: 0, durationInFrames: 120 })]);

		await edit([{ kind: 'clip.freezeFrame', args: { itemId: 'v1', frame: 45 } }]);
		expect(freezeCalls).toEqual([{ itemId: 'v1', frame: 45 }]);

		await edit([{ kind: 'adjustment.add', args: { frame: 30, durationInFrames: 75 } }]);
		const adj = timelineStore.items.find((entry) => entry.type === 'adjustment');
		expect(adj).toMatchObject({ from: 30, durationInFrames: 75 });
	});

	it('processes every id in clip.upscale and clip.smoothMotion as one cancellable job with per-clip results', async () => {
		const m1 = makeMedia('m1', { width: 640, height: 360, fps: 30 });
		const m2 = makeMedia('m2', { width: 640, height: 360, fps: 24 });
		mediaPool.upsert(m1, 'ready');
		mediaPool.upsert(m2, 'ready');
		timelineStore._setItems([
			makeClip('c1', { mediaId: 'm1', from: 0, durationInFrames: 60 }),
			makeClip('c2', { mediaId: 'm2', from: 60, durationInFrames: 60 }),
			{
				id: 'txt',
				type: 'text',
				label: 'Title',
				text: 'Hi',
				trackId: overlayTrack.id,
				from: 0,
				durationInFrames: 30
			}
		]);

		const progressSnapshots: Array<{ completed?: number; total?: number; cancellable: boolean }> =
			[];
		const upscaleSpy = vi.spyOn(upscaleService, 'generate').mockImplementation(async (media) => {
			const active = mediaTasks.list.find((t) => t.kind === 'upscale');
			expect(active).toBeDefined();
			progressSnapshots.push({
				completed: active!.completed,
				total: active!.total,
				cancellable: active!.cancellable
			});
			const out = makeMedia(`${media.id}-2x`, {
				width: media.width * 2,
				height: media.height * 2,
				fileName: `${media.id}-2x.mp4`
			});
			mediaPool.upsert(out, 'ready');
			return out;
		});

		const upscaleRes = await edit([
			{ kind: 'clip.upscale', args: { itemIds: ['c1', 'txt', 'c2'] } }
		]);
		expect(upscaleSpy).toHaveBeenCalledTimes(2);
		expect(progressSnapshots).toEqual([
			{ completed: 0, total: 3, cancellable: true },
			{ completed: 2, total: 3, cancellable: true }
		]);
		expect(timelineStore.itemById.get('c1')?.mediaId).toBe('m1-2x');
		expect(timelineStore.itemById.get('c2')?.mediaId).toBe('m2-2x');
		expect(mediaTasks.count).toBe(0);

		const upscaleOutcome = (upscaleRes.results as Array<Record<string, unknown>>)[0]!;
		expect(upscaleOutcome.updated).toEqual(['c1', 'c2']);
		expect(upscaleOutcome.results).toEqual([
			{ itemId: 'c1', status: 'updated', mediaId: 'm1-2x', fileName: 'm1-2x.mp4' },
			{ itemId: 'txt', status: 'skipped', reason: 'Not a video clip.' },
			{ itemId: 'c2', status: 'updated', mediaId: 'm2-2x', fileName: 'm2-2x.mp4' }
		]);

		// Cancellation mid-batch via mediaTasks.cancel cancels the active clip and marks remaining cancelled.
		const cancelSpy = vi.spyOn(frameInterpolationService, 'cancel').mockImplementation(() => {});
		let calls = 0;
		vi.spyOn(frameInterpolationService, 'generate').mockImplementation(async (media) => {
			calls++;
			if (calls === 1) {
				const out = makeMedia(`${media.id}-60fps`, { fps: 60, fileName: `${media.id}-60fps.mp4` });
				mediaPool.upsert(out, 'ready');
				return out;
			}
			const task = mediaTasks.list.find((t) => t.kind === 'frame-interpolation');
			expect(task).toBeDefined();
			mediaTasks.cancel(task!.id);
			throw new DOMException('Aborted', 'AbortError');
		});

		await expect(
			edit([{ kind: 'clip.smoothMotion', args: { itemIds: ['c1', 'c2'] } }])
		).rejects.toThrow(/aborted/i);
		expect(cancelSpy).toHaveBeenCalledWith('m2-2x');
		expect(timelineStore.itemById.get('c1')?.mediaId).toBe('m1-2x-60fps');
		expect(timelineStore.itemById.get('c2')?.mediaId).toBe('m2-2x');
		expect(mediaTasks.count).toBe(0);
	});

	it('treats sequence.returnToParent as exclusive and speech.copyText as synchronous in batches', async () => {
		timelineStore._setItems([makeClip('c1')]);

		await expect(
			edit([
				{ kind: 'sequence.returnToParent', args: {} },
				{ kind: 'adjustment.add', args: { frame: 0 } }
			])
		).rejects.toThrow(/only action of its batch/i);

		await edit([{ kind: 'sequence.returnToParent', args: {} }]);
		expect(parentReturned).toBe(true);

		// speech.copyText runs inside a multi-action batch without exclusivity error.
		timelineStore._setItems([
			makeClip('c1'),
			{
				id: 'sub1',
				type: 'subtitle',
				label: 'Captions',
				trackId: overlayTrack.id,
				from: 0,
				durationInFrames: 60,
				captionSource: {
					type: 'transcript',
					clipId: 'c1',
					mediaId: 'm1',
					sourceStartSeconds: 0,
					sourceEndSeconds: 2
				},
				cues: [
					{
						id: 'cue-1',
						startFrame: 0,
						endFrame: 30,
						text: 'Hello world',
						words: [
							{ id: 'w-1', text: 'Hello', startFrame: 0, endFrame: 15 },
							{ id: 'w-2', text: 'world', startFrame: 15, endFrame: 30 }
						]
					}
				]
			}
		]);
		const batch = await edit([
			{ kind: 'adjustment.add', args: { frame: 0, durationInFrames: 30 } },
			{ kind: 'speech.copyText', args: { scope: 'timeline' } }
		]);
		const results = batch.results as Array<Record<string, unknown>>;
		expect(results[1]?.text).toBe('Hello world');
	});

	it('makes clip.setEnabled include linked companions and rejects hidden duplicate commands with replacement names', async () => {
		timelineStore._setItems([
			makeClip('v1', { linkedGroupId: 'pair' }),
			makeClip('a1', { type: 'audio', trackId: audioTrack.id, linkedGroupId: 'pair' })
		]);

		await edit([{ kind: 'clip.setEnabled', args: { itemIds: ['v1'], enabled: false } }]);
		expect(timelineStore.itemById.get('v1')?.disabled).toBe(true);
		expect(timelineStore.itemById.get('a1')?.disabled).toBe(true);

		await edit([
			{ kind: 'clip.setEnabled', args: { itemIds: ['v1'], enabled: true, includeLinked: false } }
		]);
		expect(timelineStore.itemById.get('v1')?.disabled).toBeUndefined();
		expect(timelineStore.itemById.get('a1')?.disabled).toBe(true);

		const hiddenPairs: Array<[string, string]> = [
			['clip.toggleDisabled', 'clip.setEnabled'],
			['clip.cleanVoice', 'audio.enhanceVoice'],
			['clip.removeNoise', 'audio.noiseReduction'],
			['transition.addCrossfade', 'transition.apply'],
			['clip.trimToPlayhead', 'clip.trim']
		];
		for (const [hiddenId, replacement] of hiddenPairs) {
			await expect(edit([{ kind: hiddenId, args: {} }])).rejects.toThrow(
				new RegExp(replacement.replace('.', '\\.'))
			);
		}
	});
});

describe('11 registered content, caption and effect commands (and legacy aliases)', () => {
	it('runs all 11 commands through {kind, args} and preserves legacy {kind, target_id, value}', async () => {
		mediaPool.upsert(makeMedia('m1'), 'ready');

		const batch = await edit([
			{ ref: 'media', kind: 'media.insert', args: { mediaId: 'm1', frame: 0 } },
			{ ref: 'title', kind: 'text.add', args: { text: 'Initial', frame: 10 } },
			{ kind: 'text.set', args: { itemId: '$title.itemId', text: 'Updated' } },
			{
				kind: 'text.style',
				args: { itemId: '$title.itemId', color: '#ff5500', fontSize: 64, align: 'center' }
			},
			{ ref: 'box', kind: 'shape.add', args: { kind: 'rectangle', frame: 20 } },
			{ ref: 'bg', kind: 'background.add', args: { frame: 0 } },
			{
				ref: 'subs',
				kind: 'captions.import_srt',
				args: { srt: '1\n00:00:00,000 --> 00:00:01,000\nFirst line\n' }
			},
			{
				ref: 'fx',
				kind: 'effect.add',
				args: { itemId: '$media.itemId', kind: 'vignette', params: { amount: 0.4 } }
			},
			{
				kind: 'effect.set',
				args: { itemId: '$media.itemId', effectId: '$fx.effectId', enabled: false }
			},
			{
				kind: 'effect.remove',
				args: { itemId: '$media.itemId', effectId: '$fx.effectId' }
			}
		]);

		const results = batch.results as Array<Record<string, unknown>>;
		const titleId = String(results[1]!.itemId);
		const subsId = String(results[6]!.itemId);
		expect(timelineStore.itemById.get(titleId)).toMatchObject({
			type: 'text',
			text: 'Updated',
			color: '#ff5500',
			fontSize: 64,
			textAlign: 'center'
		});
		const subItem = timelineStore.itemById.get(subsId)!;
		expect(subItem.type).toBe('subtitle');
		const cueId = subItem.cues![0]!.id;

		await edit([{ kind: 'caption.set', args: { itemId: subsId, cueId, text: 'Fixed line' } }]);
		expect(timelineStore.itemById.get(subsId)?.cues?.[0]?.text).toBe('Fixed line');

		// Legacy {kind, target_id, value} alias keeps working cleanly.
		await edit([
			{ kind: 'text.set', target_id: titleId, value: { text: 'Legacy edit' } },
			{ kind: 'caption.set', target_id: subsId, value: { cue_id: cueId, text: 'Legacy cue' } }
		]);
		expect(timelineStore.itemById.get(titleId)?.text).toBe('Legacy edit');
		expect(timelineStore.itemById.get(subsId)?.cues?.[0]?.text).toBe('Legacy cue');
	});
});
