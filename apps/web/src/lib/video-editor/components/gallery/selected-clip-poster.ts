/**
 * The selected clip's poster, so gallery previews of effects, transitions and
 * text styles show the user's own footage. Read on demand when a preview
 * starts (never reactively), decoded once per media item.
 */
import { loadMediaThumbnail } from '../../media/media-thumbnail-source';
import { editorSelection } from '../../editor-selection.svelte';
import { timelineStore } from '../../timeline/stores/timeline-store.svelte';

const decoded = new Map<string, Promise<ImageBitmap | null>>();
const urls = new Map<string, Promise<string | null>>();

function selectedVisualMediaId(): string | null {
	for (const id of editorSelection.ids) {
		const item = timelineStore.itemById.get(id);
		if (item && (item.type === 'video' || item.type === 'image') && item.mediaId)
			return item.mediaId;
	}
	return null;
}

function posterUrl(mediaId: string): Promise<string | null> {
	let pending = urls.get(mediaId);
	if (!pending) {
		pending = loadMediaThumbnail(mediaId)
			.then((source) => (source instanceof Blob ? URL.createObjectURL(source) : source))
			.catch(() => null);
		urls.set(mediaId, pending);
	}
	return pending;
}

/** Object or remote URL of the selected visual clip's poster, or null. */
export function selectedClipPosterUrl(): Promise<string | null> {
	const mediaId = selectedVisualMediaId();
	return mediaId ? posterUrl(mediaId) : Promise.resolve(null);
}

/** The selected visual clip's poster as a bitmap, or null. */
export function selectedClipPosterBitmap(): Promise<ImageBitmap | null> {
	const mediaId = selectedVisualMediaId();
	return mediaId ? mediaPosterBitmap(mediaId) : Promise.resolve(null);
}

export function mediaPosterBitmap(mediaId: string): Promise<ImageBitmap | null> {
	let pending = decoded.get(mediaId);
	if (!pending) {
		pending = posterUrl(mediaId).then(async (url) => {
			if (!url) return null;
			try {
				const response = await fetch(url);
				return await createImageBitmap(await response.blob());
			} catch {
				return null;
			}
		});
		decoded.set(mediaId, pending);
	}
	return pending;
}
