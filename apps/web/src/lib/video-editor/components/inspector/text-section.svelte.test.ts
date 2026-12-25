import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { TimelineItem } from '../../project/types';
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
