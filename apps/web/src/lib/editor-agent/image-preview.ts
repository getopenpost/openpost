import {
	isVideoThumbnail,
	THUMBNAIL_COVERS,
	THUMBNAIL_VIEWS
} from '#lib/image-editor/actions/layout.ts';
import { imageEditorPageDimensions } from '#lib/image-editor/page-dimensions.ts';
import { withImageEditorScaledPageCanvas } from '#lib/image-editor/static-renderer.ts';
import type { ImageEditorDocument, ImageEditorPage } from '#lib/image-editor/types.ts';
import { EditorAgentOperationError } from './browser-relay';
import { encodeEditorPreviewCanvas, PREVIEW_MAX_EDGE } from './preview';

const GAP = 12;

/** The label YouTube draws over a thumbnail, at the size of one view. */
function drawVideoLength(
	context: OffscreenCanvasRenderingContext2D,
	x: number,
	y: number,
	scale: number
) {
	const { length } = THUMBNAIL_COVERS;
	// YouTube keeps the label readable, so it covers more of a smaller picture.
	const height = Math.max(14, Math.round((length.height - 20) * scale));
	const width = Math.round(height * 2.4);
	const left = x + Math.round((length.x + length.width) * scale) - width - 4;
	const top = y + Math.round((length.y + length.height) * scale) - height - 4;
	context.fillStyle = 'rgb(0 0 0 / 0.8)';
	context.beginPath();
	context.roundRect(left, top, width, height, 3);
	context.fill();
	context.fillStyle = '#ffffff';
	context.font = `600 ${Math.round(height * 0.72)}px sans-serif`;
	context.textAlign = 'center';
	context.textBaseline = 'middle';
	context.fillText('12:34', left + width / 2, top + height / 2 + 1);
}

/**
 * One page as an agent sees it. A video thumbnail also appears at the sizes people meet
 * it in lists, because words that read at full size often do not read there.
 */
export async function renderImagePagePreview(
	document: ImageEditorDocument,
	page: ImageEditorPage,
	signal?: AbortSignal
) {
	const thumbnail = isVideoThumbnail(imageEditorPageDimensions(document, page));
	const canvas = await withImageEditorScaledPageCanvas(
		document,
		page,
		PREVIEW_MAX_EDGE,
		(drawn) => {
			const [large] = THUMBNAIL_VIEWS;
			const scaled = (width: number) => Math.round((width * drawn.height) / drawn.width);
			const sheet = new OffscreenCanvas(
				drawn.width,
				drawn.height + (thumbnail ? GAP + scaled(large) : 0)
			);
			const context = sheet.getContext('2d', { alpha: false });
			if (!context)
				throw new EditorAgentOperationError('render_unavailable', 'Preview canvas is unavailable');
			context.fillStyle = '#ffffff';
			context.fillRect(0, 0, drawn.width, drawn.height);
			context.imageSmoothingQuality = 'high';
			context.drawImage(drawn, 0, 0);
			if (!thumbnail) return sheet;
			context.fillStyle = '#6b7280';
			context.fillRect(0, drawn.height, sheet.width, GAP + scaled(large));
			let x = 0;
			const y = drawn.height + GAP;
			for (const width of THUMBNAIL_VIEWS) {
				context.drawImage(drawn, x, y, width, scaled(width));
				drawVideoLength(context, x, y, width / 1280);
				x += width + GAP;
			}
			return sheet;
		},
		signal
	);
	return {
		...(await encodeEditorPreviewCanvas(canvas)),
		...(thumbnail && { views: `the page, then ${THUMBNAIL_VIEWS.join(' and ')} pixels wide` })
	};
}
