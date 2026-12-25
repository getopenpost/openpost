import { flushSync } from 'svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDefaultTracks } from '../project/defaults';
import type { TimelineItem } from '../project/types';
import { commandHistory, execute } from '../timeline/commands/command-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { offerToCloseGaps } from './gap-offer.svelte';

const toasts = vi.hoisted(() => ({ shown: [] as Array<{ message: string; onClose(): void }> }));
vi.mock('#lib/toast.ts', () => ({
	showToast: (message: string, _tone: string, options: { onClose(): void }) =>
		toasts.shown.push({ message, onClose: options.onClose }),
	dismissToast: () => {}
}));

let stop: () => void;
const clip = (id: string, from: number): TimelineItem => ({
	id,
	trackId: 'track-video-main',
	from,
	durationInFrames: 60,
	label: id,
	type: 'video'
});
const trimStart = (id: string, frames: number) =>
	execute('TRIM_ITEM', () => {
		const item = timelineStore.itemById.get(id)!;
		timelineStore._updateItems([
			{
				id,
				patch: { from: item.from + frames, durationInFrames: item.durationInFrames - frames }
			}
		]);
	});

beforeEach(() => {
	timelineStore.__resetForTesting();
	commandHistory.clearHistory();
	toasts.shown.length = 0;
	timelineStore._setTracks(createDefaultTracks());
	const main = timelineStore.tracks.find((track) => track.kind === 'video')!.id;
	timelineStore._setItems(
		[clip('a', 0), clip('b', 60)].map((item) => ({ ...item, trackId: main }))
	);
	stop = $effect.root(() => offerToCloseGaps());
	flushSync();
});
afterEach(() => stop());

it('offers after the edit, not after undo or redo, and stops once refused twice', () => {
	trimStart('a', 15);
	flushSync();
	expect(toasts.shown).toHaveLength(1);

	commandHistory.undo();
	flushSync();
	commandHistory.redo();
	flushSync();
	expect(toasts.shown).toHaveLength(1);

	trimStart('b', 10);
	flushSync();
	toasts.shown.at(-1)!.onClose();
	trimStart('b', 10);
	flushSync();
	toasts.shown.at(-1)!.onClose();
	expect(toasts.shown).toHaveLength(3);

	trimStart('b', 10);
	flushSync();
	expect(toasts.shown).toHaveLength(3);
});
