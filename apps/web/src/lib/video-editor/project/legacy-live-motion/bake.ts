/**
 * Schema 16 bake: live behaviours, property links and expressions became
 * ordinary keyframes. Each affected clip is sampled on every frame of its range
 * with the evaluators it was rendered with, and collinear samples are dropped,
 * so a migrated project looks the same and stays editable in the keyframe editor.
 *
 * Only the project migration uses this module.
 */
import type {
	ItemKeyframes,
	KeyframeTrack,
	TimelineItem,
	VectorKeyframe,
	VectorKeyframeProperty
} from '../types';
import { resolveKeyframedItemAt } from '../../timeline/animated-properties';
import {
	applyMotionAnimationLayers,
	getActiveMotionLayerChannels
} from '../../timeline/motion-layer-eval';
import { VECTOR_COMPONENTS, scalarToVectorComponent } from '../../timeline/vector-keyframes';
import { applyMotionModifiers, getActiveMotionModifierChannels } from './modifiers';
import { resolveItemPropertyRuntime } from './property-runtime';
import type { DirectLinkableProperty, LegacyLiveMotionItem, ScalarLinkableProperty } from './types';

export interface LiveMotionCanvas {
	fps: number;
	width: number;
	height: number;
}

type BakedProperty = ScalarLinkableProperty | 'scaleX' | 'scaleY';

const VECTOR_GROUPS = {
	position: ['x', 'y'],
	scale: ['width', 'height'],
	anchor: ['anchorX', 'anchorY']
} as const satisfies Record<VectorKeyframeProperty, readonly [BakedProperty, BakedProperty]>;

/**
 * Deviation from a straight line between kept keys that is invisible in the
 * render: a twentieth of a pixel or degree, or a fraction of a percent.
 */
function tolerance(property: BakedProperty): number {
	if (property === 'opacity') return 2e-3;
	if (property === 'scaleX' || property === 'scaleY') return 5e-4;
	return 0.05;
}

function hasRuntime(item: LegacyLiveMotionItem): boolean {
	return (
		(item.propertyLinks?.some((link) => link.enabled) ?? false) ||
		(item.expressions?.some((expression) => expression.enabled) ?? false)
	);
}

function hasModifiers(item: LegacyLiveMotionItem): boolean {
	return (
		item.motionModifiers?.some((modifier) => modifier.enabled && modifier.amplitude > 0) ?? false
	);
}

function expand(property: DirectLinkableProperty): BakedProperty[] {
	return property === 'position' || property === 'scale' || property === 'anchor'
		? [...VECTOR_GROUPS[property]]
		: [property];
}

function bakedProperties(item: LegacyLiveMotionItem): Set<BakedProperty> {
	const properties = new Set<BakedProperty>();
	for (const link of item.propertyLinks ?? []) {
		if (link.enabled) for (const property of expand(link.targetProperty)) properties.add(property);
	}
	for (const expression of item.expressions ?? []) {
		if (expression.enabled) {
			for (const property of expand(expression.targetProperty)) properties.add(property);
		}
	}
	if (hasModifiers(item)) {
		for (const modifier of item.motionModifiers ?? []) {
			if (!modifier.enabled || modifier.amplitude <= 0) continue;
			for (const channel of getActiveMotionModifierChannels(modifier)) properties.add(channel);
		}
		// Behaviours ran after motion layers, so the layers are baked with them.
		for (const channel of getActiveMotionLayerChannels(item.motionLayers)) {
			if (channel !== 'anchorX' && channel !== 'anchorY' && channel !== 'cornerRadius') {
				properties.add(channel);
			}
		}
	}
	// Coupled vector lanes bake both axes so the untouched axis keeps its path.
	for (const [first, second] of Object.values(VECTOR_GROUPS)) {
		if (properties.has(first) || properties.has(second)) {
			properties.add(first);
			properties.add(second);
		}
	}
	return properties;
}

function valueOf(item: TimelineItem, property: BakedProperty, canvas: LiveMotionCanvas): number {
	const transform = item.transform ?? {};
	const width = Math.max(1, transform.width ?? item.sourceWidth ?? canvas.width);
	const height = Math.max(1, transform.height ?? item.sourceHeight ?? canvas.height);
	switch (property) {
		case 'x':
			return transform.x ?? 0;
		case 'y':
			return transform.y ?? 0;
		case 'width':
			return width;
		case 'height':
			return height;
		case 'scaleX':
			return transform.scaleX ?? 1;
		case 'scaleY':
			return transform.scaleY ?? 1;
		case 'anchorX':
			return transform.anchorX ?? width / 2;
		case 'anchorY':
			return transform.anchorY ?? height / 2;
		case 'rotation':
			return transform.rotation ?? 0;
		case 'opacity':
			return transform.opacity ?? 1;
		case 'cornerRadius':
			return transform.cornerRadius ?? 0;
		case 'trimPathStart':
		case 'trimPathOffset':
		case 'taperStartLength':
		case 'taperEndLength':
			return item[property] ?? 0;
		case 'trimPathEnd':
		case 'taperStartWidth':
		case 'taperEndWidth':
			return item[property] ?? 100;
	}
}

function resolveAt(
	item: LegacyLiveMotionItem,
	frame: number,
	items: readonly TimelineItem[],
	itemById: ReadonlyMap<string, TimelineItem>,
	canvas: LiveMotionCanvas
): TimelineItem {
	const absoluteFrame = item.from + frame;
	let resolved = resolveKeyframedItemAt(item, absoluteFrame);
	if (hasRuntime(item)) {
		resolved = resolveItemPropertyRuntime(item, resolved, {
			absoluteFrame,
			fps: canvas.fps,
			items,
			itemById,
			resolvePreExpressionItem: resolveKeyframedItemAt
		});
	}
	if (!hasModifiers(item)) return resolved;
	const transform = resolved.transform ?? {};
	const base = {
		x: transform.x ?? 0,
		y: transform.y ?? 0,
		width: Math.max(1, transform.width ?? resolved.sourceWidth ?? canvas.width),
		height: Math.max(1, transform.height ?? resolved.sourceHeight ?? canvas.height),
		scaleX: transform.scaleX ?? 1,
		scaleY: transform.scaleY ?? 1,
		rotation: transform.rotation ?? 0,
		opacity: transform.opacity ?? 1
	};
	const layered = applyMotionAnimationLayers(base, item.motionLayers, frame);
	const animated = applyMotionModifiers(layered, item.motionModifiers, {
		frame,
		fps: canvas.fps,
		frameWidth: canvas.width,
		frameHeight: canvas.height
	});
	return { ...resolved, transform: { ...transform, ...animated } };
}

/**
 * Frames whose samples are needed to redraw every series within its tolerance
 * by linear interpolation. The first and last frames are always kept.
 */
function keptFrames(series: ReadonlyArray<{ values: number[]; tolerance: number }>): number[] {
	const count = series[0]?.values.length ?? 0;
	if (count <= 2) return [...Array(count).keys()];
	const kept = [0];
	let anchor = 0;
	for (let end = 2; end < count; end += 1) {
		const straight = series.every(({ values, tolerance: limit }) => {
			const from = values[anchor]!;
			const to = values[end]!;
			for (let frame = anchor + 1; frame < end; frame += 1) {
				const expected = from + ((to - from) * (frame - anchor)) / (end - anchor);
				if (Math.abs(values[frame]! - expected) > limit) return false;
			}
			return true;
		});
		if (!straight) {
			anchor = end - 1;
			kept.push(anchor);
		}
	}
	kept.push(count - 1);
	return kept;
}

function linearTrack(frames: number[], values: number[]): KeyframeTrack {
	return {
		frames,
		values,
		ids: frames.map(() => crypto.randomUUID()),
		easings: frames.map(() => 'linear'),
		easingConfigs: frames.map(() => null)
	};
}

function bakeItem(
	item: LegacyLiveMotionItem,
	items: readonly TimelineItem[],
	itemById: ReadonlyMap<string, TimelineItem>,
	canvas: LiveMotionCanvas
): TimelineItem {
	const properties = bakedProperties(item);
	const baked = withoutLiveMotion(item, hasModifiers(item));
	if (properties.size === 0) return baked;
	const length = Math.max(1, item.durationInFrames);
	const samples = new Map<BakedProperty, number[]>(
		[...properties].map((property) => [property, new Array<number>(length)])
	);
	for (let frame = 0; frame < length; frame += 1) {
		const resolved = resolveAt(item, frame, items, itemById, canvas);
		for (const [property, values] of samples) values[frame] = valueOf(resolved, property, canvas);
	}

	const keyframes: ItemKeyframes = { ...baked.keyframes };
	const vectorKeyframes = { ...baked.vectorKeyframes };
	const vectorProperties = new Set<VectorKeyframeProperty>();
	for (const vector of ['position', 'scale', 'anchor'] as const) {
		const [xProperty, yProperty] = VECTOR_GROUPS[vector];
		const xs = samples.get(xProperty);
		const ys = samples.get(yProperty);
		if (!xs || !ys) continue;
		samples.delete(xProperty);
		samples.delete(yProperty);
		vectorProperties.add(vector);
		const [xKey, yKey] = VECTOR_COMPONENTS[vector];
		delete keyframes[xKey];
		delete keyframes[yKey];
		const frames = keptFrames([
			{ values: xs, tolerance: tolerance(xProperty) },
			{ values: ys, tolerance: tolerance(yProperty) }
		]);
		vectorKeyframes[vector] = frames.map(
			(frame): VectorKeyframe => ({
				id: crypto.randomUUID(),
				frame,
				value: {
					x: scalarToVectorComponent(baked, vector, 'x', xs[frame]!),
					y: scalarToVectorComponent(baked, vector, 'y', ys[frame]!)
				},
				easing: 'linear'
			})
		);
	}
	for (const [property, values] of samples) {
		const frames = keptFrames([{ values, tolerance: tolerance(property) }]);
		keyframes[property] = linearTrack(
			frames,
			frames.map((frame) => values[frame]!)
		);
	}
	const separated = baked.separatedVectorProperties?.filter(
		(property) => !vectorProperties.has(property)
	);
	return {
		...baked,
		keyframes: Object.keys(keyframes).length > 0 ? keyframes : undefined,
		vectorKeyframes: Object.keys(vectorKeyframes).length > 0 ? vectorKeyframes : undefined,
		...(vectorProperties.size > 0 && { animationVersion: 2 as const }),
		separatedVectorProperties: separated?.length ? separated : undefined
	};
}

/** The item without live-motion records; motion layers go only when they were baked. */
function withoutLiveMotion(item: LegacyLiveMotionItem, dropLayers: boolean): TimelineItem {
	const {
		motionModifiers: _modifiers,
		propertyLinks: _links,
		expressions: _expressions,
		...rest
	} = item;
	return dropLayers ? { ...rest, motionLayers: undefined } : rest;
}

/** Bakes the live motion of one sequence's items, resolving links within that sequence. */
export function bakeLiveMotion(
	items: readonly LegacyLiveMotionItem[],
	canvas: LiveMotionCanvas
): TimelineItem[] {
	const itemById = new Map<string, TimelineItem>(items.map((item) => [item.id, item]));
	return items.map((item) =>
		hasRuntime(item) || hasModifiers(item)
			? bakeItem(item, items, itemById, canvas)
			: item.motionModifiers || item.propertyLinks || item.expressions
				? withoutLiveMotion(item, false)
				: item
	);
}
