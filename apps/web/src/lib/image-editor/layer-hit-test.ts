import type { FabricModule, FabricObject } from './fabric-types';
import { imageEditorLayerRenderOrder } from './document';
import type { LayerTree } from './layer-tree';
import {
	boundsIntersect,
	colorsWithinTolerance,
	type SelectionBounds,
	type SelectionPoint
} from './selection';
import type { ImageEditorLayer } from './types';

const MAXIMUM_ALPHA_MASK_PIXELS = 1_048_576;
const MINIMUM_VISIBLE_ALPHA = 8;

interface AlphaMask {
	width: number;
	height: number;
	alpha: Uint8Array;
}

interface HitTestPage {
	fabric: FabricModule | null;
	tree: LayerTree;
	objects: ReadonlyMap<string, FabricObject>;
}

/** A page point in an object's own units, measured from its top left corner. */
export function pointInObject(fabric: FabricModule, object: FabricObject, point: SelectionPoint) {
	const { util, Point } = fabric;
	const width = Math.max(1, object.width ?? 1);
	const height = Math.max(1, object.height ?? 1);
	const matrix = object.calcTransformMatrix();
	const local = util.transformPoint(new Point(point.x, point.y), util.invertTransform(matrix));
	const { scaleX, scaleY } = util.qrDecompose(matrix);
	return {
		point: { x: local.x + width / 2, y: local.y + height / 2 },
		width,
		height,
		scale: Math.sqrt(Math.max(0.0001, Math.abs(scaleX * scaleY)))
	};
}

/** Answers which layers are under a point or inside a rectangle. */
export class LayerHitTest {
	private readonly alphaMasks = new WeakMap<FabricObject, AlphaMask>();

	constructor(private readonly page: () => HitTestPage) {}

	/** Drops what is known about a layer's transparent pixels. */
	forget(object: FabricObject): void {
		this.alphaMasks.delete(object);
	}

	rootsIn(bounds: SelectionBounds): string[] {
		const { tree, objects } = this.page();
		return tree.layers
			.filter((layer) => {
				const object = objects.get(layer.id);
				return (
					!layer.parent_id &&
					object &&
					this.isSelectable(layer) &&
					boundsIntersect(bounds, objectBounds(object))
				);
			})
			.map((layer) => layer.id);
	}

	/** Selectable layers at a point, topmost first, as the group or layer a click selects. */
	rootsAt(point: SelectionPoint): string[] {
		const { tree } = this.page();
		const ids = new Set<string>();
		for (const layer of this.layersAt(point, true)) ids.add(tree.rootID(layer));
		return [...ids];
	}

	topRootAt(point: SelectionPoint): string | null {
		for (const layer of this.layersAt(point, true)) return this.page().tree.rootID(layer);
		return null;
	}

	lockedLayerAt(point: SelectionPoint): ImageEditorLayer | null {
		for (const layer of this.layersAt(point, false)) return layer;
		return null;
	}

	/** Layers with the same flat color as the one under the point. */
	similarRootsAt(point: SelectionPoint, tolerance: number): string[] {
		const { tree, objects } = this.page();
		const selectable = imageEditorLayerRenderOrder([...tree.layers]).filter(
			(layer) => layer.type !== 'group' && this.isSelectable(layer)
		);
		const hit = selectable.findLast((layer) => {
			const object = objects.get(layer.id);
			return object && boxContains(object, point);
		});
		if (!hit) return [];
		const color = flatColor(hit);
		if (!color) return [tree.rootID(hit)];
		const matches = selectable.filter((layer) => {
			const candidate = flatColor(layer);
			return candidate && colorsWithinTolerance(color, candidate, tolerance);
		});
		return [...new Set(matches.map((layer) => tree.rootID(layer)))];
	}

	private isSelectable(layer: ImageEditorLayer): boolean {
		const { tree } = this.page();
		return tree.isVisible(layer) && !tree.isLocked(layer);
	}

	private *layersAt(point: SelectionPoint, selectable: boolean): Iterable<ImageEditorLayer> {
		const { tree, objects } = this.page();
		for (const layer of imageEditorLayerRenderOrder([...tree.layers]).reverse()) {
			if (layer.type === 'group' || !tree.isVisible(layer)) continue;
			if (tree.isLocked(layer) === selectable) continue;
			const object = objects.get(layer.id);
			if (object && boxContains(object, point) && this.hasPixelAt(layer, object, point))
				yield layer;
		}
	}

	private hasPixelAt(layer: ImageEditorLayer, object: FabricObject, point: SelectionPoint) {
		if (layer.type !== 'image' && layer.type !== 'paint') return true;
		const { fabric } = this.page();
		if (!fabric || layer.opacity * 255 < MINIMUM_VISIBLE_ALPHA) return false;
		const mask = this.alphaMask(object);
		if (!mask) return true;
		const local = pointInObject(fabric, object, point);
		const x = maskIndex(local.point.x / local.width, mask.width);
		const y = maskIndex(local.point.y / local.height, mask.height);
		return (mask.alpha[y * mask.width + x] ?? 0) * layer.opacity >= MINIMUM_VISIBLE_ALPHA;
	}

	private alphaMask(object: FabricObject): AlphaMask | null {
		const known = this.alphaMasks.get(object);
		if (known) return known;
		const area = Math.max(1, Math.ceil(object.width)) * Math.max(1, Math.ceil(object.height));
		const canvas = object.toCanvasElement({
			multiplier: Math.min(1, Math.sqrt(MAXIMUM_ALPHA_MASK_PIXELS / area)),
			withoutTransform: true,
			withoutShadow: true,
			enableRetinaScaling: false
		});
		const { width, height } = canvas;
		const context = canvas.getContext('2d', { willReadFrequently: true });
		if (!context || width <= 0 || height <= 0) return null;
		const { data } = context.getImageData(0, 0, width, height);
		const alpha = new Uint8Array(width * height);
		for (let index = 0; index < alpha.length; index++) alpha[index] = data[index * 4 + 3];
		const mask = { width, height, alpha };
		this.alphaMasks.set(object, mask);
		return mask;
	}
}

function maskIndex(fraction: number, size: number): number {
	return Math.max(0, Math.min(size - 1, Math.floor(fraction * size)));
}

function flatColor(layer: ImageEditorLayer): string | null {
	if (layer.type === 'shape') return layer.shape?.fill ?? null;
	if (layer.type === 'text') return layer.text?.color ?? null;
	if (layer.type === 'paint') return layer.paint?.color ?? null;
	return null;
}

function objectBounds(object: FabricObject): SelectionBounds {
	const { left, top, width, height } = object.getBoundingRect();
	return { x: left, y: top, width, height };
}

function boxContains(object: FabricObject, point: SelectionPoint): boolean {
	const { x, y, width, height } = objectBounds(object);
	return point.x >= x && point.x <= x + width && point.y >= y && point.y <= y + height;
}
