import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
import { uploadMediaFile } from '#lib/media-upload-client.ts';
import { m } from '#lib/paraglide/messages.js';
import type { BackgroundRemovalProgress, ImageEditorBackgroundRemoval } from './background-removal';
import { storeGuestImageEditorMedia } from './local-persistence';

/** The photo is too large to cut out as it is; the caller may retry with `shrinkLarge`. */
export class ImageEditorCutoutTooLargeError extends Error {}

interface ImageEditorCutoutOptions {
	mediaID: string;
	name: string;
	workspaceID: string;
	designID: string;
	pageID: string;
	guestMode: boolean;
	removal: ImageEditorBackgroundRemoval;
	modelBaseURL: string;
	shrinkLarge: boolean;
	onStage?: (stage: 'optimizing' | 'saving') => void;
	onProgress?: (progress: BackgroundRemovalProgress) => void;
}

/** Cuts the subject out of a stored photo and stores the result. Returns the new media ID. */
export async function cutOutImageSubject(options: ImageEditorCutoutOptions): Promise<string> {
	const response = await fetch(getAuthenticatedMediaURL(`/media/${options.mediaID}`), {
		credentials: 'include'
	});
	if (!response.ok) throw new Error(m.image_editor_background_source_failed());
	let source = await response.blob();
	const bitmap = await createImageBitmap(source);
	const pixels = bitmap.width * bitmap.height;
	const longest = Math.max(bitmap.width, bitmap.height);
	bitmap.close();
	if (source.size > 15 * 1024 * 1024 || pixels > 16_000_000 || longest > 4096) {
		if (!options.shrinkLarge) throw new ImageEditorCutoutTooLargeError();
		options.onStage?.('optimizing');
		source = await shrinkSource(source);
	}
	const result = await options.removal.remove(source, options.modelBaseURL, options.onProgress);
	options.onStage?.('saving');
	const file = new File([result], `${options.name || 'image'}-no-background.png`, {
		type: 'image/png'
	});
	const stored = options.guestMode
		? await storeGuestImageEditorMedia(options.designID, file)
		: await uploadMediaFile({
				workspaceId: options.workspaceID,
				file,
				source: 'background_removal',
				parentMediaId: options.mediaID,
				designDocumentId: options.designID,
				designPageId: options.pageID,
				retentionClass: 'library'
			});
	return stored.id;
}

async function shrinkSource(source: Blob): Promise<Blob> {
	const bitmap = await createImageBitmap(source);
	const scale = Math.min(
		1,
		3072 / Math.max(bitmap.width, bitmap.height),
		Math.sqrt(12_000_000 / (bitmap.width * bitmap.height))
	);
	const canvas = document.createElement('canvas');
	canvas.width = Math.max(1, Math.round(bitmap.width * scale));
	canvas.height = Math.max(1, Math.round(bitmap.height * scale));
	const context = canvas.getContext('2d');
	if (!context) {
		bitmap.close();
		throw new Error(m.image_editor_background_preparation_failed());
	}
	context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
	bitmap.close();
	return await new Promise<Blob>((resolve, reject) => {
		canvas.toBlob(
			(blob) =>
				blob ? resolve(blob) : reject(new Error(m.image_editor_background_prepare_failed())),
			'image/png'
		);
	});
}
