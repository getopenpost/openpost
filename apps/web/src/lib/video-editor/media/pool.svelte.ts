/**
 * Media pool store — every media item known to this workspace project.
 *
 * Svelte 5 runes module. Import actions update it optimistically with
 * per-media preparation progress.
 */

import type { MediaMetadata } from '@openpost/editor-shared/media';

export type MediaPreparationStatus = 'importing' | 'ready' | 'failed';

export interface MediaPoolEntry {
	media: MediaMetadata;
	status: MediaPreparationStatus;
	progress: number;
	error?: string;
}

let order = $state.raw<string[]>([]);
let entries = $state.raw<Record<string, MediaPoolEntry>>({});
let mediaList = $state.raw<MediaMetadata[]>([]);
let thumbnailRevision = $state(0);

function buildMediaList(
	nextOrder: readonly string[],
	nextEntries: Record<string, MediaPoolEntry>
): MediaMetadata[] {
	const list: MediaMetadata[] = [];
	for (let i = 0; i < nextOrder.length; i++) {
		const entry = nextEntries[nextOrder[i]!];
		if (entry) list.push(entry.media);
	}
	return list;
}

export const mediaPool = {
	get order(): string[] {
		return order;
	},
	get mediaList(): MediaMetadata[] {
		return mediaList;
	},
	get thumbnailRevision(): number {
		return thumbnailRevision;
	},
	get(id: string): MediaMetadata | undefined {
		return entries[id]?.media;
	},
	entry(id: string): MediaPoolEntry | undefined {
		return entries[id];
	},

	upsert(media: MediaMetadata, status: MediaPreparationStatus, progress = 1): void {
		const nextOrder = entries[media.id] ? order : [...order, media.id];
		const nextEntries = { ...entries, [media.id]: { media, status, progress } };
		order = nextOrder;
		entries = nextEntries;
		mediaList = buildMediaList(nextOrder, nextEntries);
	},

	setStatus(id: string, status: MediaPreparationStatus, error?: string): void {
		const entry = entries[id];
		if (!entry) return;
		const nextError = error !== undefined ? error : entry.error;
		if (entry.status === status && entry.error === nextError) return;
		const updated: MediaPoolEntry = { ...entry, status };
		if (nextError !== undefined) updated.error = nextError;
		entries = { ...entries, [id]: updated };
	},

	remove(id: string): void {
		if (!entries[id]) return;
		const { [id]: _removed, ...rest } = entries;
		const nextOrder = order.filter((existing) => existing !== id);
		entries = rest;
		order = nextOrder;
		mediaList = buildMediaList(nextOrder, rest);
	},

	loadAll(media: MediaMetadata[]): void {
		const nextOrder: string[] = [];
		const nextEntries: Record<string, MediaPoolEntry> = {};
		for (let i = 0; i < media.length; i++) {
			const item = media[i]!;
			if (!nextEntries[item.id]) nextOrder.push(item.id);
			nextEntries[item.id] = { media: item, status: 'ready', progress: 1 };
		}
		order = nextOrder;
		entries = nextEntries;
		mediaList = buildMediaList(nextOrder, nextEntries);
	},

	clear(): void {
		if (order.length === 0 && mediaList.length === 0) return;
		order = [];
		entries = {};
		mediaList = [];
	},

	notifyThumbnailsChanged(): void {
		thumbnailRevision += 1;
	}
};
