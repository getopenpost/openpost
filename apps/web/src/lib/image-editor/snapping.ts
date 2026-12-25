import type { SelectionPoint } from './selection';

export const SNAP_SCREEN_PX = 10;

export interface ImageEditorSnapBounds {
	left: number;
	top: number;
	width: number;
	height: number;
}

export interface ImageEditorResizeSnap {
	bounds: ImageEditorSnapBounds;
	guideX: number | null;
	guideY: number | null;
}

export interface ImageEditorPointSnap {
	point: SelectionPoint;
	guideX: number | null;
	guideY: number | null;
}

export function imageEditorScreenZoom(
	canvasZoom: number,
	renderedWidth: number,
	logicalWidth: number
): number {
	const internalZoom = Number.isFinite(canvasZoom) ? Math.max(0.01, canvasZoom) : 1;
	if (!Number.isFinite(renderedWidth) || renderedWidth <= 0) return internalZoom;
	if (!Number.isFinite(logicalWidth) || logicalWidth <= 0) return internalZoom;
	return Math.max(0.01, internalZoom * (renderedWidth / logicalWidth));
}

export function nearestSnap(
	value: number,
	candidates: readonly number[],
	threshold: number
): number | null {
	let nearest: number | null = null;
	let distance = threshold + Number.EPSILON;
	for (const candidate of candidates) {
		const nextDistance = Math.abs(candidate - value);
		if (nextDistance > threshold || nextDistance >= distance) continue;
		nearest = candidate;
		distance = nextDistance;
	}
	return nearest;
}

export function snapImageEditorPoint(
	point: SelectionPoint,
	candidatesX: readonly number[],
	candidatesY: readonly number[],
	threshold: number,
	axes: 'both' | 'x' | 'y' = 'both'
): ImageEditorPointSnap {
	const guideX = axes === 'y' ? null : nearestSnap(point.x, candidatesX, threshold);
	const guideY = axes === 'x' ? null : nearestSnap(point.y, candidatesY, threshold);
	return {
		point: {
			...point,
			x: guideX ?? point.x,
			y: guideY ?? point.y
		},
		guideX,
		guideY
	};
}

export function snapImageEditorResize(
	bounds: ImageEditorSnapBounds,
	corner: string,
	candidatesX: readonly number[],
	candidatesY: readonly number[],
	threshold: number
): ImageEditorResizeSnap {
	const next = { ...bounds };
	const right = bounds.left + bounds.width;
	const bottom = bounds.top + bounds.height;
	const horizontalEdge = corner.includes('l') ? 'left' : corner.includes('r') ? 'right' : '';
	const verticalEdge = corner.includes('t') ? 'top' : corner.includes('b') ? 'bottom' : '';
	const horizontalValue = horizontalEdge === 'left' ? bounds.left : right;
	const verticalValue = verticalEdge === 'top' ? bounds.top : bottom;
	const guideX = horizontalEdge ? nearestSnap(horizontalValue, candidatesX, threshold) : null;
	const guideY = verticalEdge ? nearestSnap(verticalValue, candidatesY, threshold) : null;
	const preserveAspect = Boolean(horizontalEdge && verticalEdge);

	if (preserveAspect && guideX !== null && guideY !== null) {
		if (Math.abs(guideX - horizontalValue) <= Math.abs(guideY - verticalValue)) {
			return snapImageEditorResize(bounds, corner, [guideX], [], threshold);
		}
		return snapImageEditorResize(bounds, corner, [], [guideY], threshold);
	}

	if (guideX !== null) {
		const width = horizontalEdge === 'left' ? right - guideX : guideX - bounds.left;
		if (width >= 1) {
			next.width = width;
			if (horizontalEdge === 'left') next.left = guideX;
			if (preserveAspect) {
				next.height = bounds.height * (width / Math.max(1, bounds.width));
				if (verticalEdge === 'top') next.top = bottom - next.height;
			}
		}
	}

	if (guideY !== null) {
		const height = verticalEdge === 'top' ? bottom - guideY : guideY - bounds.top;
		if (height >= 1) {
			next.height = height;
			if (verticalEdge === 'top') next.top = guideY;
			if (preserveAspect) {
				next.width = bounds.width * (height / Math.max(1, bounds.height));
				if (horizontalEdge === 'left') next.left = right - next.width;
			}
		}
	}

	return { bounds: next, guideX, guideY };
}
