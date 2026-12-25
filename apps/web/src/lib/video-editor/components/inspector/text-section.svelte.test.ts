import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { userEvent } from 'vitest/browser';
import type { TimelineItem } from '../../project/types';
import { inspectorView } from '../../inspector/inspector-view.svelte';
import { commandHistory } from '../../timeline/commands/command-store.svelte';
import { timelineStore } from '../../timeline/stores/timeline-store.svelte';
import TextSection from './text-section.svelte';

const name = (id: string, title: string): TimelineItem => ({
	id,
	trackId: 'track-video-main',
	from: 0,
	durationInFrames: 90,
	label: title,
	type: 'text',
	text: `${title}\nRole`,
	textSpans: [{ text: title }, { text: 'Role' }]
});

it('opens the next name on its first line after the role of the last one was edited', async () => {
	const props = { defaultOpen: true, onedit: vi.fn() };
	const screen = await render(TextSection, {
		...props,
		items: [name('maria', 'Maria')],
		primaryId: 'maria'
	});
	await screen.getByText('Subtitle', { exact: true }).click();
	await expect.element(screen.getByRole('textbox').first()).toHaveValue('Role');

	await screen.rerender({ ...props, items: [name('tom', 'Tom')], primaryId: 'tom' });
	await expect.element(screen.getByRole('textbox').first()).toHaveValue('Tom');
});

it('shows typed words while someone types, as one undo step and one save', async () => {
	timelineStore.__resetForTesting();
	commandHistory.clearHistory();
	timelineStore.setAll({
		tracks: [
			{
				id: 'track-video-main',
				name: 'V1',
				kind: 'video',
				order: 0,
				height: 60,
				locked: false,
				visible: true,
				muted: false,
				solo: false
			}
		],
		items: [{ ...name('title', 'Old'), text: 'Old', textSpans: undefined }]
	});
	const onedit = vi.fn();
	const live = () => timelineStore.itemById.get('title')!;
	const screen = await render(TextSection, {
		defaultOpen: true,
		onedit,
		items: [live()],
		primaryId: 'title'
	});
	const field = screen.getByRole('textbox').first();
	await userEvent.fill(field, 'New');
	await expect.poll(() => live().text).toBe('New');
	await userEvent.type(field, ' words');
	await expect.poll(() => live().text).toBe('New words');
	expect(commandHistory.canUndo).toBe(false);
	expect(onedit).not.toHaveBeenCalled();

	// Leaving the field, here because the clip is no longer selected, ends the typing.
	await screen.unmount();
	expect(onedit).toHaveBeenCalledTimes(1);
	expect(commandHistory.undoStack).toHaveLength(1);
	commandHistory.undo();
	expect(live().text).toBe('Old');
});

it('opens text just added ready to type over, and Escape gives the keys back', async () => {
	const props = { defaultOpen: true, onedit: vi.fn() };
	const old = await render(TextSection, { ...props, items: [name('a', 'A')], primaryId: 'a' });
	expect(document.activeElement).toBe(document.body);
	await old.unmount();

	inspectorView.typeOver = 'title';
	const escaped = vi.fn();
	window.addEventListener('keydown', escaped);
	const screen = await render(TextSection, {
		...props,
		items: [{ ...name('title', 'Your text'), text: 'Your text', textSpans: undefined }],
		primaryId: 'title'
	});
	const field = screen.getByRole('textbox').first();
	await expect.element(field).toHaveFocus();
	const typed = field.element() as HTMLTextAreaElement;
	expect([typed.selectionStart, typed.selectionEnd]).toEqual([0, 9]);
	expect(inspectorView.typeOver).toBeNull();

	await userEvent.keyboard('{Escape}');
	window.removeEventListener('keydown', escaped);
	expect(document.activeElement).toBe(document.body);
	expect(escaped).not.toHaveBeenCalled();
});
