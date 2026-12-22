import { afterEach, beforeEach, expect, it } from 'vitest';
import { resolveEditorShortcuts } from '@openpost/editor-shared/settings';
import { createDefaultTracks } from '../project/defaults.ts';
import { sequenceStore } from '../sequences/sequence-store.svelte.ts';
import { commandHistory, execute } from '../timeline/commands/command-store.svelte.ts';
import { timelineStore as store } from '../timeline/stores/timeline-store.svelte.ts';
import { addTimerItem, anchoredTimerBox } from '../timers/actions.ts';
import { EditorCommandRegistry } from './registry.ts';
import { timerCommands } from './timer-commands.ts';

const registry = new EditorCommandRegistry(() => resolveEditorShortcuts({}));
registry.register(timerCommands);

function reset(): void {
	sequenceStore.reset();
	store.__resetForTesting();
	commandHistory.clearHistory();
}

beforeEach(() => {
	reset();
	sequenceStore.load(
		{
			tracks: createDefaultTracks(),
			items: [
				{
					id: 'v',
					trackId: 'track-video-main',
					type: 'video',
					from: 0,
					durationInFrames: 1800,
					label: 'Workout'
				}
			]
		},
		{ width: 1920, height: 1080, fps: 30 }
	);
});
afterEach(reset);

async function add(args: Parameters<typeof registry.invoke>[1]): Promise<string> {
	const result = await registry.invoke('timer.add', args);
	if (!result.ok || !('id' in result)) throw new Error('timer.add failed');
	return String(result.id);
}

it('adds the default disc countdown in the bottom left, above the picture', async () => {
	const id = await add({ from: 90, durationSeconds: 45 });
	const item = store.itemById.get(id)!;
	expect(item).toMatchObject({
		from: 90,
		durationInFrames: 1350,
		transform: { width: 200, height: 200, x: -841, y: 421 },
		timer: {
			style: 'disc',
			format: 'seconds',
			direction: 'down',
			warningSound: true
		}
	});
	expect(item.trackId).not.toBe('track-video-main');
	commandHistory.undo();
	expect(store.itemById.has(id)).toBe(false);
});

it('centres a styled timer without a margin offset', async () => {
	const id = await add({
		from: 0,
		durationInFrames: 60,
		position: 'center',
		size: 400,
		ringColor: '#d0233d',
		digitColor: '#111111',
		beeps: false
	});
	expect(store.itemById.get(id)).toMatchObject({
		color: '#111111',
		transform: { width: 400, height: 400, x: 0, y: 0 },
		timer: { progressColor: '#d0233d', warningSound: false }
	});
});

it.each([
	['no duration', { from: 0 }],
	['two durations', { from: 0, durationInFrames: 30, durationSeconds: 1 }],
	['an unknown argument', { from: 0, durationInFrames: 30, colour: '#ffffff' }],
	['a color that is not hex', { from: 0, durationInFrames: 30, ringColor: 'red' }],
	['an occupied track', { from: 0, durationInFrames: 30, trackId: 'track-video-main' }]
])('rejects %s without changing the timeline', async (_name, args) => {
	expect((await registry.invoke('timer.add', args)).ok).toBe(false);
	expect(store.items).toHaveLength(1);
});

it('edits only the named fields and scales the digits with the disc', async () => {
	const id = await add({ from: 0, durationSeconds: 15, ringColor: '#d0233d' });
	const before = store.itemById.get(id)!;
	const result = await registry.invoke('timer.set', {
		itemId: id,
		size: 400,
		position: 'top-right',
		margin: 20,
		beeps: false
	});
	expect(result.ok).toBe(true);
	expect(store.itemById.get(id)).toMatchObject({
		fontSize: before.fontSize! * 2,
		transform: { width: 400, height: 400, x: 740, y: -320 },
		timer: { style: 'disc', progressColor: '#d0233d', warningSound: false }
	});
	commandHistory.undo();
	expect(store.itemById.get(id)).toEqual(before);
	expect((await registry.invoke('timer.set', { itemId: 'v', beeps: true })).ok).toBe(false);
});

it('joins a larger transaction as one history entry', () => {
	const ids = execute('ASSEMBLE', () =>
		[0, 450].map((from) =>
			addTimerItem({
				from,
				durationInFrames: 450,
				settings: { style: 'disc', direction: 'down', format: 'seconds' },
				box: anchoredTimerBox(),
				label: 'Interval'
			})
		)
	);
	const tracks = ids.map((id) => store.itemById.get(id)!.trackId);
	expect(new Set(tracks).size).toBe(1);
	commandHistory.undo();
	expect(store.items.map((item) => item.id)).toEqual(['v']);
});
