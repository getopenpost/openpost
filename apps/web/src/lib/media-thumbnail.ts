export type MediaThumbKind = 'image' | 'video' | 'audio' | 'other';
export type MediaThumbSize = 'sm' | 'md' | 'original';

/** Stored server thumbnail dimensions (apps/server/internal/imageprepare/prepared.go). */
export const MEDIA_THUMB_PX = {
	sm: 150,
	md: 400
} as const;

export interface MediaThumbSource {
	thumbnail_url?: string | null;
	poster_thumbnail_url?: string | null;
	url: string;
}

export interface MediaThumbLabeled {
	alt_text?: string | null;
	original_filename?: string | null;
}

export type MediaThumbItem = MediaThumbSource &
	MediaThumbLabeled & {
		mime_type: string;
	};

export function mediaThumbKind(mimeType: string): MediaThumbKind {
	if (mimeType.startsWith('image/')) return 'image';
	if (mimeType.startsWith('video/')) return 'video';
	if (mimeType.startsWith('audio/')) return 'audio';
	return 'other';
}

/**
 * Picks the smallest stored thumbnail tier that covers `cssSizePx` at 2x pixel density.
 * Pass `maxTier: 'md'` for bounded previews that should not download full-size originals.
 */
export function mediaThumbSizeForCSS(
	cssSizePx: number,
	options: { maxTier?: MediaThumbSize } = {}
): MediaThumbSize {
	const needed = cssSizePx * 2;
	if (needed <= MEDIA_THUMB_PX.sm) return 'sm';
	if (needed <= MEDIA_THUMB_PX.md || options.maxTier === 'md') return 'md';
	return 'original';
}

/** Builds the stored thumbnail or original path for an image media ID. */
export function mediaThumbTierURL(
	mediaId: string,
	size: MediaThumbSize,
	options: { trash?: boolean } = {}
): string {
	const suffix = options.trash ? '?trash=1' : '';
	if (size === 'original') return `/media/${mediaId}${suffix}`;
	return `/media/${mediaId}/thumb/${size}${suffix}`;
}

export function mediaThumbnailURL(item: MediaThumbSource): string {
	return item.thumbnail_url || item.poster_thumbnail_url || item.url || '';
}

export function mediaThumbAlt(item: MediaThumbLabeled, fallback: string): string {
	return item.alt_text || item.original_filename || fallback;
}
