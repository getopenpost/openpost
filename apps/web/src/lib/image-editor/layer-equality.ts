import type { EditorColorCurves, EditorColorWheels } from '#lib/editor-color-grade/model.ts';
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

function colorWheelsEqual(
	a: EditorColorWheels | undefined,
	b: EditorColorWheels | undefined
): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return (
		a.shadowsHue === b.shadowsHue &&
		a.shadowsAmount === b.shadowsAmount &&
		a.midtonesHue === b.midtonesHue &&
		a.midtonesAmount === b.midtonesAmount &&
		a.highlightsHue === b.highlightsHue &&
		a.highlightsAmount === b.highlightsAmount &&
		a.offsetHue === b.offsetHue &&
		a.offsetAmount === b.offsetAmount &&
		a.lift === b.lift &&
		a.gamma === b.gamma &&
		a.gain === b.gain &&
		a.offset === b.offset
	);
}

function colorCurvesEqual(
	a: EditorColorCurves | undefined,
	b: EditorColorCurves | undefined
): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return (
		a.masterPoints === b.masterPoints &&
		a.redPoints === b.redPoints &&
		a.greenPoints === b.greenPoints &&
		a.bluePoints === b.bluePoints
	);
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
		colorWheelsEqual(a.wheels, b.wheels) &&
		colorCurvesEqual(a.curves, b.curves)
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
		if (a.points[i].x !== b.points[i].x || a.points[i].y !== b.points[i].y) return false;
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

function vectorGeometryEqual(a: ImageEditorLayer['shape'], b: ImageEditorLayer['shape']): boolean {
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

/**
 * Whether two versions of a layer draw the same picture. Where it goes, how it blends and what
 * surrounds it (position, rotation, flip, opacity, shadow, stroke) do not count.
 */
export function layerArtworkEqual(a: ImageEditorLayer, b: ImageEditorLayer): boolean {
	return (
		a.type === b.type &&
		a.transform.width === b.transform.width &&
		a.transform.height === b.transform.height &&
		vectorGeometryEqual(a.shape, b.shape) &&
		textValueEqual(a.text, b.text) &&
		imageValueEqual(a.image, b.image) &&
		paintEqual(a.paint, b.paint) &&
		layerMaskEqual(a.mask, b.mask) &&
		eraseMaskEqual(a.erase_mask, b.erase_mask)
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
