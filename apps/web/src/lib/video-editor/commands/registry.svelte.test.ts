import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveEditorShortcuts } from '@openpost/editor-shared/settings';
import { EditorCommandRegistry, invokeEditorCommand } from './registry';
import { timelineCommands } from './timeline-commands';
import { defineEditorCommand, type EditorCommand } from './types';
import { editorSelection } from '../editor-selection.svelte';
import { inspectorView } from '../inspector/inspector-view.svelte';
import { createDefaultTracks } from '../project/defaults';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';

const bindings = resolveEditorShortcuts({});
const cleanups: Array<() => void> = [];

afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
	document.body.replaceChildren();
});

function command(
	id: string,
	options: Partial<EditorCommand> & { run?: () => void } = {}
): EditorCommand & { calls: () => number } {
	const run = vi.fn(options.run);
	const definition = defineEditorCommand({
		label: () => id,
		scope: 'global',
		...options,
		id,
		run: () => {
			run();
			return { ok: true };
		}
	});
	return Object.assign(definition, { calls: () => run.mock.calls.length });
}

function registry(): EditorCommandRegistry {
	return new EditorCommandRegistry(() => bindings);
}

function mount<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	attributes: Record<string, string> = {}
) {
	const element = document.createElement(tag);
	for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
	document.body.append(element);
	return element;
}

function press(target: EventTarget, key: string, init: KeyboardEventInit = {}): KeyboardEvent {
	const event = new KeyboardEvent('keydown', {
		key,
		code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
		bubbles: true,
		cancelable: true,
		...init
	});
	target.dispatchEvent(event);
	return event;
}

describe('editor keyboard dispatcher', () => {
	it('never runs commands while typing in a field', () => {
		const commands = registry();
		const split = command('clip.split', {
			shortcuts: ['SPLIT_AT_PLAYHEAD_ALT']
		});
		const undo = command('history.undo', {
			shortcuts: ['UNDO'],
			allowControls: true
		});
		cleanups.push(commands.register([split, undo]));
		const input = mount('input');
		const typed = press(input, 'b');
		press(input, 'z', { ctrlKey: true });
		expect(split.calls()).toBe(0);
		expect(undo.calls()).toBe(0);
		expect(typed.defaultPrevented).toBe(false);
		expect(press(document.body, 'b').defaultPrevented).toBe(true);
		expect(split.calls()).toBe(1);
	});

	it('keeps editing keys live on focused buttons, sliders and tabs', () => {
		const commands = registry();
		const split = command('clip.split', { shortcuts: ['SPLIT_AT_PLAYHEAD_ALT'] });
		const pause = command('playback.shuttlePause', { shortcuts: ['SHUTTLE_PAUSE'] });
		const step = command('playhead.nextFrame', { shortcuts: ['NEXT_FRAME'] });
		cleanups.push(commands.register([split, pause, step]));
		const playButton = mount('button');
		const ruler = mount('div', { role: 'slider', tabindex: '0' });
		const tab = mount('button', { role: 'tab' });
		expect(press(playButton, 'k').defaultPrevented).toBe(true);
		press(ruler, 'b');
		press(tab, 'b');
		expect([pause.calls(), split.calls()]).toEqual([1, 2]);
		// The slider and the tab list still own their arrow keys.
		expect(press(ruler, 'ArrowRight').defaultPrevented).toBe(false);
		press(tab, 'ArrowRight');
		expect(step.calls()).toBe(0);
		press(playButton, 'ArrowRight');
		expect(step.calls()).toBe(1);
	});

	it('lets Space activate a keyboard-focused button but play after a click', () => {
		const commands = registry();
		const play = command('playback.toggle', { shortcuts: ['PLAY_PAUSE'], phase: 'capture' });
		cleanups.push(commands.register([play]));
		const button = mount('button');
		press(document.body, 'Tab', { code: 'Tab' });
		expect(press(button, ' ', { code: 'Space' }).defaultPrevented).toBe(false);
		expect(play.calls()).toBe(0);
		button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
		expect(press(button, ' ', { code: 'Space' }).defaultPrevented).toBe(true);
		expect(play.calls()).toBe(1);
	});

	it('leaves open menus and dialogs their keys except project commands', () => {
		const commands = registry();
		const split = command('clip.split', { shortcuts: ['SPLIT_AT_PLAYHEAD_ALT'] });
		const save = command('project.save', { shortcuts: ['SAVE'], allowControls: true });
		cleanups.push(commands.register([split, save]));
		const menu = mount('div', { role: 'menu' });
		const item = document.createElement('div');
		item.setAttribute('role', 'menuitem');
		menu.append(item);
		const dialogButton = document.createElement('button');
		mount('div', { role: 'dialog' }).append(dialogButton);
		press(item, 'b');
		press(dialogButton, 'b');
		press(dialogButton, 's', { ctrlKey: true });
		expect([split.calls(), save.calls()]).toEqual([0, 1]);
	});

	it('runs the active surface command before an ambient command with the same key', () => {
		const commands = registry();
		const frameStep = command('playhead.nextFrame', {
			shortcuts: ['NEXT_FRAME']
		});
		const sourceStep = command('source.nextFrame', {
			scope: 'source',
			shortcuts: ['NEXT_FRAME']
		});
		const monitor = mount('div', { tabindex: '0' });
		cleanups.push(commands.register([frameStep]));
		cleanups.push(
			commands.register([sourceStep], {
				surface: {
					scope: 'source',
					isActive: (event) => event.target instanceof Node && monitor.contains(event.target)
				}
			})
		);
		press(monitor, 'ArrowRight');
		expect(sourceStep.calls()).toBe(1);
		expect(frameStep.calls()).toBe(0);
		press(document.body, 'ArrowRight');
		expect(frameStep.calls()).toBe(1);
		expect(sourceStep.calls()).toBe(1);
	});

	it('falls through disabled commands to the next one bound to the key', () => {
		const commands = registry();
		let transitionSelected = false;
		const removeTransition = command('transition.remove', {
			shortcuts: ['DELETE_SELECTED'],
			enabled: () => transitionSelected || 'Select a transition first.'
		});
		const deleteClips = command('clip.delete', {
			shortcuts: ['DELETE_SELECTED']
		});
		cleanups.push(commands.register([removeTransition, deleteClips]));
		press(document.body, 'Backspace');
		expect([removeTransition.calls(), deleteClips.calls()]).toEqual([0, 1]);
		transitionSelected = true;
		press(document.body, 'Backspace');
		expect([removeTransition.calls(), deleteClips.calls()]).toEqual([1, 1]);
	});

	it.each(['Delete', 'Backspace'])('%s takes a zoom or hidden area before its clip', (key) => {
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
						label: 'Screen',
						hideAreas: [
							{
								id: 'mail',
								mode: 'blur',
								box: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 }
							}
						],
						demo: {
							role: 'screen',
							focus: [
								{ id: 'z', start: 1, end: 2, target: { x: 0.5, y: 0.5 }, zoom: 2, motion: 'smooth' }
							]
						}
					}
				]
			},
			{ width: 1920, height: 1080, fps: 30 }
		);
		cleanups.push(() => {
			editorSelection.clear();
			sequenceStore.reset();
			timelineStore.__resetForTesting();
		});
		const commands = registry();
		cleanups.push(commands.register(timelineCommands));
		editorSelection.selectItem('v');
		editorSelection.partId = 'z';
		press(document.body, key);
		expect(timelineStore.itemById.get('v')?.demo).toMatchObject({ focus: [] });
		expect(timelineStore.itemById.get('v')?.hideAreas).toHaveLength(1);
		editorSelection.partId = 'mail';
		press(document.body, key);
		expect(timelineStore.itemById.get('v')?.hideAreas ?? []).toEqual([]);
		press(document.body, key);
		expect(timelineStore.items).toHaveLength(0);
	});

	it('makes added titles readable and ready to type, but leaves an agent its own style and focus', async () => {
		sequenceStore.load(
			{ tracks: createDefaultTracks(), items: [] },
			{ width: 1920, height: 1080, fps: 30 }
		);
		cleanups.push(() => {
			inspectorView.typeOver = null;
			editorSelection.clear();
			sequenceStore.reset();
			timelineStore.__resetForTesting();
		});
		const commands = registry();
		cleanups.push(commands.register(timelineCommands));
		const add = commands.agentCommand('text.add')!;
		const added = async (source: 'agent' | 'menu') => {
			const known = new Set(timelineStore.items);
			expect(await invokeEditorCommand(add, {}, { source })).toMatchObject({ ok: true });
			return timelineStore.items.find((item) => !known.has(item))!;
		};
		expect((await added('agent')).strokeWidth).toBeUndefined();
		expect([inspectorView.typeOver, editorSelection.itemId]).toEqual([null, null]);
		const title = await added('menu');
		expect(title.strokeWidth).toBeGreaterThan(0);
		expect([inspectorView.typeOver, editorSelection.itemId]).toEqual([title.id, title.id]);
	});

	it('leaves the event to the browser when no command is enabled', () => {
		const commands = registry();
		const copy = command('clipboard.copy', {
			shortcuts: ['COPY'],
			enabled: () => 'Select a clip first.'
		});
		cleanups.push(commands.register([copy]));
		expect(press(document.body, 'c', { ctrlKey: true }).defaultPrevented).toBe(false);
	});

	it('ignores key repeat unless the command repeats', () => {
		const commands = registry();
		const split = command('clip.split', {
			shortcuts: ['SPLIT_AT_PLAYHEAD_ALT']
		});
		const zoom = command('timeline.zoomIn', {
			shortcuts: ['ZOOM_IN'],
			repeat: true
		});
		cleanups.push(commands.register([split, zoom]));
		press(document.body, 'b', { repeat: true });
		press(document.body, '=', { code: 'Equal', ctrlKey: true, repeat: true });
		expect(split.calls()).toBe(0);
		expect(zoom.calls()).toBe(1);
	});

	it('runs capture commands before a focused element handles the key', () => {
		const commands = registry();
		const play = command('playback.toggle', {
			shortcuts: ['PLAY_PAUSE'],
			phase: 'capture'
		});
		cleanups.push(commands.register([play]));
		const region = mount('div', {
			'data-editor-shortcuts-enabled': '',
			tabindex: '0'
		});
		const clipButton = document.createElement('button');
		region.append(clipButton);
		const elementHandler = vi.fn();
		clipButton.addEventListener('keydown', elementHandler);
		press(clipButton, ' ', { code: 'Space' });
		expect(play.calls()).toBe(1);
		expect(elementHandler).not.toHaveBeenCalled();
	});

	it('stops listening once every command is unregistered', () => {
		const commands = registry();
		const split = command('clip.split', {
			shortcuts: ['SPLIT_AT_PLAYHEAD_ALT']
		});
		commands.register([split])();
		expect(press(document.body, 'b').defaultPrevented).toBe(false);
		expect(split.calls()).toBe(0);
	});
});

it('leaves composition keys to the input method even outside a text field', () => {
	const commands = registry();
	const split = command('clip.split', { shortcuts: ['SPLIT_AT_PLAYHEAD_ALT'] });
	cleanups.push(commands.register([split]));
	expect(press(document.body, 'b', { isComposing: true }).defaultPrevented).toBe(false);
	expect(split.calls()).toBe(0);
});
