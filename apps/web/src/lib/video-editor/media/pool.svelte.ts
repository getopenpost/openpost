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

interface MediaPoolState {
	order: string[];
	entries: Record<string, MediaPoolEntry>;
	thumbnailRevision: number;
}

const state = $state<MediaPoolState>({
	order: [],
	entries: {},
	thumbnailRevision: 0
});

let mutationVersion = 0;
const rawMediaById = new Map<string, MediaMetadata>();

export const mediaPool = {
	get order(): string[] {
		return state.order;
	},
	get revision(): number {
		return mutationVersion;
	},
	rawMedia(id: string): MediaMetadata | undefined {
		return rawMediaById.get(id);
	},
	get mediaList(): MediaMetadata[] {
		return state.order
			.map((id) => state.entries[id]?.media)
			.filter((m): m is MediaMetadata => m !== undefined);
	},
	get thumbnailRevision(): number {
		return state.thumbnailRevision;
	},
	get(id: string): MediaMetadata | undefined {
		return state.entries[id]?.media;
	},
	entry(id: string): MediaPoolEntry | undefined {
		return state.entries[id];
	},

	upsert(media: MediaMetadata, status: MediaPreparationStatus, progress = 1): void {
		if (!state.entries[media.id]) state.order.push(media.id);
		rawMediaById.set(media.id, media);
		state.entries[media.id] = { media, status, progress };
		mutationVersion += 1;
	},

	setStatus(id: string, status: MediaPreparationStatus, error?: string): void {
		const entry = state.entries[id];
		if (!entry) return;
		entry.status = status;
		if (error !== undefined) entry.error = error;
	},

	remove(id: string): void {
		delete state.entries[id];
		rawMediaById.delete(id);
		state.order = state.order.filter((existing) => existing !== id);
		mutationVersion += 1;
	},

	loadAll(media: MediaMetadata[]): void {
		state.order = [];
		state.entries = {};
		rawMediaById.clear();
		for (const item of media) {
			if (!state.entries[item.id]) state.order.push(item.id);
			rawMediaById.set(item.id, item);
			state.entries[item.id] = { media: item, status: 'ready', progress: 1 };
		}
		mutationVersion += 1;
	},

	clear(): void {
		state.order = [];
		state.entries = {};
		rawMediaById.clear();
		mutationVersion += 1;
	},

	notifyThumbnailsChanged(): void {
		state.thumbnailRevision += 1;
	}
};
