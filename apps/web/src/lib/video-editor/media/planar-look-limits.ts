/**
 * Decides whether a GPU effect chain can be reproduced accurately by a 3D YUV lattice.
 *
 * Any effect with hard edges, position/time dependence, alpha changes, or steep local
 * slopes/curvatures that exceed the 65^3 lattice's precision (mean < 0.6 levels and
 * >= 99.9% of samples within 3 levels) is refused so the caller renders it on the GPU.
 * planar-look.svelte.test.ts measures that.
 */
import { buildCurvesLut } from '#lib/editor-color-grade/curves.ts';
import { getGpuEffect, gpuEffectMoves } from '../effects/gpu/registry.ts';
import { readNumber, readString, type GpuParamValues } from '../effects/gpu/types.ts';

/**
 * Conservative upper bound on stacked RGB slope across the chain.
 * Above ~2.2x combined linear slope, hard-clipping kinks across 2x2 chroma averaging
 * exceed the 3-level tolerance on noisy edges.
 */
export const MAX_STACK_GAIN = 2.25;
/** Saturation scales chroma alone without clipping luma edges as sharply as contrast. */
const MAX_SATURATION_AMOUNT = 3.0;
const MIN_GAMMA = 0.4;
const MAX_GAMMA = 1.35;

/** Max 8-level window slope and midpoint curvature for 1D curves LUTs. */
const MAX_CURVE_SLOPE = 2.2;
const MAX_CURVE_STEP_DELTA = 5;
const MAX_CURVE_CURVATURE = 6;

/** Max adjacent-cell slope for imported 3D `.cube` LUTs. */
const MAX_LUT_CELL_SLOPE = 2.2;

function curvesGain(params: GpuParamValues): number | null {
	const data = buildCurvesLut(params);
	let maxStep = 0;
	let maxSlope = 1;
	let maxCurv = 0;
	for (let channel = 0; channel < 3; channel++) {
		for (let i = 0; i < 255; i++) {
			const step = Math.abs(data[(i + 1) * 4 + channel]! - data[i * 4 + channel]!);
			if (step > maxStep) maxStep = step;
		}
		for (let i = 0; i <= 247; i++) {
			// Measure slope over an 8-level span so 8-bit integer quantization does not inflate gentle slopes.
			const slope = Math.abs(data[(i + 8) * 4 + channel]! - data[i * 4 + channel]!) / 8;
			if (slope > maxSlope) maxSlope = slope;
		}
		for (let i = 4; i < 252; i++) {
			const prev = data[(i - 4) * 4 + channel]!;
			const mid = data[i * 4 + channel]!;
			const next = data[(i + 4) * 4 + channel]!;
			const curv = Math.abs(mid - 0.5 * (prev + next));
			if (curv > maxCurv) maxCurv = curv;
		}
	}
	return maxStep <= MAX_CURVE_STEP_DELTA &&
		maxSlope <= MAX_CURVE_SLOPE &&
		maxCurv <= MAX_CURVE_CURVATURE
		? maxSlope
		: null;
}

function decodeBase64Bytes(encoded: string): Uint8Array | null {
	try {
		const binary = atob(encoded);
		const out = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
		return out;
	} catch {
		return null;
	}
}

function cubeLutGain(params: GpuParamValues): number | null {
	const intensity = Math.max(0, Math.min(1, readNumber(params, 'intensity', 1)));
	const encoded = readString(params, 'lutData', '');
	const rawSize = Math.floor(readNumber(params, 'lutSize', 2));
	const size = Math.min(129, Math.max(2, rawSize));

	if (encoded.length === 0 || intensity === 0) return 1;

	const data = decodeBase64Bytes(encoded);
	// Invalid LUT data bypasses grading in lut.ts (identity).
	if (!data || data.length !== size * size * size * 4) return 1;

	const cellSpan = 255 / (size - 1);
	let maxSlope = 1;
	const strideG = size * 4;
	const strideB = size * size * 4;
	for (let b = 0; b < size; b++) {
		for (let g = 0; g < size; g++) {
			for (let r = 0; r < size; r++) {
				const idx = b * strideB + g * strideG + r * 4;
				for (let c = 0; c < 3; c++) {
					const val = data[idx + c]!;
					if (r + 1 < size) {
						const slope = (Math.abs(data[idx + 4 + c]! - val) * intensity) / cellSpan;
						if (slope > maxSlope) maxSlope = slope;
					}
					if (g + 1 < size) {
						const slope = (Math.abs(data[idx + strideG + c]! - val) * intensity) / cellSpan;
						if (slope > maxSlope) maxSlope = slope;
					}
					if (b + 1 < size) {
						const slope = (Math.abs(data[idx + strideB + c]! - val) * intensity) / cellSpan;
						if (slope > maxSlope) maxSlope = slope;
					}
				}
			}
		}
	}
	return maxSlope <= MAX_LUT_CELL_SLOPE ? maxSlope : null;
}

/**
 * Estimate the effective peak slope contribution of a gamma exponent `x^(1/gamma)`.
 * For gamma < 1 the peak slope at x = 1 is 1/gamma; for gamma > 1 the curve bends
 * steeply near black, represented here by its average slope across the bottom 10%.
 */
function gammaGainFactor(gamma: number): number {
	if (gamma < 1) return Math.min(3, 1 / gamma);
	if (gamma > 1) return Math.pow(0.1, 1 / gamma - 1) * 0.35 + 0.65;
	return 1;
}

/**
 * Returns the conservative max slope of a single effect, or `null` if the effect
 * cannot be represented accurately by a 3D YUV lattice.
 */
export function lookGain(effectId: string, params: GpuParamValues): number | null {
	const definition = getGpuEffect(effectId);
	if (!definition || definition.perPixel !== true || definition.paperShader !== undefined) {
		return null;
	}
	if (gpuEffectMoves(effectId, params)) return null;

	switch (effectId) {
		case 'gpu-brightness':
		case 'gpu-invert':
		case 'gpu-temperature':
		case 'gpu-grayscale':
		case 'gpu-sepia':
			return 1;

		case 'gpu-contrast': {
			const amount = readNumber(params, 'amount', 1);
			if (amount < 0 || amount > MAX_STACK_GAIN) return null;
			return Math.max(1, amount);
		}

		case 'gpu-saturation': {
			const amount = readNumber(params, 'amount', 1);
			if (amount < 0 || amount > MAX_SATURATION_AMOUNT) return null;
			// Chroma-only gain; contribute modestly to stacked luma slope.
			return Math.max(1, 1 + Math.max(0, amount - 1) * 0.4);
		}

		case 'gpu-vibrance': {
			const amount = readNumber(params, 'amount', 0);
			if (amount < -1 || amount > 1) return null;
			return Math.max(1, 1 + Math.max(0, amount) * 0.35);
		}

		case 'gpu-hue-shift': {
			const flow = readNumber(params, 'flow', 0);
			const span = readNumber(params, 'span', 1);
			// Non-zero flow depends on time; non-unit span introduces hue-wrap cliffs or steep wraps.
			if (flow !== 0 || span !== 1) return null;
			return 1;
		}

		case 'gpu-exposure': {
			const exposure = readNumber(params, 'exposure', 0);
			const gamma = readNumber(params, 'gamma', 1);
			if (exposure < -3 || exposure > 1.15 || gamma < MIN_GAMMA || gamma > MAX_GAMMA) {
				return null;
			}
			const gain = Math.pow(2, Math.max(0, exposure)) * gammaGainFactor(gamma);
			return gain <= MAX_STACK_GAIN ? Math.max(1, gain) : null;
		}

		case 'gpu-levels': {
			const inBlack = readNumber(params, 'inputBlack', 0);
			const inWhite = readNumber(params, 'inputWhite', 1);
			const gamma = readNumber(params, 'gamma', 1);
			const outBlack = readNumber(params, 'outputBlack', 0);
			const outWhite = readNumber(params, 'outputWhite', 1);
			const inSpan = inWhite - inBlack;
			if (inSpan < 0.45 || gamma < MIN_GAMMA || gamma > MAX_GAMMA) return null;
			const linearGain = Math.abs(outWhite - outBlack) / inSpan;
			const gain = linearGain * gammaGainFactor(gamma);
			return gain <= MAX_STACK_GAIN ? Math.max(1, gain) : null;
		}

		case 'gpu-color-wheels': {
			const exposure = readNumber(params, 'exposure', 0);
			const contrast = readNumber(params, 'contrast', 1);
			const gain = readNumber(params, 'gain', 1);
			const gamma = readNumber(params, 'gamma', 1);
			const blackPoint = readNumber(params, 'blackPoint', 0);
			const whitePoint = readNumber(params, 'whitePoint', 1);
			const saturation = readNumber(params, 'saturation', 0);
			const midDetail = readNumber(params, 'midDetail', 0);
			const shadows = readNumber(params, 'shadows', 0);
			const highlights = readNumber(params, 'highlights', 0);
			const shAmount = readNumber(params, 'shadowsAmount', 0);
			const midAmount = readNumber(params, 'midtonesAmount', 0);
			const hlAmount = readNumber(params, 'highlightsAmount', 0);
			const pointSpan = whitePoint - blackPoint;
			if (
				exposure < -3 ||
				exposure > 1.15 ||
				contrast < 0 ||
				contrast > 2 ||
				gain < 0 ||
				gain > 2.2 ||
				gamma < MIN_GAMMA ||
				gamma > MAX_GAMMA ||
				pointSpan < 0.45 ||
				Math.abs(shadows) > 50 ||
				Math.abs(highlights) > 50 ||
				shAmount > 0.6 ||
				midAmount > 0.6 ||
				hlAmount > 0.6
			) {
				return null;
			}
			const combined =
				Math.pow(2, Math.max(0, exposure)) *
				Math.max(1, contrast) *
				Math.max(1, gain) *
				gammaGainFactor(gamma) *
				(1 / Math.min(1, pointSpan)) *
				Math.max(1, 1 + Math.max(0, saturation) / 250) *
				Math.max(1, 1 + Math.max(0, midDetail) / 200) *
				(1 + (shAmount + midAmount + hlAmount) * 0.15);
			return combined <= MAX_STACK_GAIN ? Math.max(1, combined) : null;
		}

		case 'gpu-curves':
			return curvesGain(params);

		case 'gpu-lut':
			return cubeLutGain(params);

		// Secondary qualifier isolates sharp HSL/luma matte edges in colour space.
		case 'gpu-secondary-qualifier':
		default:
			return null;
	}
}
