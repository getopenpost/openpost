import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
import { uploadMediaFile } from '#lib/media-upload-client.ts';
import { m } from '#lib/paraglide/messages.js';
import {
	BackgroundRemovalError,
	type BackgroundRemovalProgress,
	type ImageEditorBackgroundRemoval
} from './background-removal';
import { storeGuestImageEditorMedia } from './local-persistence';

/** The photo is too large to cut out as it is; the caller may retry with `shrinkLarge`. */
export class ImageEditorCutoutTooLargeError extends Error {}

interface ImageEditorCutoutOptions {
	mediaID: string;
	name: string;
	workspaceID: string;
	designID: string;
	designPageID?: string;
	sourceWidth?: number;
	sourceHeight?: number;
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
	const source = await response.blob();
	if (!options.shrinkLarge) {
		let sourceWidth = options.sourceWidth ?? 0;
		let sourceHeight = options.sourceHeight ?? 0;
		if (sourceWidth <= 0 || sourceHeight <= 0) {
			const bitmap = await createImageBitmap(source);
			sourceWidth = bitmap.width;
			sourceHeight = bitmap.height;
			bitmap.close();
		}
		const pixels = sourceWidth * sourceHeight;
		const longest = Math.max(sourceWidth, sourceHeight);
		if (source.size > 15 * 1024 * 1024 || pixels > 16_000_000 || longest > 4096) {
			throw new ImageEditorCutoutTooLargeError();
		}
	} else {
		options.onStage?.('optimizing');
	}
	const result = await options.removal
		.remove(source, options.modelBaseURL, options.onProgress, {
			optimizeLarge: options.shrinkLarge
		})
		.catch((cause) => {
			const code = cause instanceof BackgroundRemovalError ? cause.code : undefined;
			if (code === 'preparation_failed') {
				throw new Error(m.image_editor_background_preparation_failed(), { cause });
			}
			if (code === 'prepare_failed') {
				throw new Error(m.image_editor_background_prepare_failed(), { cause });
			}
			throw cause;
		});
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
				designPageId: options.designPageID,
				retentionClass: 'library'
			});
	return stored.id;
}
