import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
import { onLocalImageEditorMediaRevoked } from './local-media-url';
import { imageEditorMediaCache } from './media-cache';
import { PhotoLevels } from './photo-levels';
import { onImageEditorSessionChange } from './session-caches';

/** A decoded photo. `image` can be a smaller copy, `width` and `height` are always the photo's own. */
export interface PhotoSource {
	image: HTMLImageElement | HTMLCanvasElement | ImageBitmap;
	width: number;
	height: number;
}

/** Below this a photo decodes and draws quickly enough as it is. */
const LARGE_PHOTO_PIXELS = 4_000_000;

export const photoLevels = new PhotoLevels();
onImageEditorSessionChange(() => photoLevels.clear());
onLocalImageEditorMediaRevoked((url) => photoLevels.evict(url));

/** How many times a photo can be halved and still have a pixel for every one shown at `scale`. */
export function photoLevel(size: { width: number; height: number }, scale: number): number {
	if (size.width * size.height <= LARGE_PHOTO_PIXELS || !(scale > 0)) return 0;
	return Math.max(0, Math.floor(Math.log2(1 / scale) + 1e-6));
}

/** The best copy already decoded, which can be less sharp than `level` asks for. */
export function peekPhoto(mediaID: string, level: number): PhotoSource | null {
	const url = getAuthenticatedMediaURL(`/media/${mediaID}`);
	const image = imageEditorMediaCache.peek(url);
	const reduced = photoLevels.peek(url);
	if (image && !(level > 0 && reduced && photoHasLevel(reduced, level))) return fullPhoto(image);
	return reduced ?? null;
}

export async function loadPhoto(
	mediaID: string,
	level: number,
	signal?: AbortSignal
): Promise<PhotoSource> {
	const url = getAuthenticatedMediaURL(`/media/${mediaID}`);
	if (level > 0) {
		try {
			const photo = await photoLevels.load(url, level);
			signal?.throwIfAborted();
			return photo;
		} catch {
			// Workers cannot decode every format, such as SVG.
			signal?.throwIfAborted();
		}
	}
	return fullPhoto(await imageEditorMediaCache.load(url, signal));
}

/** Whether `photo` has the pixels a level asks for. */
export function photoHasLevel(photo: PhotoSource, level: number): boolean {
	return photo.image.width * 2 ** level >= photo.width - 2 ** level;
}

function fullPhoto(image: HTMLImageElement): PhotoSource {
	return {
		image,
		width: Math.max(1, image.naturalWidth || image.width),
		height: Math.max(1, image.naturalHeight || image.height)
	};
}
