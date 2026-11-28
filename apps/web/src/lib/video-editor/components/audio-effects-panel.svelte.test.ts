import { afterEach, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { createBlankProject } from '../project/defaults';
import type { Project } from '../project/types';
import { createDefaultAudioEffect } from '../audio/audio-effects';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { commandHistory } from '../timeline/commands/command-store.svelte';
import { createProject, getProject } from '../workspace-fs/projects';
import { getWorkspaceRoot, setWorkspaceRoot } from '@openpost/editor-shared/workspace';
import Fixture from './audio-effects.fixture.svelte';
import '../../../routes/layout.css';
function fixture() {
	const project = createBlankProject('Audio rack');
	project.timeline!.items = [
		{
			id: 'audio',
			type: 'audio',
			label: 'Audio',
			trackId: 'track-audio-main',
			from: 0,
			durationInFrames: 240,
			volume: 1,
			audioEffects: [
				{
					...createDefaultAudioEffect('pan', 'pan'),
					type: 'pan',
					pan: -0.05,
					enabled: false
				},
				createDefaultAudioEffect('compressor', 'compressor'),
				createDefaultAudioEffect('delay', 'delay')
			]
		}
	];
	sequenceStore.load(project.timeline!, project.metadata);
	commandHistory.clearHistory();
	return project;
}
function order() {
	return timelineStore.itemById.get('audio')!.audioEffects?.map((effect) => effect.id);
}
async function reopen(project: Project) {
	const previous = getWorkspaceRoot();
	const opfs = await navigator.storage.getDirectory();
	const name = `audio-rack-${crypto.randomUUID()}`;
	setWorkspaceRoot(await opfs.getDirectoryHandle(name, { create: true }));
	try {
		await createProject({
			...project,
			timeline: sequenceStore.projectTimeline()
		});
		sequenceStore.reset();
		const loaded = (await getProject(project.id))!;
		sequenceStore.load(loaded.timeline!, loaded.metadata);
	} finally {
		setWorkspaceRoot(previous);
		await opfs.removeEntry(name, { recursive: true });
	}
}
afterEach(() => {
	sequenceStore.reset();
	timelineStore.__resetForTesting();
	commandHistory.clearHistory();
});
it('keeps keyboard move focus on the same effect through interior and boundary moves, history and cold persistence', async () => {
	const project = fixture();
	const screen = await render(Fixture);
	await screen.getByRole('button', { name: 'Pan', exact: true }).click();
	await screen.getByRole('button', { name: 'Move Pan down', exact: true }).element().focus();
	await userEvent.keyboard('{Enter}');
	expect(order()).toEqual(['compressor', 'pan', 'delay']);
	await expect
		.element(screen.getByRole('button', { name: 'Move Pan down', exact: true }))
		.toHaveFocus();
	await userEvent.keyboard('{Enter}');
	expect(order()).toEqual(['compressor', 'delay', 'pan']);
	await expect
		.element(screen.getByRole('button', { name: 'Move Pan up', exact: true }))
		.toHaveFocus();
	expect(commandHistory.undoStack).toHaveLength(2);
	commandHistory.undo();
	expect(order()).toEqual(['compressor', 'pan', 'delay']);
	commandHistory.redo();
	expect(order()).toEqual(['compressor', 'delay', 'pan']);
	await reopen(project);
	expect(order()).toEqual(['compressor', 'delay', 'pan']);
	expect(
		timelineStore.itemById.get('audio')!.audioEffects?.find((effect) => effect.type === 'pan')
	).toMatchObject({ pan: -0.05, enabled: false });
});
it('records one undo entry and one autosave per parameter drag, from the slider or the label', async () => {
	fixture();
	const onedit = vi.fn();
	const screen = await render(Fixture, { onedit });
	const pan = () =>
		timelineStore.itemById.get('audio')!.audioEffects?.find((effect) => effect.type === 'pan');
	await screen.getByRole('button', { name: 'Pan', exact: true }).click();
	const group = screen.getByRole('group', { name: 'Pan' }).element();
	const track = group.querySelector('[data-slot="slider-track"]')!.getBoundingClientRect();
	const y = track.top + track.height / 2;
	const pointer = (type: string, target: EventTarget, x: number) =>
		target.dispatchEvent(
			new PointerEvent(type, {
				pointerId: 1,
				button: 0,
				isPrimary: true,
				bubbles: true,
				cancelable: true,
				clientX: x,
				clientY: y
			})
		);

	const start = track.left + track.width / 2;
	pointer('pointerdown', group, start);
	for (let move = 1; move <= 12; move += 1) {
		pointer('pointermove', group, start + ((track.right + 20 - start) * move) / 12);
	}
	pointer('pointerup', group, track.right + 20);

	expect(pan()).toMatchObject({ pan: 1 });
	expect(commandHistory.undoStack).toHaveLength(1);
	expect(onedit).toHaveBeenCalledTimes(1);
	commandHistory.undo();
	expect(pan()).toMatchObject({ pan: -0.05 });

	// Scrubbing the label: 4px per step, 40px is 10 steps of 0.05.
	const label = group.closest('[data-editor-control-row]')!.querySelector('span')!;
	pointer('pointerdown', label, 100);
	for (let move = 1; move <= 8; move += 1) pointer('pointermove', label, 100 + move * 5);
	pointer('pointerup', label, 140);

	expect(pan()!.pan).toBeCloseTo(0.45, 6);
	expect(commandHistory.undoStack).toHaveLength(1);
	expect(onedit).toHaveBeenCalledTimes(2);
	commandHistory.undo();
	expect(pan()).toMatchObject({ pan: -0.05 });
});
it('makes the collapsed effect handle reorder with a real pointer drop and one history entry', async () => {
	const project = fixture();
	const screen = await render(Fixture);
	await screen
		.getByRole('button', { name: 'Reorder Pan', exact: true })
		.dropTo(screen.getByRole('button', { name: 'Reorder Delay', exact: true }));
	expect(order()).toEqual(['compressor', 'delay', 'pan']);
	expect(commandHistory.undoStack).toHaveLength(1);
	commandHistory.undo();
	expect(order()).toEqual(['pan', 'compressor', 'delay']);
	commandHistory.redo();
	await reopen(project);
	expect(order()).toEqual(['compressor', 'delay', 'pan']);
});
it('distinguishes default reset from clearing the rack and persists clear history', async () => {
	const project = fixture();
	const screen = await render(Fixture);
	const original = JSON.parse(JSON.stringify(timelineStore.itemById.get('audio')!.audioEffects));
	await screen.getByRole('button', { name: 'Reset Pan', exact: true }).click();
	expect(timelineStore.itemById.get('audio')!.audioEffects?.[0]).toMatchObject({
		id: 'pan',
		pan: 0,
		enabled: false
	});
	expect(order()).toEqual(['pan', 'compressor', 'delay']);
	commandHistory.undo();
	await screen.getByRole('button', { name: 'Clear effects', exact: true }).click();
	expect(order()).toBeUndefined();
	expect(timelineStore.itemById.get('audio')!.volume).toBe(1);
	expect(commandHistory.undoStack).toHaveLength(1);
	commandHistory.undo();
	expect(timelineStore.itemById.get('audio')!.audioEffects).toEqual(original);
	commandHistory.redo();
	await reopen(project);
	expect(order()).toBeUndefined();
});
it('adds the same effect after removal and undo without a placeholder round trip, then cold reopens its independent instance', async () => {
	const project = fixture();
	const screen = await render(Fixture);
	const add = screen.getByLabelText('Add audio effect', { exact: true });
	async function addDistortion() {
		add.element().focus();
		await userEvent.keyboard('{Enter}');
		await userEvent.keyboard('{End}{Enter}');
	}
	await addDistortion();
	const first = timelineStore.itemById
		.get('audio')!
		.audioEffects!.find((effect) => effect.type === 'distortion')!;
	expect(first).toMatchObject({ type: 'distortion', amount: 0.45 });
	await screen.getByRole('button', { name: 'Remove Distortion', exact: true }).click();
	expect(order()).toEqual(['pan', 'compressor', 'delay']);
	await addDistortion();
	const second = timelineStore.itemById
		.get('audio')!
		.audioEffects?.find((effect) => effect.type === 'distortion');
	expect(second).toMatchObject({ type: 'distortion', amount: 0.45 });
	expect(second!.id).not.toBe(first.id);
	await expect.element(add).toHaveTextContent('Add effect…');
	commandHistory.undo();
	expect(order()).toEqual(['pan', 'compressor', 'delay']);
	commandHistory.undo();
	expect(timelineStore.itemById.get('audio')!.audioEffects?.at(-1)).toEqual(first);
	commandHistory.undo();
	expect(order()).toEqual(['pan', 'compressor', 'delay']);
	await addDistortion();
	const third = timelineStore.itemById.get('audio')!.audioEffects?.at(-1);
	expect(third).toMatchObject({ type: 'distortion', amount: 0.45 });
	expect(third!.id).not.toBe(first.id);
	await reopen(project);
	expect(timelineStore.itemById.get('audio')!.audioEffects?.at(-1)).toEqual(third);
	expect(timelineStore.itemById.get('audio')!.audioEffects?.[0]).toMatchObject({
		pan: -0.05,
		enabled: false
	});
});
