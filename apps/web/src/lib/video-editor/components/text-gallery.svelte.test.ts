import { beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { createDefaultTracks } from '../project/defaults';
import { commandHistory } from '../timeline/commands/command-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { localizedTextStylePresetCopy } from '../typography/text-style-preset-copy';
import TextGallery from './text-gallery.svelte';

beforeEach(() => {
	timelineStore.__resetForTesting();
	commandHistory.clearHistory();
	timelineStore._setTracks(createDefaultTracks());
	timelineStore._setItems([
		{
			id: 'maria',
			trackId: 'track-video-main',
			from: 0,
			durationInFrames: 90,
			label: 'Maria',
			text: 'Maria',
			type: 'text'
		}
	]);
});

it('restyles the selected name on screen, but adds a second one further along', async () => {
	const oninserted = vi.fn();
	const screen = render(TextGallery, {
		oninserted,
		selectedTextItemId: 'maria'
	});
	const card = screen.getByRole('button', {
		name: localizedTextStylePresetCopy('lower-third').label,
		exact: true
	});

	timelineStore._setCurrentFrame(300);
	await card.click();
	expect(timelineStore.items).toHaveLength(2);
	expect(timelineStore.itemById.get('maria')).toMatchObject({
		from: 0,
		text: 'Maria'
	});
	expect(timelineStore.items.find((item) => item.id !== 'maria')).toMatchObject({ from: 300 });
	expect(oninserted).toHaveBeenCalledOnce();

	timelineStore._setCurrentFrame(30);
	await card.click();
	expect(timelineStore.items).toHaveLength(2);
	expect(oninserted).toHaveBeenCalledOnce();
});
