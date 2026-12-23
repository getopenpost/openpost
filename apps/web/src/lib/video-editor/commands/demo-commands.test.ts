import { afterEach, beforeEach, expect, it } from 'vitest';
import { demoCommands } from './demo-commands.ts';
import { demoSession, activityKey, cancelActivity } from '../demo/session.svelte.ts';
import { createBlankProject, createDefaultTracks } from '../project/defaults.ts';
import { timelineStore as store } from '../timeline/stores/timeline-store.svelte.ts';
import { commandHistory } from '../timeline/commands/command-store.svelte.ts';
import { sequenceStore } from '../sequences/sequence-store.svelte.ts';
import { EditorCommandRegistry } from './registry.ts';
import { resolveEditorShortcuts } from '@openpost/editor-shared/settings';
const registry = new EditorCommandRegistry(() => resolveEditorShortcuts({}));
registry.register(demoCommands);
beforeEach(() => {
	store.__resetForTesting();
	commandHistory.clearHistory();
	sequenceStore.load(
		{
			tracks: createDefaultTracks(),
			items: [
				{
					id: 'v',
					trackId: 'track-video-main',
					type: 'video',
					from: 0,
					durationInFrames: 120,
					sourceStart: 0,
					sourceEnd: 120,
					sourceFps: 30,
					label: 'Demo'
				}
			]
		},
		{ width: 1920, height: 1080, fps: 30 }
	);
});
afterEach(() => {
	cancelActivity();
	sequenceStore.reset();
	store.__resetForTesting();
	commandHistory.clearHistory();
});
const args = { itemId: 'v', start: 1, end: 3, target: { x: 0.5, y: 0.5 } };
it('rejects malformed or overlapping edits and partitions the visible focus interval', async () => {
	expect((await registry.invoke('focus.add', { ...args, zoom: 5 })).ok).toBe(false);
	expect((await registry.invoke('focus.add', args)).ok).toBe(true);
	expect((await registry.invoke('focus.add', args)).ok).toBe(false);
	const halves = store._splitItem('v', 60)!;
	expect(halves.leftItem.demo).toMatchObject({ focus: [{ start: 1, end: 2 }] });
	expect(halves.rightItem.demo).toMatchObject({ focus: [{ start: 2, end: 3 }] });
	store._updateItems([{ id: 'v', patch: { sourceStart: 45, durationInFrames: 15 } }]);
	expect(store.items[0].demo).toMatchObject({ focus: [{ start: 1.5, end: 2 }] });
});
it('undoes and redoes a sidecar import with its clip reference', async () => {
	const result = await registry.invoke('cursor.import', {
		itemId: 'v',
		json: JSON.stringify({ samples: [{ x: 0, y: 0.5, time: 0 }] })
	});
	expect(result.ok).toBe(true);
	const track = store.pointerTracks[0];
	expect(track.samples).toHaveLength(1);
	commandHistory.undo();
	expect(store.pointerTracks).toEqual([]);
	expect(store.items[0].demo).toBeUndefined();
	commandHistory.redo();
	expect(store.pointerTracks).toEqual([track]);
	expect(sequenceStore.projectTimeline().items[0].demo).toMatchObject({
		cursor: { trackId: track.id }
	});
});

it('applies reviewed activity once and rejects stale source windows', async () => {
	const key = activityKey(store.items[0]);
	const suggestions = [0, 2].map((start, i) => ({
		id: String(i),
		start,
		end: start + 1.5,
		region: { x: 0.2, y: 0.2, width: 0.3, height: 0.3 },
		reason: 'persistent' as const,
		confidence: 'high' as const
	}));
	demoSession.analysis = { key, itemId: 'v', progress: 1, status: 'complete', suggestions };
	const apply = () => registry.invoke('focus.applySuggestions', { itemId: 'v', ids: ['0', '1'] });
	expect((await apply()).ok).toBe(true);
	expect(store.items[0].demo).toMatchObject({ focus: [{ start: 0 }, { start: 2 }] });
	commandHistory.undo();
	expect(store.items[0].demo).toBeUndefined();
	expect((await registry.invoke('focus.add', { ...args, start: 0.2, end: 1.2 })).ok).toBe(true);
	expect((await apply()).ok).toBe(true);
	expect(store.items[0].demo).toMatchObject({ focus: [{ start: 0.2, end: 1.2 }, { start: 2 }] });
	commandHistory.undo();
	commandHistory.undo();
	store._updateItems([{ id: 'v', patch: { sourceStart: 30, durationInFrames: 90 } }]);
	expect((await apply()).ok).toBe(false);
});
it('keeps focus, cursor and callout references across project copy and reload', async () => {
	const { cloneProjectDocument } = await import('../project/project-clone.ts');
	await registry.invoke('focus.add', args);
	await registry.invoke('cursor.import', {
		itemId: 'v',
		json: JSON.stringify({ samples: [{ x: 0, y: 0.5, time: 0 }] })
	});
	const attachment = { screenItemId: 'v', region: { x: 0.1, y: 0.3, width: 0.4, height: 0.2 } };
	expect((await registry.invoke('callout.add', { type: 'highlight', attachment })).ok).toBe(true);
	const project = createBlankProject();
	project.timeline = sequenceStore.projectTimeline();
	const copy = cloneProjectDocument(project);
	sequenceStore.load(copy.timeline!, copy.metadata);
	const main = store.items.find((i) => i.type === 'video')!;
	expect(main.id).not.toBe('v');
	expect(main.demo).toMatchObject({
		focus: [{ start: 1, end: 3 }],
		cursor: { trackId: store.pointerTracks[0].id }
	});
	expect(store.items.find((i) => i.type === 'shape')?.callout?.screenItemId).toBe(main.id);
});

it('auto-generates Cap-style follow-cursor zooms from imported clicks with one undo', async () => {
	const imported = await registry.invoke('cursor.import', {
		itemId: 'v',
		json: JSON.stringify({
			moves: [
				{ time_ms: 500, x: 0.2, y: 0.2 },
				{ time_ms: 2500, x: 0.85, y: 0.75 }
			],
			clicks: [
				{ time_ms: 500, cursor_num: 0, down: true },
				{ time_ms: 560, cursor_num: 0, down: false },
				{ time_ms: 3000, cursor_num: 0, down: true },
				{ time_ms: 3060, cursor_num: 0, down: false }
			]
		})
	});
	expect(imported.ok).toBe(true);
	const generated = await registry.invoke('focus.autoFromCursor', { itemId: 'v' });
	expect(generated.ok).toBe(true);
	expect(store.items[0].demo).toMatchObject({
		focus: [{ mode: 'auto' }, { mode: 'auto' }]
	});
	commandHistory.undo();
	expect(
		store.items[0].demo?.role === 'screen' ? store.items[0].demo.focus : undefined
	).toBeUndefined();
});
it('leaves the sequence held by undo history alone while replacing its cursor track', async () => {
	const timeline = sequenceStore.projectTimeline();
	sequenceStore.load(
		{
			tracks: createDefaultTracks(),
			items: [],
			compositions: [
				{
					id: 'nested',
					name: 'Nested',
					items: timeline.items,
					tracks: timeline.tracks,
					transitions: [],
					fps: 30,
					width: 1920,
					height: 1080,
					durationInFrames: 120
				}
			]
		},
		{ width: 1920, height: 1080, fps: 30 }
	);
	sequenceStore.switchTo('nested');
	const json = (x: number) => JSON.stringify({ samples: [{ x, y: 0.5, time: 0 }] });
	expect((await registry.invoke('cursor.import', { itemId: 'v', json: json(0) })).ok).toBe(true);
	sequenceStore.flushActive();
	const held = sequenceStore.snapshotRegistry();
	const heldTracks = JSON.stringify(held.compositions[0]!.pointerTracks);
	expect(held.compositions[0]!.pointerTracks).toHaveLength(1);
	expect((await registry.invoke('cursor.import', { itemId: 'v', json: json(1) })).ok).toBe(true);
	expect(JSON.stringify(held.compositions[0]!.pointerTracks)).toBe(heldTracks);
});
