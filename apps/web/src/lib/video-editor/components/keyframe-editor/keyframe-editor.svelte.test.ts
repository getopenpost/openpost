import { expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import KeyframeEditor from './keyframe-editor.svelte';
import { itemKeyframeRows } from './keyframe-rows';
import { timelineStore } from '../../timeline/stores/timeline-store.svelte';
import { keyframeSelectionStore } from '../../timeline/stores/keyframe-selection-store.svelte';
import { commandHistory } from '../../timeline/commands/command-store.svelte';
import { createDefaultTracks } from '../../project/defaults';
import type { TimelineItem } from '../../project/types';
import '../../../../routes/layout.css';

const clip: TimelineItem = {
	id: 'title',
	type: 'text',
	label: 'Title',
	trackId: 'track-video-main',
	from: 0,
	durationInFrames: 90,
	transform: { x: 0, y: 0, width: 400, height: 200, rotation: 0, opacity: 1 },
	keyframes: {
		opacity: { frames: [0, 30, 60], values: [0, 1, 0.5], ids: ['o1', 'o2', 'o3'] },
		rotation: { frames: [0, 60], values: [0, 45], ids: ['r1', 'r2'] }
	}
};

it('applies a named curve to every selected segment from the segment bar', async () => {
	await page.viewport(1280, 720);
	timelineStore.__resetForTesting();
	commandHistory.clearHistory();
	timelineStore._setTracks(createDefaultTracks());
	timelineStore._setItems([clip]);
	keyframeSelectionStore.replace('title', ['o1', 'o2', 'r1']);
	const onedit = vi.fn();
	const screen = await render(KeyframeEditor, {
		host: 'edit',
		item: clip,
		rows: itemKeyframeRows(clip, ['opacity', 'rotation']),
		onscrub: vi.fn(),
		onedit
	});
	screen.container.style.cssText = 'width:1200px;height:400px;display:flex;flex-direction:column';
	await screen.getByRole('button', { name: /^Opacity easing from frame 0 to frame 30/ }).click();
	await page.getByRole('option', { name: 'Snappy', exact: true }).click();
	const item = timelineStore.itemById.get('title')!;
	// The three selected keys start segments; the unselected last key does not change.
	expect(item.keyframes?.opacity?.easings).toEqual(['snappy', 'snappy', 'linear']);
	expect(item.keyframes?.rotation?.easings).toEqual(['snappy', 'linear']);
	expect(commandHistory.undoStack).toHaveLength(1);
	expect(onedit).toHaveBeenCalledOnce();
});
