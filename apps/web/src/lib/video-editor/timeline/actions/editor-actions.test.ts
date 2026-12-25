import { beforeEach, describe, expect, it } from 'vitest';
import { createDefaultTracks } from '#lib/video-editor/project/defaults.ts';
import type { TimelineItem } from '#lib/video-editor/project/types.ts';
import { sequenceStore } from '#lib/video-editor/sequences/sequence-store.svelte.ts';
import { frameToSourceSeconds } from '../../media/render-plan';
import { commandHistory } from '../commands/command-store.svelte';
import { itemClipboardStore } from '../stores/item-clipboard-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { createCompound, dissolveCompound } from './compound';
import { copyTimelineItems, pasteTimelineItems } from './item-clipboard';
import {
	addCrossfadeAfter,
	applyTransitionAtClip,
	clipBeforeNearestCut,
	setTransitionPresentation
} from './transition-edits';
import { transitionsStore } from './transitions-store.svelte';

function clip(id: string, from: number, overrides: Partial<TimelineItem> = {}): TimelineItem {
	return {
		id,
		trackId: 'track-video-main',
		from,
		durationInFrames: 60,
		label: id,
		type: 'video',
		mediaId: 'media',
		sourceStart: 30,
		sourceEnd: 90,
		sourceDuration: 300,
		sourceFps: 30,
		...overrides
	};
}

beforeEach(() => {
	timelineStore.__resetForTesting();
	timelineStore._setTracks(createDefaultTracks());
	transitionsStore.clear();
	itemClipboardStore.clear();
	commandHistory.clearHistory();
});

describe('transition edits', () => {
	it('adds a crossfade to the next touching clip', () => {
		timelineStore._setItems([clip('left', 0), clip('right', 60)]);
		const result = addCrossfadeAfter({ itemId: 'left' });
		expect(result.ok).toBe(true);
		expect(transitionsStore.list).toHaveLength(1);
		expect(transitionsStore.list[0]).toMatchObject({
			fromItemId: 'left',
			toItemId: 'right'
		});
	});

	it('reports a missing neighbour instead of adding a transition', () => {
		timelineStore._setItems([clip('only', 0)]);
		expect(addCrossfadeAfter({ itemId: 'only' })).toEqual({
			ok: false,
			code: 'no-neighbor'
		});
		expect(transitionsStore.list).toHaveLength(0);
	});

	it('restyles the transition at a clip edge instead of adding a second one', () => {
		timelineStore._setItems([clip('left', 0), clip('right', 60)]);
		const first = applyTransitionAtClip({
			itemId: 'left',
			presentation: 'fade'
		});
		const second = applyTransitionAtClip({
			itemId: 'left',
			presentation: 'wipe',
			direction: 'from-right'
		});
		expect(first.ok && second.ok && second.transitionId).toBe(first.ok && first.transitionId);
		expect(transitionsStore.list).toHaveLength(1);
		expect(transitionsStore.list[0]?.presentation).toBe('wipe');
	});

	it('adds a transition after a clip used to its last frame by fitting it into the still image', () => {
		const fullLength = clip('talk', 0, { sourceStart: 0, sourceEnd: 60, sourceDuration: 60 });
		const still = clip('tram', 60, {
			type: 'image',
			mediaId: 'tram',
			sourceStart: undefined,
			sourceEnd: undefined,
			sourceDuration: undefined,
			sourceFps: undefined
		});
		timelineStore._setItems([fullLength, still]);
		const result = applyTransitionAtClip({ itemId: 'talk', presentation: 'fade' });
		expect(result.ok).toBe(true);
		expect(transitionsStore.list).toHaveLength(1);
	});

	it('adds a transition between two whole clips by holding their edge pictures', () => {
		const full = { sourceStart: 0, sourceEnd: 60, sourceDuration: 60, sourceFps: 30 };
		timelineStore._setItems([clip('a', 0, full), clip('b', 60, full)]);
		expect(applyTransitionAtClip({ itemId: 'b', presentation: 'fade' }).ok).toBe(true);
		const [a, b] = timelineStore.items;
		expect([a!.from, b!.from]).toEqual([0, 60]);
		// The last picture of a 60 frame file is number 59; the first is number 0.
		expect(frameToSourceSeconds(a!, 59, 30)).toBeCloseTo(59 / 30);
		expect(frameToSourceSeconds(a!, 70, 30)).toBeCloseTo(59 / 30);
		expect(frameToSourceSeconds(b!, 50, 30)).toBe(0);
	});

	it('finds the cut closest to the playhead', () => {
		timelineStore._setItems([clip('a', 0), clip('b', 60), clip('c', 120), clip('alone', 300)]);
		expect(clipBeforeNearestCut(70)).toBe('a');
		expect(clipBeforeNearestCut(100)).toBe('b');
		expect(clipBeforeNearestCut(330)).toBe('b');
		timelineStore._setItems([clip('alone', 0)]);
		expect(clipBeforeNearestCut(0)).toBeNull();
	});

	it('says two touching clips are too short, not that no clip touches', () => {
		timelineStore._setItems([
			clip('a', 0, { durationInFrames: 2 }),
			clip('b', 2, { durationInFrames: 2 })
		]);
		expect(applyTransitionAtClip({ itemId: 'a', presentation: 'fade' })).toEqual({
			ok: false,
			code: 'too-short'
		});
	});

	it('refuses to restyle a transition on a locked track', () => {
		timelineStore._setItems([clip('left', 0), clip('right', 60)]);
		const added = addCrossfadeAfter({ itemId: 'left' });
		timelineStore._setTracks(
			timelineStore.tracks.map((track) =>
				track.id === 'track-video-main' ? { ...track, locked: true } : track
			)
		);
		expect(
			setTransitionPresentation({
				transitionId: added.ok ? added.transitionId : '',
				presentation: 'wipe'
			})
		).toEqual({ ok: false, code: 'locked' });
	});
});

describe('compound clips', () => {
	it('nests clips into a compound and dissolves it back', () => {
		timelineStore._setItems([clip('a', 0), clip('b', 60)]);
		const created = createCompound({ itemIds: ['a', 'b'], name: 'Compound' });
		expect(created.ok).toBe(true);
		if (!created.ok) return;
		expect(sequenceStore.compositionById.has(created.compositionId)).toBe(true);
		expect(timelineStore.items.map((item) => item.id)).toEqual(created.wrapperIds);
		const dissolved = dissolveCompound({ itemId: created.wrapperIds[0]! });
		expect(dissolved.ok && dissolved.restored).toHaveLength(2);
		expect(timelineStore.items.every((item) => item.type === 'video')).toBe(true);
	});

	it('reports a clip that is not a compound', () => {
		timelineStore._setItems([clip('a', 0)]);
		expect(dissolveCompound({ itemId: 'a' })).toEqual({
			ok: false,
			code: 'not-compound'
		});
		expect(createCompound({ itemIds: [], name: 'Compound' })).toEqual({
			ok: false,
			code: 'nothing-selected'
		});
	});
});

describe('timeline clipboard', () => {
	it('cuts clips and pastes them at the playhead', () => {
		timelineStore._setItems([clip('a', 0)]);
		expect(copyTimelineItems({ itemIds: ['a'], cut: true, includeLinked: false })).toEqual({
			ok: true,
			copied: 1
		});
		expect(timelineStore.items).toHaveLength(0);
		const pasted = pasteTimelineItems({ frame: 90, trackId: null });
		expect(pasted.ok && pasted.pasted).toHaveLength(1);
		expect(timelineStore.items[0]?.from).toBe(90);
		expect(pasteTimelineItems({ frame: 0, trackId: null })).toEqual({
			ok: false,
			code: 'empty'
		});
	});

	it('copies without removing and reports an empty selection', () => {
		timelineStore._setItems([clip('a', 0)]);
		expect(copyTimelineItems({ itemIds: [], cut: false, includeLinked: false })).toEqual({
			ok: false,
			code: 'nothing-selected'
		});
		expect(copyTimelineItems({ itemIds: ['a'], cut: false, includeLinked: false }).ok).toBe(true);
		expect(timelineStore.items).toHaveLength(1);
		expect(itemClipboardStore.hasItems).toBe(true);
	});
});
