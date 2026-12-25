import type { ImageEditorTransform } from './types';

export interface ScreenBox {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

export interface BarPlace {
	left: number;
	top: number;
}

interface Size {
	width: number;
	height: number;
}

/** The upright box around layers, which turn around their top left corner, on the pasteboard. */
export function selectionScreenBox(
	transforms: readonly ImageEditorTransform[],
	view: { page: Size; viewport: Size; zoom: number; panX: number; panY: number }
): ScreenBox | null {
	const xs: number[] = [];
	const ys: number[] = [];
	const originX = view.viewport.width / 2 + view.panX - (view.page.width * view.zoom) / 2;
	const originY = view.viewport.height / 2 + view.panY - (view.page.height * view.zoom) / 2;
	for (const { x, y, width, height, rotation } of transforms) {
		const angle = (rotation * Math.PI) / 180;
		for (const [w, h] of [
			[0, 0],
			[width, 0],
			[0, height],
			[width, height]
		]) {
			xs.push(originX + (x + w * Math.cos(angle) - h * Math.sin(angle)) * view.zoom);
			ys.push(originY + (y + w * Math.sin(angle) + h * Math.cos(angle)) * view.zoom);
		}
	}
	if (xs.length === 0) return null;
	return {
		left: Math.min(...xs),
		top: Math.min(...ys),
		right: Math.max(...xs),
		bottom: Math.max(...ys)
	};
}

/**
 * Where a bar goes so that it stays whole on screen and off the selection: under it, else over it,
 * past the rotate handle, else at the foot of the view when the selection fills it.
 */
export function placeBesideSelection(
	box: ScreenBox,
	bar: Size,
	area: Size,
	{ gap = 14, handle = 44, edge = 8 } = {}
): BarPlace {
	const left = Math.max(
		edge,
		Math.min((box.left + box.right) / 2 - bar.width / 2, area.width - bar.width - edge)
	);
	const below = Math.max(edge, box.bottom + gap);
	const above = Math.min(area.height - edge, box.top - handle) - bar.height;
	const lowest = area.height - bar.height - edge;
	return { left, top: below <= lowest ? below : above >= edge ? above : lowest };
}
