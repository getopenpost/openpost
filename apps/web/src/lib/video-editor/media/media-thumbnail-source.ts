import {
	mediaThumbnailPath,
	readBlob,
	requireWorkspaceRoot
} from '@openpost/editor-shared/workspace';
import { getMediaObjectUrl } from './media-source';
import { mediaPool } from './pool.svelte';

/** The stored poster of a media item: a blob from the workspace, or a URL for cloud and images. */
export async function loadMediaThumbnail(id: string): Promise<Blob | string | null> {
	const media = mediaPool.get(id);
	if (!media) return null;
	if (media.storageType === 'cloud') {
		if (media.remoteThumbnailUrl) return media.remoteThumbnailUrl;
		return media.tags.includes('image') ? getMediaObjectUrl(media) : null;
	}
	const thumbnail = await readBlob(requireWorkspaceRoot(), mediaThumbnailPath(id));
	if (thumbnail) return thumbnail;
	return media.tags.includes('image') ? getMediaObjectUrl(media) : null;
}
