/**
 * Sequential-friendly spatial index over paint-ordered timeline items.
 *
 * Avoids O(N) per-frame array scans and `.slice()` allocations on long timelines with hundreds
 * of captions/clips (such as 30-minute talks) while preserving exact paint order on both
 * sequential playback and random seeks.
 */
import type { TimelineItem } from '../project/types';
import { isVisibleAtFrame } from './render-plan';

interface IndexedItem {
	item: TimelineItem;
	paintIndex: number;
	start: number;
	end: number;
}

const EMPTY_ITEMS: readonly TimelineItem[] = Object.freeze([]);

function insertByPaintOrder(active: IndexedItem[], entry: IndexedItem): void {
	let pos = active.length;
	while (pos > 0 && active[pos - 1]!.paintIndex > entry.paintIndex) pos--;
	active.splice(pos, 0, entry);
}

export class ActiveItemsIndex {
	private readonly paintIndexById = new Map<string, number>();
	private readonly masks: readonly IndexedItem[];
	private readonly visibleByStart: readonly IndexedItem[];
	private active: IndexedItem[] = [];
	private nextStartIdx = 0;
	private lastFrame = Number.POSITIVE_INFINITY;

	constructor(orderedItems: readonly TimelineItem[]) {
		const masks: IndexedItem[] = [];
		const visible: IndexedItem[] = [];
		for (let i = 0; i < orderedItems.length; i++) {
			const item = orderedItems[i]!;
			this.paintIndexById.set(item.id, i);
			const entry: IndexedItem = {
				item,
				paintIndex: i,
				start: item.from,
				end: item.from + item.durationInFrames
			};
			if (item.type === 'shape' && item.isMask === true) masks.push(entry);
			else visible.push(entry);
		}
		visible.sort((a, b) => a.start - b.start || a.paintIndex - b.paintIndex);
		this.masks = masks;
		this.visibleByStart = visible;
	}

	/** Visible mask shapes at `frame`, in paint order. O(1) when the timeline has no masks. */
	masksAt(frame: number): readonly TimelineItem[] {
		if (this.masks.length === 0) return EMPTY_ITEMS;
		const out: TimelineItem[] = [];
		for (let i = 0; i < this.masks.length; i++) {
			const item = this.masks[i]!.item;
			if (isVisibleAtFrame(item, frame)) out.push(item);
		}
		return out;
	}

	/** Paint-order index of `itemId`, or -1 if absent. */
	paintIndexOf(itemId: string): number {
		return this.paintIndexById.get(itemId) ?? -1;
	}

	/** Visible non-mask items at `frame`, in exact paint order. */
	visibleAt(frame: number): readonly TimelineItem[] {
		this.seekTo(frame);
		if (this.active.length === 0) return EMPTY_ITEMS;
		const out: TimelineItem[] = [];
		for (let i = 0; i < this.active.length; i++) out.push(this.active[i]!.item);
		return out;
	}

	/**
	 * Visible non-mask items strictly above `clipId` in paint order (or all visible non-mask items
	 * if `clipId` is not present, matching `orderedItems.slice(findIndex + 1)`).
	 */
	visibleAbove(frame: number, clipId: string): readonly TimelineItem[] {
		this.seekTo(frame);
		if (this.active.length === 0) return EMPTY_ITEMS;
		const minPaintIndex = this.paintIndexOf(clipId);
		const out: TimelineItem[] = [];
		for (let i = 0; i < this.active.length; i++) {
			const entry = this.active[i]!;
			if (entry.paintIndex > minPaintIndex) out.push(entry.item);
		}
		return out;
	}

	private seekTo(frame: number): void {
		if (frame === this.lastFrame) return;
		if (frame < this.lastFrame) {
			this.active.length = 0;
			this.nextStartIdx = 0;
		} else if (this.active.length > 0) {
			let write = 0;
			for (let read = 0; read < this.active.length; read++) {
				const entry = this.active[read]!;
				if (isVisibleAtFrame(entry.item, frame)) this.active[write++] = entry;
			}
			this.active.length = write;
		}
		const all = this.visibleByStart;
		while (this.nextStartIdx < all.length && all[this.nextStartIdx]!.start <= frame) {
			const entry = all[this.nextStartIdx]!;
			this.nextStartIdx++;
			if (isVisibleAtFrame(entry.item, frame)) insertByPaintOrder(this.active, entry);
		}
		this.lastFrame = frame;
	}
}
