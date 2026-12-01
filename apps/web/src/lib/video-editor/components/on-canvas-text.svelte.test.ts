import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { userEvent } from 'vitest/browser';
import { m } from '#lib/paraglide/messages.js';
import type { TimelineItem } from '../project/types';
import OnCanvasTools from './on-canvas-tools.svelte';

const headline: TimelineItem = {
	id: 'headline',
	type: 'text',
	trackId: 'track-video-main',
	from: 0,
	durationInFrames: 90,
	text: 'TOP STORY\nHeadline\nSubhead',
	label: 'TOP STORY',
	spanLayout: 'stack',
	textSpans: [
		{ text: 'TOP STORY', fontSize: 36, color: '#fbbf24' },
		{ text: 'Headline', fontSize: 120 },
		{ text: 'Subhead', fontSize: 48 }
	],
	transform: { x: 0, y: 0, width: 1200, height: 400 }
};

it('edits a styled title one line at a time and commits every line together', async () => {
	const oncommittext = vi.fn();
	const screen = render(OnCanvasTools, {
		item: headline,
		canvasWidth: 1920,
		canvasHeight: 1080,
		currentFrame: 0,
		ontransformdraft: () => {},
		oncropdraft: () => {},
		oncornerpindraft: () => {},
		ontextediting: () => {},
		oncommitvalues: () => true,
		oncommitposition: () => true,
		oncreatespatial: () => true,
		oncommitspatial: () => true,
		oncommittext,
		oncommitcornerpin: () => {},
		onseek: () => {},
		onedit: () => {}
	});

	await screen.getByRole('button', { name: m.video_editor_canvas_tool_text() }).click();
	const lines = screen.getByRole('textbox', { name: m.video_editor_direct_text_editor() });
	await expect.poll(() => lines.elements().length).toBe(3);
	await expect.element(lines.nth(0)).toHaveFocus();

	// Select-all stays inside the focused line; Enter moves to the next line.
	await userEvent.keyboard('{ControlOrMeta>}a{/ControlOrMeta}BREAKING{Enter}');
	await expect.element(lines.nth(1)).toHaveFocus();
	await userEvent.keyboard('{ControlOrMeta>}a{/ControlOrMeta}New title');
	await userEvent.keyboard('{ControlOrMeta>}{Enter}{/ControlOrMeta}');

	expect(oncommittext).toHaveBeenCalledTimes(1);
	expect(oncommittext).toHaveBeenCalledWith('BREAKING\nNew title\nSubhead');
});
