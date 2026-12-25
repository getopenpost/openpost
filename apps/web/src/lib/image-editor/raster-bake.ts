import { uploadMediaFile } from '#lib/media-upload-client.ts';
import { m } from '#lib/paraglide/messages.js';
import { storeGuestImageEditorMedia } from './local-persistence';
import {
	rasterRenderDocument,
	type ImageEditorRasterBounds,
	type ImageEditorRasterPlan
} from './raster-operations';
import { cropRasterResult } from './raster-result';
import { renderImageEditorPage } from './static-renderer';

/** Draws the layers of a plan into one picture and stores it. The caller commits the plan. */
export async function bakeImageEditorLayers(
	plan: ImageEditorRasterPlan,
	destination: {
		workspaceID: string;
		designID: string;
		guestMode: boolean;
		isCurrent: () => boolean;
	},
	signal: AbortSignal
): Promise<{ mediaID: string; bounds: ImageEditorRasterBounds }> {
	const snapshot = rasterRenderDocument(plan);
	const rendered = await renderImageEditorPage(snapshot, snapshot.pages[0], 0, signal);
	const raster = await cropRasterResult(plan, rendered.blob, signal);
	// An edit made meanwhile already dropped this plan; do not store a picture nobody will use.
	if (!destination.isCurrent()) throw new Error(m.image_editor_raster_stale());
	const file = new File([raster.blob], rendered.filename, { type: 'image/png' });
	const media = destination.guestMode
		? await storeGuestImageEditorMedia(destination.designID, file)
		: await uploadMediaFile({
				workspaceId: destination.workspaceID,
				file,
				source: 'image_editor_edit',
				designDocumentId: destination.designID,
				designPageId: plan.pageID,
				retentionClass: 'library',
				signal
			});
	signal.throwIfAborted();
	return { mediaID: media.id, bounds: raster.bounds };
}
