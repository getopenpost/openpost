import type {
	ImageEditorDocument,
	ImageEditorGradientValue,
	ImageEditorLayer,
	ImageEditorPage,
	ImageEditorPaintPoint,
	ImageEditorTextValue,
	ImageEditorTransform
} from './types';
import { IMAGE_EDITOR_LIMITS } from './types';
import { cloneImageEditorPage } from './document';
import { imageEditorPageDimensions } from './page-dimensions';

export type ImageEditorResizeMode = 'smart' | 'preserve' | 'fit' | 'fill' | 'stretch';

export interface ImageEditorResizeOptions {
	width: number;
	height: number;
	mode: ImageEditorResizeMode;
}

interface ResizeGeometry {
	scaleX: number;
	scaleY: number;
	styleScale: number;
	sourceCenterX: number;
	sourceCenterY: number;
	targetCenterX: number;
	targetCenterY: number;
}

export function resizeImageEditorDocument(
	document: ImageEditorDocument,
	options: ImageEditorResizeOptions
): ImageEditorDocument {
	return {
		...document,
		width_px: options.width,
		height_px: options.height,
		preset_key: 'custom',
		pages: document.pages.map((page) => {
			const size = imageEditorPageDimensions(document, page);
			if (options.mode === 'smart') return smartResizePage(page, size, options);
			const geometry = resizeGeometry({ width_px: size.width, height_px: size.height }, options);
			const resizedPage = {
				...page,
				width_px: options.width,
				height_px: options.height,
				layers: page.layers.map((layer) => resizeLayer(layer, geometry))
			};
			if (page.background) {
				resizedPage.background = resizeBackgroundGradient(page.background, geometry);
			}
			if (page.guides) {
				resizedPage.guides = {
					horizontal: page.guides.horizontal.map((position) =>
						clamp(resizeY(position, geometry), 0, options.height)
					),
					vertical: page.guides.vertical.map((position) =>
						clamp(resizeX(position, geometry), 0, options.width)
					)
				};
			}
			return resizedPage;
		})
	};
}

export function resizeImageEditorPage(
	document: ImageEditorDocument,
	pageID: string,
	options: ImageEditorResizeOptions
): ImageEditorDocument {
	const page = document.pages.find((candidate) => candidate.id === pageID);
	if (!page) return document;
	const size = imageEditorPageDimensions(document, page);
	const resized = resizeImageEditorDocument(
		{
			...document,
			width_px: size.width,
			height_px: size.height,
			pages: [page]
		},
		options
	).pages[0];
	return {
		...document,
		pages: document.pages.map((candidate) => (candidate.id === pageID ? resized : candidate))
	};
}

/**
 * Inserts resized copies of the given pages after the last of them and leaves the
 * originals untouched. Returns null when the copies would exceed the page limit.
 */
export function resizeImageEditorPagesAsCopies(
	document: ImageEditorDocument,
	pageIDs: string[],
	options: ImageEditorResizeOptions & { name: string }
): { document: ImageEditorDocument; firstPageID: string } | null {
	const sources = document.pages.filter((page) => pageIDs.includes(page.id));
	if (sources.length === 0) return null;
	if (document.pages.length + sources.length > IMAGE_EDITOR_LIMITS.maxPages) return null;
	const copies = sources.map((page, index) => {
		const size = imageEditorPageDimensions(document, page);
		const name = sources.length === 1 ? options.name : `${options.name} ${index + 1}`;
		const copy = cloneImageEditorPage(
			{ ...page, width_px: size.width, height_px: size.height },
			name
		);
		return resizeImageEditorPage({ ...document, pages: [copy] }, copy.id, options).pages[0];
	});
	const insertAt = document.pages.findIndex((page) => page.id === sources.at(-1)!.id) + 1;
	return {
		document: {
			...document,
			pages: [...document.pages.slice(0, insertAt), ...copies, ...document.pages.slice(insertAt)]
		},
		firstPageID: copies[0].id
	};
}

interface SmartPlacement {
	/** Source top-start corner of the anchored box. */
	fromX: number;
	fromY: number;
	toX: number;
	toY: number;
	scale: number;
}

interface Bounds {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** Layers within this share of the shorter side move and scale as one group in smart resize. */
const SMART_GROUP_PROXIMITY = 0.05;

function layerBounds(transform: ImageEditorTransform): Bounds {
	if (!transform.rotation) {
		return {
			x: transform.x,
			y: transform.y,
			width: transform.width,
			height: transform.height
		};
	}
	const radians = (transform.rotation * Math.PI) / 180;
	const cosine = Math.cos(radians);
	const sine = Math.sin(radians);
	const corners = [
		[0, 0],
		[transform.width, 0],
		[transform.width, transform.height],
		[0, transform.height]
	].map(([cx, cy]) => ({
		x: transform.x + cx! * cosine - cy! * sine,
		y: transform.y + cx! * sine + cy! * cosine
	}));
	const minX = Math.min(...corners.map((corner) => corner.x));
	const minY = Math.min(...corners.map((corner) => corner.y));
	return {
		x: minX,
		y: minY,
		width: Math.max(...corners.map((corner) => corner.x)) - minX,
		height: Math.max(...corners.map((corner) => corner.y)) - minY
	};
}

function unionBounds(boxes: Bounds[]): Bounds {
	const minX = Math.min(...boxes.map((box) => box.x));
	const minY = Math.min(...boxes.map((box) => box.y));
	return {
		x: minX,
		y: minY,
		width: Math.max(...boxes.map((box) => box.x + box.width)) - minX,
		height: Math.max(...boxes.map((box) => box.y + box.height)) - minY
	};
}

function boundsDistance(left: Bounds, right: Bounds): number {
	const gapX = Math.max(0, left.x - (right.x + right.width), right.x - (left.x + left.width));
	const gapY = Math.max(0, left.y - (right.y + right.height), right.y - (left.y + left.height));
	return Math.hypot(gapX, gapY);
}

/** A layer that fills roughly the whole page and should refill the new page. */
function isImageEditorBackgroundLayer(
	layer: ImageEditorLayer,
	size: { width: number; height: number }
): boolean {
	if (layer.type !== 'image' && layer.type !== 'shape' && layer.type !== 'paint') return false;
	if (Math.abs(layer.transform.rotation % 180) > 0.5) return false;
	const { x, y, width, height } = layer.transform;
	const coveredWidth = Math.min(x + width, size.width) - Math.max(x, 0);
	const coveredHeight = Math.min(y + height, size.height) - Math.max(y, 0);
	return coveredWidth >= size.width * 0.9 && coveredHeight >= size.height * 0.9;
}

/**
 * Smart layout: backgrounds grow to cover the new page around the same center; touching,
 * overlapping or nearby layers stay grouped together and scale by the short side anchored
 * to their nearest edge per axis.
 */
function smartResizePage(
	page: ImageEditorPage,
	size: { width: number; height: number },
	options: ImageEditorResizeOptions
): ImageEditorPage {
	const scale = Math.min(options.width / size.width, options.height / size.height);
	const coverScale = Math.max(options.width / size.width, options.height / size.height);
	const byID = new Map(page.layers.map((layer) => [layer.id, layer]));
	const rootOf = (layer: ImageEditorLayer): ImageEditorLayer => {
		let current = layer;
		const visited = new Set<string>();
		while (current.parent_id && byID.has(current.parent_id) && !visited.has(current.id)) {
			visited.add(current.id);
			current = byID.get(current.parent_id)!;
		}
		return current;
	};
	const rootMembers = new Map<string, ImageEditorLayer[]>();
	for (const layer of page.layers) {
		const root = rootOf(layer);
		const members = rootMembers.get(root.id);
		if (members) members.push(layer);
		else rootMembers.set(root.id, [layer]);
	}
	const placements = new Map<string, SmartPlacement | 'background'>();
	const groupable: { id: string; bounds: Bounds }[] = [];
	for (const layer of page.layers) {
		if (rootOf(layer) !== layer) continue;
		if (isImageEditorBackgroundLayer(layer, size)) {
			placements.set(layer.id, 'background');
			continue;
		}
		const members = rootMembers.get(layer.id) ?? [layer];
		const visible = members.filter((entry) => entry.visible);
		if (!layer.visible || visible.length === 0) {
			placements.set(layer.id, smartPlacement(layer.transform, size, options, scale));
			continue;
		}
		groupable.push({
			id: layer.id,
			bounds: unionBounds(visible.map((entry) => layerBounds(entry.transform)))
		});
	}
	const proximity = Math.min(size.width, size.height) * SMART_GROUP_PROXIMITY;
	const parent = groupable.map((_, index) => index);
	const find = (index: number): number => {
		while (parent[index] !== index) {
			parent[index] = parent[parent[index]!]!;
			index = parent[index]!;
		}
		return index;
	};
	for (let i = 0; i < groupable.length; i++) {
		for (let j = i + 1; j < groupable.length; j++) {
			if (boundsDistance(groupable[i]!.bounds, groupable[j]!.bounds) <= proximity) {
				const leftRoot = find(i);
				const rightRoot = find(j);
				if (leftRoot !== rightRoot) parent[rightRoot] = leftRoot;
			}
		}
	}
	const clusters = new Map<number, { id: string; bounds: Bounds }[]>();
	for (let i = 0; i < groupable.length; i++) {
		const root = find(i);
		const entries = clusters.get(root);
		if (entries) entries.push(groupable[i]!);
		else clusters.set(root, [groupable[i]!]);
	}
	for (const cluster of clusters.values()) {
		const groupBounds = unionBounds(cluster.map((entry) => entry.bounds));
		const placement = smartPlacement(groupBounds, size, options, scale);
		for (const entry of cluster) placements.set(entry.id, placement);
	}
	const stretchGeometry = resizeGeometry(
		{ width_px: size.width, height_px: size.height },
		{ ...options, mode: 'stretch' }
	);
	const layers = page.layers.map((layer) => {
		const placement = placements.get(rootOf(layer).id)!;
		if (placement === 'background') {
			const resized = resizeLayer(layer, {
				...stretchGeometry,
				styleScale: scale
			});
			// A painted overlay has no shape to keep, and cropping would move its dark side off the page.
			if (layer.type === 'paint') return resized;
			// Grow by the axis that needs it most, keeping the shape, and map the old page
			// center to the new one: the framed subject stays centered and cutouts stay aligned.
			const { x, y, width, height } = layer.transform;
			resized.transform = {
				...resized.transform,
				x: options.width / 2 - (size.width / 2 - x) * coverScale,
				y: options.height / 2 - (size.height / 2 - y) * coverScale,
				width: width * coverScale,
				height: height * coverScale
			};
			return resized;
		}
		const resized = resizeLayer(layer, {
			...stretchGeometry,
			styleScale: placement.scale
		});
		resized.transform = {
			...resized.transform,
			x: placement.toX + (layer.transform.x - placement.fromX) * placement.scale,
			y: placement.toY + (layer.transform.y - placement.fromY) * placement.scale,
			width: layer.transform.width * placement.scale,
			height: layer.transform.height * placement.scale
		};
		return resized;
	});
	const resizedPage: ImageEditorPage = {
		...page,
		width_px: options.width,
		height_px: options.height,
		layers
	};
	if (page.background) {
		resizedPage.background = resizeBackgroundGradient(page.background, stretchGeometry);
	}
	if (page.guides) {
		resizedPage.guides = {
			horizontal: page.guides.horizontal.map((position) =>
				clamp(anchorPosition(position, 0, size.height, options.height, scale), 0, options.height)
			),
			vertical: page.guides.vertical.map((position) =>
				clamp(anchorPosition(position, 0, size.width, options.width, scale), 0, options.width)
			)
		};
	}
	return resizedPage;
}

function smartPlacement(
	transform: Bounds,
	size: { width: number; height: number },
	options: ImageEditorResizeOptions,
	baseScale: number
): SmartPlacement {
	const { x, y, width, height } = transform;
	// Shrink further when the scaled layer would not fit the new page.
	const fits = Math.min(
		1,
		width * baseScale > 0 ? options.width / (width * baseScale) : 1,
		height * baseScale > 0 ? options.height / (height * baseScale) : 1
	);
	const scale = baseScale * fits;
	const placeAxis = (start: number, length: number, oldSize: number, newSize: number): number => {
		const scaledLength = length * scale;
		const target = anchorPosition(start, length, oldSize, newSize, scale);
		// Keep layers that started inside the page inside the new page.
		if (start < 0 || start + length > oldSize) return target;
		return clamp(target, 0, Math.max(0, newSize - scaledLength));
	};
	return {
		fromX: x,
		fromY: y,
		toX: placeAxis(x, width, size.width, options.width),
		toY: placeAxis(y, height, size.height, options.height),
		scale
	};
}

/** Anchors a span to its nearest edge (first or last third) or keeps its relative center. */
function anchorPosition(
	start: number,
	length: number,
	oldSize: number,
	newSize: number,
	scale: number
): number {
	const center = (start + length / 2) / oldSize;
	const scaledLength = length * scale;
	if (center < 1 / 3) return start * scale;
	if (center > 2 / 3) return newSize - (oldSize - (start + length)) * scale - scaledLength;
	return center * newSize - scaledLength / 2;
}

function resizeGeometry(
	document: Pick<ImageEditorDocument, 'width_px' | 'height_px'>,
	options: ImageEditorResizeOptions
): ResizeGeometry {
	const widthScale = options.width / document.width_px;
	const heightScale = options.height / document.height_px;
	let scaleX = 1;
	let scaleY = 1;

	if (options.mode === 'fit') {
		scaleX = scaleY = Math.min(widthScale, heightScale);
	} else if (options.mode === 'fill') {
		scaleX = scaleY = Math.max(widthScale, heightScale);
	} else if (options.mode === 'stretch') {
		scaleX = widthScale;
		scaleY = heightScale;
	}

	return {
		scaleX,
		scaleY,
		styleScale: Math.min(scaleX, scaleY),
		sourceCenterX: document.width_px / 2,
		sourceCenterY: document.height_px / 2,
		targetCenterX: options.width / 2,
		targetCenterY: options.height / 2
	};
}

export function scaleImageEditorText(
	text: ImageEditorTextValue,
	scale: number
): ImageEditorTextValue {
	if (scale === 1) return text;
	return {
		...text,
		font_size: text.font_size * scale,
		stroke_width: text.stroke_width * scale,
		shadow: {
			...text.shadow,
			blur: text.shadow.blur * scale,
			offset_x: text.shadow.offset_x * scale,
			offset_y: text.shadow.offset_y * scale
		}
	};
}

function resizeLayer(layer: ImageEditorLayer, geometry: ResizeGeometry): ImageEditorLayer {
	const styleScale = geometry.styleScale;
	const resized: ImageEditorLayer = {
		...layer,
		transform: {
			...layer.transform,
			x: resizeX(layer.transform.x, geometry),
			y: resizeY(layer.transform.y, geometry),
			width: layer.transform.width * geometry.scaleX,
			height: layer.transform.height * geometry.scaleY
		}
	};
	if (layer.text) {
		resized.text = scaleImageEditorText(layer.text, styleScale);
	}
	if (layer.shape) {
		resized.shape = {
			...layer.shape,
			stroke_width: layer.shape.stroke_width * styleScale,
			radius: layer.shape.radius * styleScale
		};
	}
	if (layer.effects) {
		const effects = { ...layer.effects };
		if (layer.effects.drop_shadow) {
			effects.drop_shadow = resizeEffectShadow(layer.effects.drop_shadow, styleScale);
		}
		if (layer.effects.inner_shadow) {
			effects.inner_shadow = resizeEffectShadow(layer.effects.inner_shadow, styleScale);
		}
		if (layer.effects.stroke) {
			effects.stroke = {
				...layer.effects.stroke,
				width: Math.min(
					IMAGE_EDITOR_LIMITS.maxEffectStroke,
					layer.effects.stroke.width * styleScale
				)
			};
		}
		resized.effects = effects;
	}
	if (layer.mask) {
		resized.mask = {
			...layer.mask,
			inset: layer.mask.inset * styleScale,
			radius: layer.mask.radius * styleScale
		};
	}
	return resized;
}

function resizeEffectShadow<T extends { blur: number; distance: number }>(
	shadow: T,
	scale: number
): T {
	return {
		...shadow,
		blur: Math.min(IMAGE_EDITOR_LIMITS.maxEffectBlur, shadow.blur * scale),
		distance: Math.min(IMAGE_EDITOR_LIMITS.maxEffectDistance, shadow.distance * scale)
	};
}

function resizeBackgroundGradient(
	background: NonNullable<ImageEditorDocument['pages'][number]['background']>,
	geometry: ResizeGeometry
): NonNullable<ImageEditorDocument['pages'][number]['background']> {
	if (background?.type !== 'gradient' || !background.gradient) return background;
	return {
		...background,
		gradient: resizeGradient(background.gradient, geometry)
	};
}

function resizeGradient(
	gradient: ImageEditorGradientValue,
	geometry: ResizeGeometry
): ImageEditorGradientValue {
	return {
		...gradient,
		start: resizePoint(gradient.start, geometry),
		end: resizePoint(gradient.end, geometry)
	};
}

function resizePoint(
	point: ImageEditorPaintPoint,
	geometry: ResizeGeometry
): ImageEditorPaintPoint {
	return {
		x: resizeX(point.x, geometry),
		y: resizeY(point.y, geometry)
	};
}

function resizeX(value: number, geometry: ResizeGeometry): number {
	return geometry.targetCenterX + (value - geometry.sourceCenterX) * geometry.scaleX;
}

function resizeY(value: number, geometry: ResizeGeometry): number {
	return geometry.targetCenterY + (value - geometry.sourceCenterY) * geometry.scaleY;
}

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}
