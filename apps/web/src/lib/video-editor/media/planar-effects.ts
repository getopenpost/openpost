/** What the effects of a layer do to its pixels, for drawing it in memory. */
import type { GpuRenderEffect } from '../effects/gpu/compositor';
import { getGpuEffectDefaultParams } from '../effects/gpu/registry';
import { readNumber, type GpuParamValues } from '../effects/gpu/types';
import type { ItemEffect } from '../effects/types';
import type { Blur } from './planar-kernel/resample-filters';
import { lookGain, MAX_STACK_GAIN } from './planar-look-limits';

/** Effects that only change colours, each pixel on its own. */
export interface Look {
	key: string;
	effects: readonly GpuRenderEffect[];
}

export interface PlanarEffects {
	/** What comes before the blur. */
	first: Look | null;
	blur: Blur | null;
	/** What comes after it, or everything when there is none. */
	look: Look | null;
}

interface KnownEffect {
	key: string;
	effect: GpuRenderEffect;
	/** Null for one that is not a look. */
	gain: number | null;
	/** Undefined for one that is not a blur. */
	blur: Blur | null | undefined;
}

const NONE: PlanarEffects = { first: null, blur: null, look: null };
/** Below this the blur leaves the pixels alone. */
const MIN_RADIUS = 0.5;
/** The blur takes one sample every so many pixels. More than this shows as repeated edges. */
const MAX_SPACING = 4;
/** Beyond this many deviations nothing shows. */
const VISIBLE_DEVIATIONS = 3.5;

const known = new WeakMap<ItemEffect, KnownEffect>();

/** Null when the effects need the canvas. */
export function planarEffects(effects: readonly ItemEffect[] | undefined): PlanarEffects | null {
	if (!effects?.some((effect) => effect.enabled)) return NONE;
	let first: KnownEffect[] = [];
	let last: KnownEffect[] = [];
	let blur: Blur | null = null;
	for (const effect of effects) {
		if (!effect.enabled) continue;
		const inspected = inspect(effect);
		if (inspected.gain !== null) last.push(inspected);
		else if (inspected.blur === undefined || (blur && inspected.blur)) return null;
		else if (inspected.blur) {
			({ blur } = inspected);
			first = last;
			last = [];
		}
	}
	if (
		![first, last].every((part) => part.reduce((all, { gain }) => all * gain!, 1) <= MAX_STACK_GAIN)
	)
		return null;
	return { first: lookOf(first), blur, look: lookOf(last) };
}

function lookOf(effects: readonly KnownEffect[]): Look | null {
	if (effects.length === 0) return null;
	return {
		key: effects.map(({ key }) => key).join(' '),
		effects: effects.map(({ effect }) => effect)
	};
}

function inspect(item: ItemEffect): KnownEffect {
	let inspected = known.get(item);
	if (!inspected) {
		const { effectId } = item;
		const params = { ...getGpuEffectDefaultParams(effectId), ...item.params };
		inspected = {
			key: JSON.stringify([effectId, params]),
			effect: { effectId, params },
			gain: lookGain(effectId, params),
			blur: effectId === 'gpu-gaussian-blur' ? blurOf(params) : undefined
		};
		known.set(item, inspected);
	}
	return inspected;
}

/** Null when it does nothing, undefined when only the GPU does it. */
function blurOf(params: GpuParamValues): Blur | null | undefined {
	const radius = readNumber(params, 'radius', 10);
	if (radius < MIN_RADIUS) return null;
	const samples = Math.trunc(Math.min(64, Math.max(1, readNumber(params, 'samples', 5))));
	if (radius / samples > MAX_SPACING) return undefined;
	// The effect measures its deviation, a third of the radius, in samples.
	const deviation = (radius * radius) / (3 * samples);
	return { deviation, reach: Math.min(radius, deviation * VISIBLE_DEVIATIONS) };
}
