/* oxlint-disable anti-slop/no-shape-in-symbol-names, anti-slop/no-unsafe-dictionary-type, anti-slop/require-safety-comment-for-type-assertion -- Agent receipts are JSON records and TimelineItem uses shapeType; the tests read the fields the MCP contract names. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { editorSession } from '#lib/video-editor/editor.svelte.ts';
import { editorSelection } from '#lib/video-editor/editor-selection.svelte.ts';
import type { Project, TimelineItem, TimelineTrack } from '#lib/video-editor/project/types.ts';
import { resolveKeyframedItemAt } from '#lib/video-editor/timeline/animated-properties.ts';
import { transitionsStore } from '#lib/video-editor/timeline/actions/transitions.svelte.ts';
import { commandHistory } from '#lib/video-editor/timeline/commands/command-store.svelte.ts';
import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
import { buildTextStylePresetTemplate } from '#lib/video-editor/typography/text-style-presets.ts';
import { getTextItemSpans } from '#lib/video-editor/typography/text-item-spans.ts';
import { createSequence, switchSequence } from '#lib/video-editor/sequences/sequence-actions.ts';
import { sequenceStore } from '#lib/video-editor/sequences/sequence-store.svelte.ts';
import { editorCommands } from '#lib/video-editor/commands/registry.ts';
import { defineEditorCommand } from '#lib/video-editor/commands/types.ts';
import { addMarker } from '#lib/video-editor/timeline/actions/items.ts';
import { keyframeCommands } from '#lib/video-editor/commands/keyframe-commands.ts';
import { colorMatchCommands } from '#lib/video-editor/commands/color-match-commands.ts';
import { contentCommands } from '#lib/video-editor/commands/content-commands.ts';
import { lookCommands } from '#lib/video-editor/commands/look-commands.ts';
import { projectCommands } from '#lib/video-editor/commands/project-commands.ts';
import { timelineCommands } from '#lib/video-editor/commands/timeline-commands.ts';
import { handleVideoAgentRequest } from './video-executor.svelte';
import { videoAgentRevision } from './video-revision.svelte';

const track: TimelineTrack = {
	id: 'text',
	name: 'Text',
	kind: 'video',
	height: 60,
	order: 0,
	visible: true,
	locked: false,
	muted: false,
	solo: false
};

function textItem(extra: Partial<TimelineItem>): TimelineItem {
	return {
		id: 'title',
		trackId: track.id,
		type: 'text',
		label: 'Title',
		text: 'Title',
		from: 0,
		durationInFrames: 60,
		transform: { x: 0, y: 0, width: 800, height: 200, rotation: 0, opacity: 1 },
		...extra
	};
}

function load(items: TimelineItem[]): void {
	timelineStore.setAll({ tracks: [track], items, currentFrame: 0, fps: 30 });
}

interface EditAction {
	kind: string;
	target_id: string;
	value: {
		text?: string;
		x?: number;
		font_size?: number;
		frame?: number;
		kind?: string;
		effect_id?: string;
		params?: Record<string, number | string | boolean>;
		enabled?: boolean;
	};
}

async function edit(
	actions: Array<EditAction | Record<string, unknown>>
): ReturnType<typeof handleVideoAgentRequest> {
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

function current(id = 'title'): TimelineItem {
	return timelineStore.itemById.get(id)!;
}

let unregisterCommands: () => void = () => {};

afterEach(() => unregisterCommands());

beforeEach(() => {
	unregisterCommands = editorCommands.register([
		...timelineCommands,
		...keyframeCommands,
		...projectCommands,
		...lookCommands,
		...colorMatchCommands
	]);
	commandHistory.clearHistory();
	transitionsStore.setAll([]);
	timelineStore.__resetForTesting();
	editorSession.project = {
		id: 'project',
		name: 'Project',
		description: '',
		createdAt: 0,
		updatedAt: 0,
		duration: 2,
		metadata: {
			width: 1920,
			height: 1080,
			fps: 30,
			backgroundColor: '#000000'
		},
		timeline: { tracks: [track], items: [] }
	} satisfies Project;
	editorSession.loading = false;
});

it('text.set replaces the copy a styled two-line preset renders', async () => {
	const preset = buildTextStylePresetTemplate('lower-third', {
		width: 1920,
		height: 1080
	});
	load([textItem({ ...preset })]);
	const styles = current().textSpans!.map(({ text: _text, ...style }) => style);
	expect(getTextItemSpans(current()).map((span) => span.text)).toEqual([
		'Name',
		'Role or subtitle'
	]);

	const result = await edit([
		{
			kind: 'text.set',
			target_id: 'title',
			value: { text: 'Rodrigo Dias\nEngineer' }
		}
	]);

	expect(result.status).toBe('committed');
	expect(getTextItemSpans(current()).map((span) => span.text)).toEqual([
		'Rodrigo Dias',
		'Engineer'
	]);
	expect(current().textSpans!.map(({ text: _text, ...style }) => style)).toEqual(styles);
	expect(current().label).toBe('Rodrigo Dias');
});

it('item.transform keys a keyframed position instead of a hidden static value', async () => {
	load([
		textItem({
			keyframes: { x: { frames: [0, 30], values: [100, 500] } }
		})
	]);

	await edit([
		{
			kind: 'item.transform',
			target_id: 'title',
			value: { x: 900, frame: 15 }
		}
	]);

	expect(resolveKeyframedItemAt(current(), 15).transform?.x).toBe(900);
	expect(resolveKeyframedItemAt(current(), 0).transform?.x).toBe(100);
});

it('text.style keys a keyframed font size at the requested frame', async () => {
	load([
		textItem({
			fontSize: 40,
			keyframes: { fontSize: { frames: [0, 30], values: [40, 80] } }
		})
	]);

	await edit([
		{
			kind: 'text.style',
			target_id: 'title',
			value: { font_size: 120, frame: 30 }
		}
	]);

	expect(resolveKeyframedItemAt(current(), 30).fontSize).toBe(120);
	expect(resolveKeyframedItemAt(current(), 0).fontSize).toBe(40);
});

it('effect.add and effect.set author GPU effects with params validated by the registry', async () => {
	load([textItem({})]);

	const added = await edit([
		{
			kind: 'effect.add',
			target_id: 'title',
			value: { kind: 'gpu-gaussian-blur', params: { radius: 24 } }
		}
	]);
	expect(added.status).toBe('committed');
	const [blur] = current().effects!;
	expect(blur).toMatchObject({
		type: 'gpu',
		effectId: 'gpu-gaussian-blur',
		enabled: true
	});
	expect(blur!.params.radius).toBe(24);

	const updated = await edit([
		{
			kind: 'effect.set',
			target_id: 'title',
			value: { effect_id: blur!.id, params: { radius: 8 }, enabled: false }
		}
	]);
	expect(updated.status).toBe('committed');
	expect(current().effects![0]).toMatchObject({ id: blur!.id, enabled: false });
	expect(current().effects![0]!.params.radius).toBe(8);

	// gpu-gaussian-blur radius is declared 0..50 and has no param named strength.
	const invalidParams: Record<string, number>[] = [{ radius: 51 }, { strength: 1 }];
	for (const params of invalidParams) {
		await expect(
			edit([
				{
					kind: 'effect.set',
					target_id: 'title',
					value: { effect_id: blur!.id, params }
				}
			])
		).rejects.toThrow();
	}
	expect(current().effects![0]!.params.radius).toBe(8);
});

it('effect.add maps the retired CSS names to their GPU effects', async () => {
	load([textItem({})]);

	await edit([
		{ kind: 'effect.add', target_id: 'title', value: { kind: 'hue-rotate' } },
		{ kind: 'effect.add', target_id: 'title', value: { kind: 'blur' } }
	]);

	// The old defaults were 45 degrees (a 0.125 turn) and a 4px blur (radius = 3 * sigma).
	const [hue, blur] = current().effects!;
	expect(hue).toMatchObject({
		effectId: 'gpu-hue-shift',
		params: { shift: 0.125 }
	});
	expect(blur).toMatchObject({
		effectId: 'gpu-gaussian-blur',
		params: { radius: 12 }
	});
});

async function request(
	operation: string,
	args: Record<string, unknown> = {}
): ReturnType<typeof handleVideoAgentRequest> {
	return handleVideoAgentRequest({
		id: crypto.randomUUID(),
		operation,
		status: 'running',
		arguments: { project_id: 'project', ...args }
	});
}

it('writes prices and stock names as the words they are', async () => {
	load([]);
	await edit([
		{ kind: 'text.add', value: { text: '$1', frame: 0, track_id: 'text' } },
		{ kind: 'text.add', ref: 'stock', value: { text: '$TSLA', frame: 90, track_id: 'text' } },
		{ kind: 'keyframes.add', args: { itemId: '$stock', property: 'opacity', frame: 6, value: 0.5 } }
	]);
	const texts = timelineStore.items.flatMap((item) => (item.type === 'text' ? [item] : []));
	expect(texts.map((item) => item.text)).toEqual(['$1', '$TSLA']);
	expect(texts[1]!.keyframes?.opacity).toBeDefined();
});

it('runs registry commands by id in one atomic history entry, with references to earlier results', async () => {
	load([]);

	const result = await edit([
		{ kind: 'text.add', ref: 'title', value: { text: 'Launch day', frame: 0, track_id: 'text' } },
		{ kind: 'marker.set', args: { frame: 12, label: 'Intro' } },
		{
			kind: 'keyframes.add',
			args: { itemId: '$title.id', property: 'opacity', frame: 6, value: 0.5 }
		},
		{
			kind: 'keyframes.setEasing',
			args: { itemId: '$1.id', keys: [{ property: 'opacity', frame: 6 }], easing: 'gentle-spring' }
		}
	]);

	const results = result.results as Array<Record<string, unknown>>;
	const titleID = results[0]!.id as string;
	expect(results[3]!.segments).toBe(1);
	expect(timelineStore.markers).toMatchObject([{ frame: 12, label: 'Intro' }]);
	expect(current(titleID).keyframes?.opacity).toMatchObject({
		frames: [6],
		values: [0.5],
		easings: ['gentle-spring']
	});
	expect(commandHistory.undoStack).toHaveLength(1);

	commandHistory.undo();
	expect(timelineStore.items).toHaveLength(0);
	expect(timelineStore.markers).toHaveLength(0);
});

it('rejects a whole batch when one command fails, naming the field and the allowed values', async () => {
	load([textItem({})]);
	const before = await videoAgentRevision();

	await expect(
		edit([
			{ kind: 'marker.set', args: { frame: 3 } },
			{ kind: 'motion.applyPreset', args: { itemIds: ['title'], presetId: 'spin' } }
		])
	).rejects.toThrow(/actions\[1\]\.args\.presetId: .*"fade-in"/);
	await expect(
		edit([{ kind: 'track.set', args: { trackId: 'text', lock: true } }])
	).rejects.toThrow(
		/actions\[0\]\.args\.lock is not an argument of track\.set; allowed: trackId, .*locked/
	);
	await expect(edit([{ kind: 'track.lock', args: { trackId: 'text' } }])).rejects.toThrow(
		/Unknown command track\.lock\. Did you mean .*track\.set/
	);
	await expect(
		edit(Array.from({ length: 51 }, (_, frame) => ({ kind: 'marker.set', args: { frame } })))
	).rejects.toThrow(/1 to 50/);

	expect(await videoAgentRevision()).toBe(before);
	expect(timelineStore.markers).toHaveLength(0);
});

describe('a batch with a command that takes time', () => {
	function withCommands(run: () => Promise<void>) {
		const later = (id: string, act: (frame: number) => void) =>
			defineEditorCommand({
				id,
				label: () => 'Mark later',
				scope: 'timeline',
				args: z.object({ frame: z.number().int().nonnegative() }),
				run: async (_ctx, args) => {
					await Promise.resolve();
					act(args.frame);
					return { ok: true as const, changed: true };
				}
			});
		const unregister = editorCommands.register([
			later('test.markLater', (frame) => void addMarker(frame)),
			later('test.fails', () => {
				throw new Error('The recording is missing');
			})
		]);
		return run().finally(unregister);
	}
	const mark = (frame: number) => ({ kind: 'marker.set', args: { frame } });
	const frames = () => timelineStore.markers.map((marker) => marker.frame);

	it('runs the actions in order and takes them back together', () =>
		withCommands(async () => {
			load([textItem({})]);
			const receipt = await edit([
				mark(1),
				mark(2),
				{ kind: 'test.markLater', args: { frame: 3 } },
				mark(4)
			]);
			expect(receipt.status).toBe('committed');
			expect(receipt.results).toMatchObject([
				{ index: 0, kind: 'marker.set' },
				{ index: 1, kind: 'marker.set' },
				{ index: 2, kind: 'test.markLater' },
				{ index: 3, kind: 'marker.set' }
			]);
			expect(frames()).toEqual([1, 2, 3, 4]);

			await request('editor_history_undo', { expected_revision: receipt.after_revision });
			expect(frames()).toEqual([]);
			await request('editor_history_redo', { expected_revision: await videoAgentRevision() });
			expect(frames()).toEqual([1, 2, 3, 4]);
		}));

	it('keeps what was done before a failure and says where to go on', () =>
		withCommands(async () => {
			load([textItem({})]);
			const receipt = await edit([
				mark(1),
				{ kind: 'test.fails', args: { frame: 2 } },
				mark(3),
				mark(4)
			]);
			expect(receipt).toMatchObject({
				status: 'stopped',
				stopped_at: 1,
				error: 'The recording is missing',
				next_step: expect.stringContaining('only actions[1] to actions[3] again'),
				results: [{ index: 0 }]
			});
			expect(receipt.after_revision).toBe(await videoAgentRevision());
			expect(frames()).toEqual([1]);
		}));

	it('changes nothing when the first step fails or any action has a mistake', () =>
		withCommands(async () => {
			load([textItem({})]);
			await expect(edit([{ kind: 'test.fails', args: { frame: 2 } }, mark(3)])).rejects.toThrow(
				/recording is missing/
			);
			await expect(
				edit([
					{ kind: 'test.markLater', args: { frame: 1 } },
					{ kind: 'marker.set', args: { frame: -1 } }
				])
			).rejects.toThrow(/actions\[1\]\.args\.frame/);
			expect(frames()).toEqual([]);
		}));
});

it('agent commands name their targets and never fall back to the user selection', async () => {
	load([textItem({})]);
	editorSelection.selectItem('title');

	await expect(edit([{ kind: 'clip.rippleDelete', args: {} }])).rejects.toThrow(/select a clip/i);
	expect(current()).toBeDefined();
	expect(editorSelection.itemId).toBe('title');
});

it('reports a human undo of the latest agent change', async () => {
	load([textItem({})]);
	await edit([{ kind: 'track.set', args: { trackId: 'text', locked: true } }]);
	expect((await request('editor_history_inspect')).can_undo_agent_change).toBe(true);

	commandHistory.undo();

	const history = await request('editor_history_inspect');
	expect(history.can_undo_agent_change).toBe(false);
	expect(history.can_redo_agent_change).toBe(true);
	expect(history.latest_agent_change).toMatchObject({ undone: true });
});

it('undoes several agent edits in a row and stops at a change the person made', async () => {
	load([textItem({})]);
	addMarker(12);
	const set = (args: Record<string, boolean>) =>
		edit([{ kind: 'track.set', args: { trackId: 'text', ...args } }]);
	const step = async (operation: string) =>
		request(operation, { expected_revision: await videoAgentRevision() });
	await set({ locked: true });
	await set({ muted: true });

	await step('editor_history_undo');
	expect(timelineStore.tracks[0]).toMatchObject({ locked: true, muted: false });
	await step('editor_history_undo');
	expect(timelineStore.tracks[0]).toMatchObject({ locked: false, muted: false });

	await expect(step('editor_history_undo')).rejects.toThrow(/the person/);
	expect(timelineStore.markers).toHaveLength(1);

	await step('editor_history_redo');
	await step('editor_history_redo');
	expect(timelineStore.tracks[0]).toMatchObject({ locked: true, muted: true });
});

describe('undo after a command that runs alone', () => {
	const undo = async () =>
		request('editor_history_undo', { expected_revision: await videoAgentRevision() });
	async function runAlone(run: () => Promise<void> | void) {
		const unregister = editorCommands.register([
			defineEditorCommand({
				id: 'test.alone',
				label: () => 'Alone',
				scope: 'timeline',
				exclusive: true,
				args: z.object({}),
				run: async () => {
					await run();
					return { ok: true as const, changed: true };
				}
			})
		]);
		try {
			return await edit([{ kind: 'test.alone', args: {} }]);
		} finally {
			unregister();
		}
	}

	it('leaves the edits the person made in the sequence it switched to', async () => {
		load([textItem({})]);
		addMarker(12);
		const other = createSequence('Hook B');
		switchSequence(other);
		await runAlone(() => void switchSequence(null));
		await expect(undo()).rejects.toThrow(/the person/);
		expect(timelineStore.markers).toHaveLength(1);
	});

	it('takes back what the command did after waiting', async () => {
		load([textItem({})]);
		await runAlone(async () => {
			await Promise.resolve();
			addMarker(2);
			addMarker(4);
		});
		await undo();
		expect(timelineStore.markers).toHaveLength(0);
	});

	it('leaves edits the person made while the command was waiting', async () => {
		const page = new EventTarget();
		vi.stubGlobal('window', page);
		load([textItem({})]);
		await runAlone(async () => {
			await Promise.resolve();
			page.dispatchEvent(new Event('keydown'));
			addMarker(9);
		});
		await expect(undo()).rejects.toThrow(/the person/);
		expect(timelineStore.markers).toMatchObject([{ frame: 9 }]);
	});
});

it('keeps an edit out of a sequence that opened while it was prepared', async () => {
	load([textItem({})]);
	const other = createSequence('Hook B');
	let opens: string | null = null;
	unregisterCommands();
	unregisterCommands = editorCommands.register([
		defineEditorCommand({
			id: 'test.prepared',
			label: () => 'Prepared',
			scope: 'timeline',
			args: z.object({}),
			prepare: async () => void switchSequence(opens),
			run: () => {
				addMarker(12);
				return { ok: true as const, changed: true };
			}
		})
	]);
	const mark = () =>
		handleVideoAgentRequest({
			id: crypto.randomUUID(),
			operation: 'video_edit',
			status: 'running',
			arguments: {
				project_id: 'project',
				sequence_id: 'root',
				actions: [{ kind: 'test.prepared', args: {} }]
			}
		});
	expect(await mark()).toMatchObject({ status: 'committed' });
	opens = other;
	await expect(mark()).rejects.toThrow('Another sequence');
	expect(timelineStore.markers).toHaveLength(0);
	switchSequence(null);
	expect(timelineStore.markers).toHaveLength(1);
});

it('edits the current revision when none is named and still rejects a stale one', async () => {
	load([textItem({})]);
	const actions = [{ kind: 'track.set', args: { trackId: 'text', locked: true } }];
	const lockTrack = (named: Record<string, string>) =>
		handleVideoAgentRequest({
			id: crypto.randomUUID(),
			operation: 'video_edit',
			status: 'running',
			arguments: { project_id: editorSession.project!.id, actions, ...named }
		});
	await expect(lockTrack({ expected_revision: 'an-older-revision' })).rejects.toThrow(
		/current revision/
	);
	expect(timelineStore.tracks[0]?.locked).toBe(false);
	expect(await lockTrack({})).toMatchObject({ status: 'committed' });
	expect(timelineStore.tracks[0]?.locked).toBe(true);
});

it('keeps the revision of an edited sequence when an autosave stores it', async () => {
	sequenceStore.load(
		{ tracks: [track], items: [] },
		{ width: 1920, height: 1080, fps: 30, backgroundColor: '#000000' }
	);
	switchSequence(createSequence('Second cut'));
	expect(sequenceStore.activeSequenceId).not.toBeNull();
	load([textItem({})]);
	const edited = await videoAgentRevision();
	sequenceStore.projectTimeline();
	expect(await videoAgentRevision()).toBe(edited);
	timelineStore.setAll({ tracks: [track], items: [textItem({ text: 'New' })], fps: 30 });
	expect(await videoAgentRevision()).not.toBe(edited);
});

it('export_start names the blocker instead of starting an export that cannot finish', async () => {
	load([]);
	await expect(
		handleVideoAgentRequest(
			{
				id: crypto.randomUUID(),
				operation: 'export_start',
				status: 'running',
				arguments: { project_id: editorSession.project!.id, format: 'mp4', end_frame: 30 }
			},
			{ storage: 'local' }
		)
	).rejects.toThrow(/no-renderable-content/);
});

it('export_preflight reports how much of the sequence is already prepared', async () => {
	load([textItem({ durationInFrames: 90 })]);
	const preflight = await request('export_preflight', { format: 'mp4', end_frame: 90 });
	expect(preflight.prepared).toMatchObject({
		ready_pieces: 0,
		total_pieces: expect.any(Number),
		ready_frames: 0,
		total_frames: 90,
		ready_fraction: 0
	});
	expect(preflight.estimated_seconds).toEqual(expect.any(Number));
});

it('timeline_inspect lists tracks top to bottom with V1 at the bottom and the default targets', async () => {
	timelineStore.setAll({
		tracks: [
			{ ...track, id: 'v2', name: 'Titles', order: 0 },
			{ ...track, id: 'v1', name: 'Main', order: 1 },
			{ ...track, id: 'a1', name: 'Voice', kind: 'audio', order: 2 }
		],
		items: [],
		currentFrame: 0,
		fps: 30
	});

	const timeline = await request('timeline_inspect');

	expect(timeline.stacking).toMatch(/top to bottom/);
	expect(timeline.tracks).toMatchObject([
		{ id: 'v2', position: 0, label: 'V2', targeted: false },
		{ id: 'v1', position: 1, label: 'V1', targeted: true },
		{ id: 'a1', position: 2, label: 'A1', targeted: true }
	]);
});

it('item_inspect returns the inspector sections with their values and commands', async () => {
	load([textItem({ fontSize: 64 })]);

	const inspected = await request('item_inspect', { item_id: 'title' });
	const sections = inspected.sections as Array<Record<string, unknown>>;

	expect(sections[0]).toMatchObject({
		id: 'text',
		tier: 'essential',
		values: { text: 'Title', fontSize: 64 }
	});
	expect(sections[0]!.commands).toContain('text.set');
	expect(inspected.animatable_properties).toContain('opacity');
});

it('creates a single-layer mask in one batch with shape.add + mask.set, reports clipped items, and undoes in one step', async () => {
	const unregisterContent = editorCommands.register(contentCommands);
	try {
		const v3: TimelineTrack = { ...track, id: 'v3', name: 'Mask', order: 0 };
		const v2: TimelineTrack = { ...track, id: 'v2', name: 'Graphic', order: 1 };
		const v1: TimelineTrack = { ...track, id: 'v1', name: 'Webcam', order: 2 };
		const graphic: TimelineItem = {
			id: 'graphic-1',
			trackId: 'v2',
			type: 'shape',
			shapeType: 'rectangle',
			label: 'Graphic',
			from: 10,
			durationInFrames: 60,
			transform: { x: 0, y: 0, width: 400, height: 400, opacity: 1 }
		};
		const webcam: TimelineItem = {
			id: 'webcam-1',
			trackId: 'v1',
			type: 'video',
			label: 'Webcam',
			from: 0,
			durationInFrames: 120,
			transform: { x: 0, y: 0, width: 1920, height: 1080, opacity: 1 }
		};
		timelineStore.setAll({
			tracks: [v3, v2, v1],
			items: [graphic, webcam],
			currentFrame: 0,
			fps: 30
		});
		commandHistory.clearHistory();

		const response = await edit([
			{
				ref: 'mask',
				kind: 'shape.add',
				args: {
					kind: 'circle',
					trackId: 'v3',
					frame: 10,
					durationFrames: 60,
					x: 40,
					y: -20,
					width: 300,
					height: 300
				}
			},
			{
				kind: 'mask.set',
				args: {
					itemId: '$mask.id',
					appliesTo: 'next_layer',
					feather: 14,
					opacity: 85,
					invert: true
				}
			}
		]);

		const results = response.results as Array<Record<string, unknown>>;
		const maskId = results[0]!.itemId as string;
		expect(results[1]).toMatchObject({
			itemId: maskId,
			clippedItemIds: ['graphic-1']
		});
		expect(current(maskId)).toMatchObject({
			trackId: 'v3',
			from: 10,
			durationInFrames: 60,
			isMask: true,
			maskScope: 'layer',
			maskType: 'alpha',
			maskFeather: 14,
			maskOpacity: 85,
			maskInvert: true,
			transform: { x: 40, y: -20, width: 300, height: 300 }
		});
		expect(commandHistory.undoStack).toHaveLength(1);

		const inspected = await request('item_inspect', { item_id: maskId });
		const maskSection = (inspected.sections as Array<Record<string, unknown>>).find(
			(section) => section.id === 'mask'
		);
		expect(maskSection?.values).toMatchObject({
			isMask: true,
			maskType: 'alpha',
			maskScope: 'layer'
		});

		// Turning the mask off clears maskScope and clips nothing.
		const offResponse = await edit([
			{ kind: 'mask.set', args: { itemId: maskId, enabled: false } }
		]);
		expect((offResponse.results as Array<Record<string, unknown>>)[0]).toMatchObject({
			itemId: maskId,
			clippedItemIds: []
		});
		expect(current(maskId).isMask).toBe(false);
		expect(current(maskId).maskScope).toBeUndefined();

		// Undo off, then undo the whole creation+mask batch in one step.
		commandHistory.undo();
		expect(current(maskId).maskScope).toBe('layer');
		commandHistory.undo();
		expect(timelineStore.itemById.has(maskId)).toBe(false);
	} finally {
		unregisterContent();
	}
});

it('rejects mask.set for non-shapes, open animated paths, and locked tracks', async () => {
	const lockedTrack: TimelineTrack = { ...track, id: 'v-locked', order: 1, locked: true };
	const openAnimatedPath: TimelineItem = {
		id: 'open-path',
		trackId: track.id,
		type: 'shape',
		shapeType: 'path',
		pathClosed: false,
		label: 'Path',
		from: 0,
		durationInFrames: 60,
		keyframes: {
			'pathVertex:0:positionX': { frames: [0, 30], values: [0, 0.5] }
		}
	};
	const lockedCircle: TimelineItem = {
		id: 'locked-shape',
		trackId: 'v-locked',
		type: 'shape',
		shapeType: 'circle',
		label: 'Locked',
		from: 0,
		durationInFrames: 60
	};
	timelineStore.setAll({
		tracks: [track, lockedTrack],
		items: [textItem({}), openAnimatedPath, lockedCircle],
		currentFrame: 0,
		fps: 30
	});

	await expect(edit([{ kind: 'mask.set', args: { itemId: 'title' } }])).rejects.toThrow(
		/not a shape/i
	);
	await expect(edit([{ kind: 'mask.set', args: { itemId: 'open-path' } }])).rejects.toThrow(
		/open path with animated vertices/i
	);
	await expect(edit([{ kind: 'mask.set', args: { itemId: 'locked-shape' } }])).rejects.toThrow(
		/locked/i
	);
});

it('sets clip.blend in one undo step and refuses masks and locked clips', async () => {
	const lockedTrack: TimelineTrack = { ...track, id: 'v-locked', order: 1, locked: true };
	const maskCircle: TimelineItem = {
		id: 'mask-1',
		trackId: track.id,
		type: 'shape',
		shapeType: 'circle',
		isMask: true,
		label: 'Mask',
		from: 0,
		durationInFrames: 60
	};
	const clipA = textItem({ id: 'clip-a', from: 0 });
	const clipB = textItem({ id: 'clip-b', from: 60 });
	const lockedClip = textItem({ id: 'clip-locked', trackId: 'v-locked', from: 0 });
	timelineStore.setAll({
		tracks: [track, lockedTrack],
		items: [clipA, clipB, maskCircle, lockedClip],
		currentFrame: 0,
		fps: 30
	});
	commandHistory.clearHistory();

	await edit([{ kind: 'clip.blend', args: { itemIds: ['clip-a', 'clip-b'], mode: 'multiply' } }]);
	expect(current('clip-a').blendMode).toBe('multiply');
	expect(current('clip-b').blendMode).toBe('multiply');
	expect(commandHistory.undoStack).toHaveLength(1);

	commandHistory.undo();
	expect(current('clip-a').blendMode).toBeUndefined();
	expect(current('clip-b').blendMode).toBeUndefined();

	await expect(
		edit([{ kind: 'clip.blend', args: { itemId: 'mask-1', mode: 'screen' } }])
	).rejects.toThrow(/mask/i);
	await expect(
		edit([{ kind: 'clip.blend', args: { itemId: 'clip-locked', mode: 'screen' } }])
	).rejects.toThrow(/locked/i);
});
