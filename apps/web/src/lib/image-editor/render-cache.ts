import type {
	ImageEditorAnimation,
	ImageEditorEraseMask,
	ImageEditorGradientValue,
	ImageEditorImageAdjustments,
	ImageEditorLayer,
	ImageEditorLayerEffects,
	ImageEditorLayerMask,
	ImageEditorLensEffect,
	ImageEditorPageBackground,
	ImageEditorPaintValue,
	ImageEditorShadowEffect,
	ImageEditorTextCurve,
	ImageEditorTextValue
} from './types';

export interface RasterCacheStats {
	hits: number;
	misses: number;
	evictions: number;
	entries: number;
	totalPixels: number;
}

interface RasterCacheEntry {
	canvas: HTMLCanvasElement;
	pixels: number;
}

const DEFAULT_RASTER_MAX_PIXELS = 32_000_000;
const DEFAULT_RASTER_MAX_ENTRIES = 256;

export class ImageEditorRasterCache {
	private readonly entries = new Map<string, RasterCacheEntry>();
	private totalPixels = 0;
	private hits = 0;
	private misses = 0;
	private evictions = 0;

	constructor(
		private readonly maxPixels = DEFAULT_RASTER_MAX_PIXELS,
		private readonly maxEntries = DEFAULT_RASTER_MAX_ENTRIES
	) {}

	getOrCreate(key: string, create: () => HTMLCanvasElement): HTMLCanvasElement {
		const cached = this.entries.get(key);
		if (cached) {
			this.hits += 1;
			this.entries.delete(key);
			this.entries.set(key, cached);
			return cached.canvas;
		}
		this.misses += 1;
		const canvas = create();
		const pixels = Math.max(1, canvas.width * canvas.height);
		if (pixels > this.maxPixels) {
			return canvas;
		}
		this.entries.set(key, { canvas, pixels });
		this.totalPixels += pixels;
		this.trim();
		return canvas;
	}

	clear(): void {
		for (const entry of this.entries.values()) {
			entry.canvas.width = entry.canvas.height = 0;
		}
		this.entries.clear();
		this.totalPixels = 0;
	}

	resetStats(): void {
		this.hits = 0;
		this.misses = 0;
		this.evictions = 0;
	}

	stats(): RasterCacheStats {
		return {
			hits: this.hits,
			misses: this.misses,
			evictions: this.evictions,
			entries: this.entries.size,
			totalPixels: this.totalPixels
		};
	}

	private trim(): void {
		for (const [key, entry] of this.entries) {
			if (this.entries.size <= this.maxEntries && this.totalPixels <= this.maxPixels) break;
			if (this.entries.size <= 1 && this.totalPixels <= this.maxPixels) break;
			this.entries.delete(key);
			this.totalPixels = Math.max(0, this.totalPixels - entry.pixels);
			entry.canvas.width = entry.canvas.height = 0;
			this.evictions += 1;
		}
	}
}

export interface RasterMaskKeyInput {
	shape: 'rectangle' | 'rounded_rectangle' | 'circle' | 'ellipse' | 'diamond';
	insetX: number;
	insetY: number;
	radius: number;
}

export interface RasterTransformKeyInput {
	a: number;
	b: number;
	c: number;
	d: number;
	subX: number;
	subY: number;
}

function roundKeyNumber(value: number): number {
	return Math.round(value * 1000) / 1000;
}

function transformKeyTuple(transform: RasterTransformKeyInput): number[] {
	return [
		roundKeyNumber(transform.a),
		roundKeyNumber(transform.b),
		roundKeyNumber(transform.c),
		roundKeyNumber(transform.d),
		roundKeyNumber(transform.subX),
		roundKeyNumber(transform.subY)
	];
}

export function buildVectorStrokeCacheKey(input: {
	width: number;
	height: number;
	transform: RasterTransformKeyInput;
	mask: RasterMaskKeyInput;
	stroke: NonNullable<ImageEditorLayerEffects['stroke']>;
	blendMode?: string;
}): string {
	return JSON.stringify([
		'vector-stroke',
		roundKeyNumber(input.width),
		roundKeyNumber(input.height),
		...transformKeyTuple(input.transform),
		input.mask.shape,
		roundKeyNumber(input.mask.insetX),
		roundKeyNumber(input.mask.insetY),
		roundKeyNumber(input.mask.radius),
		input.stroke.color,
		roundKeyNumber(input.stroke.width),
		input.stroke.position,
		input.blendMode ?? 'normal'
	]);
}

export function buildInnerShadowCacheKey(input: {
	width: number;
	height: number;
	transform: RasterTransformKeyInput;
	mask: RasterMaskKeyInput;
	innerShadow: NonNullable<ImageEditorLayerEffects['inner_shadow']>;
	blendMode?: string;
}): string {
	return JSON.stringify([
		'inner-shadow',
		roundKeyNumber(input.width),
		roundKeyNumber(input.height),
		...transformKeyTuple(input.transform),
		input.mask.shape,
		roundKeyNumber(input.mask.insetX),
		roundKeyNumber(input.mask.insetY),
		roundKeyNumber(input.mask.radius),
		input.innerShadow.color,
		roundKeyNumber(input.innerShadow.opacity),
		roundKeyNumber(input.innerShadow.blur),
		roundKeyNumber(input.innerShadow.angle),
		roundKeyNumber(input.innerShadow.distance),
		input.blendMode ?? 'normal'
	]);
}

export function buildAlphaStrokeCacheKey(input: {
	layer: ImageEditorLayer;
	width: number;
	height: number;
	scale: number;
	multiplier: number;
	zoom: number;
	stroke: NonNullable<ImageEditorLayerEffects['stroke']>;
	fontLoaded?: boolean;
	animationSourceIndex?: number;
	gradeBefore?: boolean;
	interactivePreview?: boolean;
}): string {
	const { layer } = input;
	const content =
		layer.type === 'image'
			? [
					layer.image?.media_id ?? '',
					layer.image?.fit ?? 'cover',
					layer.image?.crop ?? null,
					layer.image?.adjustments ?? null,
					layer.image?.lens_effect ?? null,
					layer.image?.color_grade_version ?? 0,
					input.animationSourceIndex ?? -1,
					input.gradeBefore ? 1 : 0,
					input.interactivePreview ? 1 : 0
				]
			: layer.type === 'text'
				? [layer.text ?? null, input.fontLoaded ? 1 : 0]
				: layer.type === 'paint'
					? [layer.paint ?? null]
					: [layer.shape ?? null];
	return JSON.stringify([
		'alpha-stroke',
		layer.type,
		roundKeyNumber(input.width),
		roundKeyNumber(input.height),
		roundKeyNumber(input.scale),
		roundKeyNumber(input.multiplier),
		roundKeyNumber(input.zoom),
		input.stroke.color,
		roundKeyNumber(input.stroke.width),
		input.stroke.position,
		layer.mask ?? null,
		layer.erase_mask ?? null,
		layer.effects?.blend_mode ?? 'normal',
		layer.effects?.drop_shadow ?? null,
		layer.effects?.inner_shadow ?? null,
		content
	]);
}

export function buildPaintCacheKey(input: {
	width: number;
	height: number;
	transform: RasterTransformKeyInput;
	paint: ImageEditorPaintValue;
	blendMode?: string;
}): string {
	return JSON.stringify([
		'paint',
		roundKeyNumber(input.width),
		roundKeyNumber(input.height),
		...transformKeyTuple(input.transform),
		input.paint,
		input.blendMode ?? 'normal'
	]);
}

export function buildEraseMaskCacheKey(input: {
	width: number;
	height: number;
	transform: RasterTransformKeyInput;
	mask: RasterMaskKeyInput;
	eraseMask: ImageEditorEraseMask;
}): string {
	return JSON.stringify([
		'erase-mask',
		roundKeyNumber(input.width),
		roundKeyNumber(input.height),
		...transformKeyTuple(input.transform),
		input.mask.shape,
		roundKeyNumber(input.mask.insetX),
		roundKeyNumber(input.mask.insetY),
		roundKeyNumber(input.mask.radius),
		input.eraseMask
	]);
}

export function buildGradientBackgroundCacheKey(input: {
	width: number;
	height: number;
	bitmapScale: number;
	gradient: ImageEditorGradientValue;
}): string {
	return JSON.stringify([
		'gradient-bg',
		roundKeyNumber(input.width),
		roundKeyNumber(input.height),
		roundKeyNumber(input.bitmapScale),
		input.gradient
	]);
}

function shallowRecordEqual(
	a: Record<string, unknown> | undefined,
	b: Record<string, unknown> | undefined
): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	const aKeys = Object.keys(a);
	const bKeys = Object.keys(b);
	if (aKeys.length !== bKeys.length) return false;
	for (const key of aKeys) {
		if (!Object.is(a[key], b[key])) return false;
	}
	return true;
}

function deepValueEqual(a: unknown, b: unknown): boolean {
	if (Object.is(a, b)) return true;
	if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
	if (Array.isArray(a)) {
		if (!Array.isArray(b) || a.length !== b.length) return false;
		for (let i = 0; i < a.length; i++) {
			if (!deepValueEqual(a[i], b[i])) return false;
		}
		return true;
	}
	if (Array.isArray(b)) return false;
	const left = a as Record<string, unknown>;
	const right = b as Record<string, unknown>;
	const leftKeys = Object.keys(left);
	const rightKeys = Object.keys(right);
	if (leftKeys.length !== rightKeys.length) return false;
	for (const key of leftKeys) {
		if (!(key in right) || !deepValueEqual(left[key], right[key])) return false;
	}
	return true;
}

export function gradientEqual(
	a: ImageEditorGradientValue | undefined,
	b: ImageEditorGradientValue | undefined
): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	if (
		a.type !== b.type ||
		a.reverse !== b.reverse ||
		a.start.x !== b.start.x ||
		a.start.y !== b.start.y ||
		a.end.x !== b.end.x ||
		a.end.y !== b.end.y ||
		a.stops.length !== b.stops.length
	)
		return false;
	for (let i = 0; i < a.stops.length; i++) {
		if (a.stops[i].offset !== b.stops[i].offset || a.stops[i].color !== b.stops[i].color)
			return false;
	}
	return true;
}

export function pageBackgroundEqual(
	a: ImageEditorPageBackground | null | undefined,
	b: ImageEditorPageBackground | null | undefined
): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	if (a.type !== b.type || a.opacity !== b.opacity || a.color !== b.color) return false;
	if (!gradientEqual(a.gradient, b.gradient)) return false;
	if (a.image === b.image) return true;
	if (!a.image || !b.image) return false;
	return a.image.media_id === b.image.media_id && a.image.fit === b.image.fit;
}

export function textCurveEqual(
	a: ImageEditorTextCurve | undefined,
	b: ImageEditorTextCurve | undefined
): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return (
		a.type === b.type &&
		a.strength === b.strength &&
		a.offset === b.offset &&
		Boolean(a.reverse) === Boolean(b.reverse)
	);
}

export function lensEffectEqual(
	a: ImageEditorLensEffect | undefined,
	b: ImageEditorLensEffect | undefined
): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return (
		a.kind === b.kind &&
		a.amount === b.amount &&
		a.threshold === b.threshold &&
		a.size === b.size &&
		a.angle === b.angle &&
		a.blades === b.blades
	);
}

export function animationEqual(
	a: ImageEditorAnimation | undefined,
	b: ImageEditorAnimation | undefined
): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	if (a.repeat !== b.repeat || a.frames.length !== b.frames.length) return false;
	for (let i = 0; i < a.frames.length; i++) {
		if (
			a.frames[i].source_index !== b.frames[i].source_index ||
			a.frames[i].duration_ms !== b.frames[i].duration_ms
		)
			return false;
	}
	return true;
}

export function imageAdjustmentsEqual(
	a: ImageEditorImageAdjustments | undefined,
	b: ImageEditorImageAdjustments | undefined
): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return (
		a.brightness === b.brightness &&
		a.contrast === b.contrast &&
		a.saturation === b.saturation &&
		a.temperature === b.temperature &&
		a.tint === b.tint &&
		a.vibrance === b.vibrance &&
		a.hue === b.hue &&
		a.exposure === b.exposure &&
		a.highlights === b.highlights &&
		a.shadows === b.shadows &&
		a.blur === b.blur &&
		shallowRecordEqual(
			a.wheels as Record<string, unknown> | undefined,
			b.wheels as Record<string, unknown> | undefined
		) &&
		deepValueEqual(a.curves, b.curves)
	);
}

export function cropEqual(
	a: NonNullable<ImageEditorLayer['image']>['crop'] | undefined,
	b: NonNullable<ImageEditorLayer['image']>['crop'] | undefined
): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

export function layerMaskEqual(
	a: ImageEditorLayerMask | undefined,
	b: ImageEditorLayerMask | undefined
): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return a.shape === b.shape && a.inset === b.inset && a.radius === b.radius;
}

function shadowEffectEqual(
	a: ImageEditorShadowEffect | undefined,
	b: ImageEditorShadowEffect | undefined
): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return (
		a.color === b.color &&
		a.opacity === b.opacity &&
		a.blur === b.blur &&
		a.angle === b.angle &&
		a.distance === b.distance
	);
}

export function layerEffectsEqual(
	a: ImageEditorLayerEffects | undefined,
	b: ImageEditorLayerEffects | undefined
): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	if (a.blend_mode !== b.blend_mode) return false;
	if (!shadowEffectEqual(a.drop_shadow, b.drop_shadow)) return false;
	if (!shadowEffectEqual(a.inner_shadow, b.inner_shadow)) return false;
	if (a.stroke === b.stroke) return true;
	if (!a.stroke || !b.stroke) return false;
	return (
		a.stroke.color === b.stroke.color &&
		a.stroke.opacity === b.stroke.opacity &&
		a.stroke.width === b.stroke.width &&
		a.stroke.position === b.stroke.position
	);
}

export function paintEqual(
	a: ImageEditorPaintValue | undefined,
	b: ImageEditorPaintValue | undefined
): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	if (
		a.kind !== b.kind ||
		a.color !== b.color ||
		a.size !== b.size ||
		a.opacity !== b.opacity ||
		a.source_width !== b.source_width ||
		a.source_height !== b.source_height ||
		a.points.length !== b.points.length ||
		a.spans.length !== b.spans.length ||
		!gradientEqual(a.gradient, b.gradient)
	)
		return false;
	for (let i = 0; i < a.points.length; i++) {
		if (
			a.points[i].x !== b.points[i].x ||
			a.points[i].y !== b.points[i].y ||
			a.points[i].pressure !== b.points[i].pressure
		)
			return false;
	}
	for (let i = 0; i < a.spans.length; i++) {
		if (
			a.spans[i].x !== b.spans[i].x ||
			a.spans[i].y !== b.spans[i].y ||
			a.spans[i].width !== b.spans[i].width
		)
			return false;
	}
	return true;
}

export function eraseMaskEqual(
	a: ImageEditorEraseMask | undefined,
	b: ImageEditorEraseMask | undefined
): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	if (
		a.source_width !== b.source_width ||
		a.source_height !== b.source_height ||
		a.strokes.length !== b.strokes.length ||
		a.spans.length !== b.spans.length
	)
		return false;
	for (let i = 0; i < a.strokes.length; i++) {
		const left = a.strokes[i];
		const right = b.strokes[i];
		if (left === right) continue;
		if (left.size !== right.size || left.points.length !== right.points.length) return false;
		for (let j = 0; j < left.points.length; j++) {
			if (left.points[j].x !== right.points[j].x || left.points[j].y !== right.points[j].y)
				return false;
		}
	}
	for (let i = 0; i < a.spans.length; i++) {
		if (
			a.spans[i].x !== b.spans[i].x ||
			a.spans[i].y !== b.spans[i].y ||
			a.spans[i].width !== b.spans[i].width
		)
			return false;
	}
	return true;
}

export function textValueEqual(
	a: ImageEditorTextValue | undefined,
	b: ImageEditorTextValue | undefined
): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	if (
		a.text !== b.text ||
		a.font_family !== b.font_family ||
		a.font_asset_id !== b.font_asset_id ||
		a.font_weight !== b.font_weight ||
		a.font_style !== b.font_style ||
		Boolean(a.underline) !== Boolean(b.underline) ||
		Boolean(a.strike) !== Boolean(b.strike) ||
		(a.wrap ?? 'word') !== (b.wrap ?? 'word') ||
		a.font_size !== b.font_size ||
		a.color !== b.color ||
		a.highlight_color !== b.highlight_color ||
		a.align !== b.align ||
		a.line_height !== b.line_height ||
		a.letter_spacing !== b.letter_spacing ||
		a.stroke_color !== b.stroke_color ||
		a.stroke_width !== b.stroke_width ||
		!textCurveEqual(a.curve, b.curve)
	)
		return false;
	if (
		a.shadow.color !== b.shadow.color ||
		a.shadow.blur !== b.shadow.blur ||
		a.shadow.offset_x !== b.shadow.offset_x ||
		a.shadow.offset_y !== b.shadow.offset_y
	)
		return false;
	const aRuns = a.runs ?? [];
	const bRuns = b.runs ?? [];
	if (aRuns.length !== bRuns.length) return false;
	for (let i = 0; i < aRuns.length; i++) {
		const left = aRuns[i];
		const right = bRuns[i];
		if (
			left.start !== right.start ||
			left.end !== right.end ||
			left.font_weight !== right.font_weight ||
			left.font_style !== right.font_style ||
			left.underline !== right.underline ||
			left.color !== right.color
		)
			return false;
	}
	return true;
}

export function imageValueEqual(
	a: ImageEditorLayer['image'],
	b: ImageEditorLayer['image']
): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return (
		a.media_id === b.media_id &&
		a.source_width === b.source_width &&
		a.source_height === b.source_height &&
		Boolean(a.intrinsic_pending) === Boolean(b.intrinsic_pending) &&
		a.fit === b.fit &&
		a.color_grade_version === b.color_grade_version &&
		cropEqual(a.crop, b.crop) &&
		imageAdjustmentsEqual(a.adjustments, b.adjustments) &&
		lensEffectEqual(a.lens_effect, b.lens_effect) &&
		animationEqual(a.animation, b.animation)
	);
}

export function shapeValueEqual(
	a: ImageEditorLayer['shape'],
	b: ImageEditorLayer['shape']
): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return (
		a.kind === b.kind &&
		a.fill === b.fill &&
		a.stroke === b.stroke &&
		a.stroke_width === b.stroke_width &&
		a.radius === b.radius
	);
}

export function layersRenderEqual(a: ImageEditorLayer, b: ImageEditorLayer): boolean {
	if (a === b) return true;
	return (
		a.id === b.id &&
		a.type === b.type &&
		a.parent_id === b.parent_id &&
		a.visible === b.visible &&
		a.locked === b.locked &&
		a.opacity === b.opacity &&
		a.transform.x === b.transform.x &&
		a.transform.y === b.transform.y &&
		a.transform.width === b.transform.width &&
		a.transform.height === b.transform.height &&
		a.transform.rotation === b.transform.rotation &&
		a.transform.flip_x === b.transform.flip_x &&
		a.transform.flip_y === b.transform.flip_y &&
		shapeValueEqual(a.shape, b.shape) &&
		textValueEqual(a.text, b.text) &&
		imageValueEqual(a.image, b.image) &&
		paintEqual(a.paint, b.paint) &&
		layerMaskEqual(a.mask, b.mask) &&
		eraseMaskEqual(a.erase_mask, b.erase_mask) &&
		layerEffectsEqual(a.effects, b.effects)
	);
}

export function layerAlphaHitChanged(a: ImageEditorLayer, b: ImageEditorLayer): boolean {
	if (a === b) return false;
	return (
		a.type !== b.type ||
		!imageValueEqual(a.image, b.image) ||
		!paintEqual(a.paint, b.paint) ||
		!eraseMaskEqual(a.erase_mask, b.erase_mask) ||
		!layerMaskEqual(a.mask, b.mask) ||
		!layerEffectsEqual(a.effects, b.effects)
	);
}

/**
 * Returns true when a layer's stroke or inner-shadow decoration bitmaps must be regenerated.
 * Pure transform moves, rotations, flips, opacity, drop shadow, or blend-mode changes can
 * update existing decoration objects in place without recomputing expensive alpha strokes.
 */
export function layerDecorationNeedsRebuild(
	previous: ImageEditorLayer,
	next: ImageEditorLayer
): boolean {
	if (previous === next) return false;
	const prevStroke = previous.effects?.stroke;
	const nextStroke = next.effects?.stroke;
	const prevInner = previous.effects?.inner_shadow;
	const nextInner = next.effects?.inner_shadow;
	if (!prevStroke && !nextStroke && !prevInner && !nextInner) return false;
	if (Boolean(prevStroke) !== Boolean(nextStroke)) return true;
	if (Boolean(prevInner) !== Boolean(nextInner)) return true;
	if (
		prevStroke &&
		nextStroke &&
		(prevStroke.color !== nextStroke.color ||
			prevStroke.width !== nextStroke.width ||
			prevStroke.position !== nextStroke.position)
	)
		return true;
	if (!shadowEffectEqual(prevInner, nextInner)) return true;
	if (
		previous.transform.width !== next.transform.width ||
		previous.transform.height !== next.transform.height ||
		!layerMaskEqual(previous.mask, next.mask) ||
		!eraseMaskEqual(previous.erase_mask, next.erase_mask)
	)
		return true;
	if (next.type === 'shape') {
		return (
			previous.shape?.kind !== next.shape?.kind || previous.shape?.radius !== next.shape?.radius
		);
	}
	if (next.type === 'text') return !textValueEqual(previous.text, next.text);
	if (next.type === 'paint') return !paintEqual(previous.paint, next.paint);
	if (next.type === 'image') return !imageValueEqual(previous.image, next.image);
	return false;
}
