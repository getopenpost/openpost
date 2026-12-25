import { imageEditorPageDimensions } from '#lib/image-editor/page-dimensions.ts';
import { withImageEditorScaledPageCanvas } from '#lib/image-editor/static-renderer.ts';
import type { ImageEditorDocument } from '#lib/image-editor/types.ts';
import { EditorAgentOperationError } from './browser-relay';
import { encodeEditorSheet } from './preview';

const SHEET_EDGE = 1600;
const LARGEST_CELL = 720;
const GAP = 12;
const LABEL = 26;

/** Rows and columns that give pages of this shape the largest cells. */
function sheetGrid(count: number, aspect: number): { columns: number; cell: number } {
	let best = { columns: 1, cell: 0 };
	for (let columns = 1; columns <= count; columns++) {
		const rows = Math.ceil(count / columns);
		const width = (SHEET_EDGE - GAP * (columns + 1)) / columns;
		const height = (SHEET_EDGE - GAP) / rows - GAP - LABEL;
		const cell = Math.floor(Math.min(width, height * aspect, LARGEST_CELL));
		if (cell > best.cell) best = { columns, cell };
	}
	return best;
}

/** Draws pages with the capped renderer onto one labelled picture. */
export async function renderImagePageSheet(
	document: ImageEditorDocument,
	pageIDs: readonly string[],
	signal?: AbortSignal
): Promise<Record<string, string | number>> {
	const pages = document.pages.filter((page) => pageIDs.includes(page.id));
	const sizes = pages.map((page) => imageEditorPageDimensions(document, page));
	// Pages of different sizes share a cell shape; each one is centred in its cell.
	const aspect = Math.max(...sizes.map(({ width, height }) => width / height));
	const tallest = Math.min(...sizes.map(({ width, height }) => width / height));
	const { columns, cell } = sheetGrid(pages.length, (aspect + tallest) / 2);
	const cellHeight = Math.round((cell * 2) / (aspect + tallest));
	const maxCellEdge = Math.max(1, Math.min(LARGEST_CELL, Math.max(cell, cellHeight)));
	const rows = Math.ceil(pages.length / columns);
	const canvas = new OffscreenCanvas(
		columns * (cell + GAP) + GAP,
		rows * (cellHeight + LABEL + GAP) + GAP
	);
	const context = canvas.getContext('2d', { alpha: false });
	if (!context)
		throw new EditorAgentOperationError('render_unavailable', 'Preview canvas is unavailable');
	context.fillStyle = '#6b7280';
	context.fillRect(0, 0, canvas.width, canvas.height);
	context.imageSmoothingQuality = 'high';
	context.font = '600 16px sans-serif';
	context.textBaseline = 'middle';
	for (const [index, page] of pages.entries()) {
		signal?.throwIfAborted();
		const x = GAP + (index % columns) * (cell + GAP);
		const y = GAP + Math.floor(index / columns) * (cellHeight + LABEL + GAP);
		context.fillStyle = '#ffffff';
		context.fillText(`${document.pages.indexOf(page) + 1}  ${page.name}`, x, y + LABEL / 2, cell);
		await withImageEditorScaledPageCanvas(
			document,
			page,
			maxCellEdge,
			(renderedCanvas) => {
				const scale = Math.min(cell / renderedCanvas.width, cellHeight / renderedCanvas.height);
				const width = renderedCanvas.width * scale;
				const height = renderedCanvas.height * scale;
				context.drawImage(
					renderedCanvas,
					x + (cell - width) / 2,
					y + LABEL + (cellHeight - height) / 2,
					width,
					height
				);
			},
			signal
		);
	}
	return { columns, page_count: pages.length, ...(await encodeEditorSheet(canvas)) };
}
