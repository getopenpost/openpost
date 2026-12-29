import type { ScreenshotDocument } from '@openpost/query-catalog';
import {
	createScreenshotDesign,
	exportScreenshotDesign,
	previewScreenshot
} from '#lib/screenshot-templates/api.ts';
import { memeInput } from '#lib/screenshot-templates/meme.ts';
import { memeGeneratorAPI, memePreviewDataURL } from '#lib/meme-generator/api.ts';
import type { MediaUploadResult } from '#lib/media-upload-client.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import { m } from '#lib/paraglide/messages.js';

export interface PostVisual {
	url: string;
	aspectRatio?: number;
	document: ScreenshotDocument;
}

export async function renderPostVisual(
	workspaceId: string,
	recipe: ScreenshotDocument,
	signal?: AbortSignal
): Promise<PostVisual> {
	if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
	if (recipe.meme) {
		const image = await memeGeneratorAPI.preview(memeInput(workspaceId, recipe.meme, signal));
		signal?.throwIfAborted();
		const url = memePreviewDataURL(image);
		const aspectRatio = await dataURLAspectRatio(url);
		signal?.throwIfAborted();
		return { url, document: recipe, aspectRatio };
	}
	const image = await previewScreenshot(workspaceId, recipe, 2, signal);
	signal?.throwIfAborted();
	return { url: image.url, document: recipe, aspectRatio: image.width / image.height };
}

async function dataURLAspectRatio(url: string): Promise<number | undefined> {
	const bitmap = await createImageBitmap(await (await fetch(url)).blob());
	const ratio = bitmap.width / bitmap.height;
	bitmap.close();
	return ratio;
}

export function releasePostVisual(visual: PostVisual): void {
	if (visual.url.startsWith('blob:')) URL.revokeObjectURL(visual.url);
}

// The server renders and saves every visual at publishing size, memes
// included, and keeps the editable design linked to the saved media.
export async function savePostVisual(
	workspaceId: string,
	visual: Pick<PostVisual, 'document'>,
	altText: string,
	signal?: AbortSignal
): Promise<MediaUploadResult> {
	function checkWorkspace() {
		signal?.throwIfAborted();
		if (workspaceCtx.currentWorkspace?.id !== workspaceId)
			throw new Error(m.templates_workspace_changed());
	}
	checkWorkspace();
	const design = await createScreenshotDesign(workspaceId, visual.document);
	checkWorkspace();
	const media = await exportScreenshotDesign(design.id, design.revision, altText);
	checkWorkspace();
	return media;
}

export async function renderOptionMedia(
	workspaceId: string,
	option: import('./client').PublicationPostOption,
	saved = new Map<string, string>(),
	signal?: AbortSignal
) {
	const rendered: Array<{ account_id: string; media_id: string }> = [];
	signal?.throwIfAborted();
	for (const destination of option.destinations) {
		const recipe = destination.media.document;
		if (!recipe) continue;
		const key = JSON.stringify(recipe);
		let id = saved.get(key);
		if (!id) {
			id = (
				await savePostVisual(
					workspaceId,
					{ document: recipe },
					destination.media.alt_text ?? '',
					signal
				)
			).id;
			saved.set(key, id);
		}
		rendered.push({ account_id: destination.account_id, media_id: id });
	}
	return rendered;
}
