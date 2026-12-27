/**
 * Resolve an object URL for playing a media item. Callers must revoke.
 */

import type { MediaMetadata } from '@openpost/editor-shared/media';
import { releasePooledVideosForUrl } from '../preview/video-pool';
import { resolveMediaBlob } from './resolve-media-blob';

interface MediaUrlEntry {
	media: MediaMetadata;
	controller: AbortController;
	promise: Promise<string>;
	url?: string;
}

const urlCache = new Map<string, MediaUrlEntry>();

export async function getMediaObjectUrl(media: MediaMetadata): Promise<string> {
	const cached = urlCache.get(media.id);
	if (cached) {
		if (cached.media === media || cached.url) return cached.promise;
		// The pending read belongs to an older record, such as an import placeholder without a
		// file yet. Its failure says nothing about this record.
		return cached.promise.catch((error) => {
			if (cached.controller.signal.aborted) throw error;
			return getMediaObjectUrl(media);
		});
	}
	const controller = new AbortController();
	const entry: MediaUrlEntry = {
		media,
		controller,
		promise: resolveMediaBlob(media, { signal: controller.signal })
			.then((blob) => {
				// Native file reads cannot abort, so fence their completion before creating a URL.
				controller.signal.throwIfAborted();
				entry.url = URL.createObjectURL(blob);
				return entry.url;
			})
			.catch((error) => {
				if (urlCache.get(media.id) === entry) urlCache.delete(media.id);
				throw error;
			})
	};
	urlCache.set(media.id, entry);
	return entry.promise;
}

/**
 * Makes the next request read the source again, after its file moved. The old URL
 * stays valid until its holder passes it to `releaseStaleMediaObjectUrl`.
 */
export function refreshMediaObjectUrl(mediaId: string): void {
	urlCache.delete(mediaId);
}

/** Revokes a URL its holder stopped using, unless it is still the current one. */
export function releaseStaleMediaObjectUrl(mediaId: string, url: string): void {
	if (urlCache.get(mediaId)?.url !== url) URL.revokeObjectURL(url);
}

export function revokeMediaObjectUrl(mediaId: string): void {
	const entry = urlCache.get(mediaId);
	if (!entry) return;
	urlCache.delete(mediaId);
	entry.controller.abort();
	if (entry.url) {
		releasePooledVideosForUrl(entry.url);
		URL.revokeObjectURL(entry.url);
	}
}
