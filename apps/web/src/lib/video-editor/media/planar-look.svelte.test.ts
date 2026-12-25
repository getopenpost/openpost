/**
 * Compares colour looks with what they stand for: the effects on the GPU, read back in the
 * encoder's colours.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serializeCurveChannelPoints } from '#lib/editor-color-grade/curves.ts';
import { GpuCompositor, type GpuRenderEffect } from '../effects/gpu/compositor.ts';
import { encodeLutData } from '../effects/gpu/lut.ts';
import { getGpuEffectDefaultParams } from '../effects/gpu/registry.ts';
import type { GpuParamValues } from '../effects/gpu/types.ts';
import { PlanarCanvasReader } from './planar-canvas-reader.ts';
import { PICTURE_COLOURS, type FrameColours } from './planar-colours.ts';
import { planarEffects } from './planar-effects.ts';
import { takePlanes } from './planar-frame-reader.ts';
import { KernelMemory } from './planar-kernel/kernel-memory.ts';
import { planarKernel } from './planar-kernel/kernel.ts';
import {
	applyLook,
	bakeCpuLook,
	bakeDirectLut,
	bakeLook,
	type ConvertColours
} from './planar-look.ts';

const WIDTH = 256;
const HEIGHT = 192; // 3 bands of 64 rows: gradients, saturated colours, noise.
const LUMA_SIZE = WIDTH * HEIGHT;
const CHROMA_SIZE = LUMA_SIZE >> 2;

const MEAN_LIMIT = 0.6;
const WITHIN_THREE_MIN = 0.999;

interface ErrorStats {
	mean: number;
	worst: number;
	withinThreeRatio: number;
	lumaMean: number;
	lumaWorst: number;
	chromaMean: number;
	chromaWorst: number;
}

interface TestFixture {
	/** I420. */
	readonly planes: Uint8Array;
	readonly rgba: ImageData;
}

interface EffectCase {
	name: string;
	effects: readonly GpuRenderEffect[];
	input?: FrameColours;
}

function clampByte(value: number): number {
	return value < 0 ? 0 : value > 255 ? 255 : Math.round(value);
}

function rgbToYuv(
	r: number,
	g: number,
	b: number,
	colour: FrameColours = PICTURE_COLOURS
): [number, number, number] {
	const bt601 = colour.matrix === 'bt601';
	const kr = bt601 ? 0.299 : 0.2126;
	const kg = bt601 ? 0.587 : 0.7152;
	const kb = bt601 ? 0.114 : 0.0722;
	const yNorm = kr * r + kg * g + kb * b;
	const uNorm = (b - yNorm) / (2 * (1 - kb));
	const vNorm = (r - yNorm) / (2 * (1 - kr));
	if (colour.fullRange) {
		return [clampByte(yNorm * 255), clampByte(128 + uNorm * 255), clampByte(128 + vNorm * 255)];
	}
	return [clampByte(16 + yNorm * 219), clampByte(128 + uNorm * 224), clampByte(128 + vNorm * 224)];
}

function yuvToRgbBytes(
	Y: number,
	U: number,
	V: number,
	colour: FrameColours = PICTURE_COLOURS
): [number, number, number] {
	const bt601 = colour.matrix === 'bt601';
	const kr = bt601 ? 0.299 : 0.2126;
	const kg = bt601 ? 0.587 : 0.7152;
	const kb = bt601 ? 0.114 : 0.0722;
	const y = colour.fullRange ? Y / 255 : (Y - 16) / 219;
	const u = colour.fullRange ? (U - 128) / 255 : (U - 128) / 224;
	const v = colour.fullRange ? (V - 128) / 255 : (V - 128) / 224;
	const r = y + 2 * (1 - kr) * v;
	const b = y + 2 * (1 - kb) * u;
	const g = y - ((2 * kb * (1 - kb)) / kg) * u - ((2 * kr * (1 - kr)) / kg) * v;
	return [clampByte(r * 255), clampByte(g * 255), clampByte(b * 255)];
}

function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
	const h6 = (((h % 1) + 1) % 1) * 6;
	const f = h6 - Math.floor(h6);
	const p = v * (1 - s);
	const q = v * (1 - f * s);
	const t = v * (1 - (1 - f) * s);
	switch (Math.floor(h6) % 6) {
		case 0:
			return [v, t, p];
		case 1:
			return [q, v, p];
		case 2:
			return [p, v, t];
		case 3:
			return [p, q, v];
		case 4:
			return [t, p, v];
		default:
			return [v, p, q];
	}
}

/**
 * Build a synthetic I420 test frame (gradients, saturated gamut edges, noise)
 * and its decoded 8-bit sRGB RGBA representation for the reference WebGL path.
 */
function buildFixture(colour: FrameColours = PICTURE_COLOURS): TestFixture {
	const planes = new Uint8Array(LUMA_SIZE + CHROMA_SIZE * 2);
	const yPlane = planes.subarray(0, LUMA_SIZE);
	const uPlane = planes.subarray(LUMA_SIZE, LUMA_SIZE + CHROMA_SIZE);
	const vPlane = planes.subarray(LUMA_SIZE + CHROMA_SIZE);
	const halfW = WIDTH >> 1;
	const halfH = HEIGHT >> 1;

	// Deterministic PRNG for noise band.
	let seed = 0x51a7c309;
	const nextRand = (): number => {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		return seed / 4294967296;
	};

	const bandRows = halfH / 3; // 32 chroma rows = 64 luma rows per band.
	for (let by = 0; by < halfH; by++) {
		for (let bx = 0; bx < halfW; bx++) {
			const ci = by * halfW + bx;
			const y0Row = by * 2 * WIDTH + bx * 2;
			const y1Row = (by * 2 + 1) * WIDTH + bx * 2;

			if (by < bandRows) {
				// Band 0: smooth gradients (neutral gray + tinted multi-axis RGB ramps).
				const tx = bx / (halfW - 1);
				const ty = by / (bandRows - 1);
				const r = ty < 0.25 ? tx : tx;
				const g = ty < 0.25 ? tx : ty < 0.65 ? 1 - tx * 0.5 : (tx + ty) * 0.5;
				const b = ty < 0.25 ? tx : ty;
				const [Y0, U, V] = rgbToYuv(r, g, b, colour);
				const [Y1] = rgbToYuv(Math.min(1, r + 1 / WIDTH), g, b, colour);
				const [Y2] = rgbToYuv(r, Math.min(1, g + 1 / HEIGHT), b, colour);
				const [Y3] = rgbToYuv(Math.min(1, r + 1 / WIDTH), Math.min(1, g + 1 / HEIGHT), b, colour);
				yPlane[y0Row] = Y0;
				yPlane[y0Row + 1] = Y1;
				yPlane[y1Row] = Y2;
				yPlane[y1Row + 1] = Y3;
				uPlane[ci] = U;
				vPlane[ci] = V;
			} else if (by < bandRows * 2) {
				// Band 1: saturated gamut-boundary colours (hue wheel + primary/secondary solids + dark/bright edges).
				const sy = (by - bandRows) / (bandRows - 1);
				const sx = bx / (halfW - 1);
				let r: number;
				let g: number;
				let b: number;
				if (sy < 0.5) {
					// Full saturation rainbow from dark to full value (lies on gamut faces).
					[r, g, b] = hsvToRgb(sx, 1.0, 0.15 + (sy / 0.5) * 0.85);
				} else {
					// Full value rainbow sweeping saturation from 1 down to 0.3 + pure primary blocks.
					const t = (sy - 0.5) / 0.5;
					[r, g, b] = hsvToRgb(sx, 1.0 - t * 0.65, 1.0);
				}
				const [Y, U, V] = rgbToYuv(r, g, b, colour);
				yPlane[y0Row] = Y;
				yPlane[y0Row + 1] = Y;
				yPlane[y1Row] = Y;
				yPlane[y1Row + 1] = Y;
				uPlane[ci] = U;
				vPlane[ci] = V;
			} else {
				// Band 2: full-gamut random noise with per-pixel luma texture inside each 2x2 block.
				const baseR = nextRand();
				const baseG = nextRand();
				const baseB = nextRand();
				const [Y, U, V] = rgbToYuv(baseR, baseG, baseB, colour);
				const jitter = () => Math.round((nextRand() - 0.5) * 24);
				const minY = colour.fullRange ? 0 : 16;
				const maxY = colour.fullRange ? 255 : 235;
				const clampY = (val: number) => (val < minY ? minY : val > maxY ? maxY : val);
				yPlane[y0Row] = clampY(Y + jitter());
				yPlane[y0Row + 1] = clampY(Y + jitter());
				yPlane[y1Row] = clampY(Y + jitter());
				yPlane[y1Row + 1] = clampY(Y + jitter());
				uPlane[ci] = U;
				vPlane[ci] = V;
			}
		}
	}

	// Decode the exact I420 frame to 8-bit sRGB RGBA for the reference shader pass.
	const rgbaBytes = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
	for (let y = 0; y < HEIGHT; y++) {
		const cy = (y >> 1) * halfW;
		const row = y * WIDTH;
		for (let x = 0; x < WIDTH; x++) {
			const ci = cy + (x >> 1);
			const [r, g, b] = yuvToRgbBytes(yPlane[row + x]!, uPlane[ci]!, vPlane[ci]!, colour);
			const out = (row + x) * 4;
			rgbaBytes[out] = r;
			rgbaBytes[out + 1] = g;
			rgbaBytes[out + 2] = b;
			rgbaBytes[out + 3] = 255;
		}
	}
	return { planes, rgba: new ImageData(rgbaBytes, WIDTH, HEIGHT) };
}

function buildSmoothCubeLut(size = 17): GpuParamValues {
	// Warm filmic 3D LUT with teal shadows and golden highlights.
	const data = new Uint8Array(size ** 3 * 4);
	let offset = 0;
	for (let b = 0; b < size; b++) {
		const bf = b / (size - 1);
		for (let g = 0; g < size; g++) {
			const gf = g / (size - 1);
			for (let r = 0; r < size; r++) {
				const rf = r / (size - 1);
				const lum = 0.2126 * rf + 0.7152 * gf + 0.0722 * bf;
				const rOut = Math.min(1, Math.max(0, rf * 1.06 + 0.03 * lum - 0.02 * (1 - lum)));
				const gOut = Math.min(1, Math.max(0, gf * 0.99 + 0.01 * rf));
				const bOut = Math.min(1, Math.max(0, bf * 0.92 + 0.06 * (1 - lum)));
				data[offset++] = Math.round(rOut * 255);
				data[offset++] = Math.round(gOut * 255);
				data[offset++] = Math.round(bOut * 255);
				data[offset++] = 255;
			}
		}
	}
	return { lutSize: size, lutData: encodeLutData(data), intensity: 1 };
}

function effect(effectId: string, overrides: GpuParamValues = {}): GpuRenderEffect {
	return {
		effectId,
		params: { ...getGpuEffectDefaultParams(effectId), ...overrides }
	};
}

function comparePlanes(actual: Uint8Array, referenceBytes: Uint8Array): ErrorStats {
	const actualY = actual.subarray(0, LUMA_SIZE);
	const actualU = actual.subarray(LUMA_SIZE, LUMA_SIZE + CHROMA_SIZE);
	const actualV = actual.subarray(LUMA_SIZE + CHROMA_SIZE);

	let lumaSum = 0;
	let lumaWorst = 0;
	let over3 = 0;
	for (let i = 0; i < LUMA_SIZE; i++) {
		const d = Math.abs(actualY[i]! - referenceBytes[i]!);
		lumaSum += d;
		if (d > lumaWorst) lumaWorst = d;
		if (d > 3) over3++;
	}

	let chromaSum = 0;
	let chromaWorst = 0;
	const uBase = LUMA_SIZE;
	const vBase = LUMA_SIZE + CHROMA_SIZE;
	for (let i = 0; i < CHROMA_SIZE; i++) {
		const du = Math.abs(actualU[i]! - referenceBytes[uBase + i]!);
		const dv = Math.abs(actualV[i]! - referenceBytes[vBase + i]!);
		chromaSum += du + dv;
		if (du > chromaWorst) chromaWorst = du;
		if (dv > chromaWorst) chromaWorst = dv;
		if (du > 3) over3++;
		if (dv > 3) over3++;
	}

	const totalSamples = LUMA_SIZE + CHROMA_SIZE * 2;
	return {
		mean: (lumaSum + chromaSum) / totalSamples,
		worst: Math.max(lumaWorst, chromaWorst),
		withinThreeRatio: (totalSamples - over3) / totalSamples,
		lumaMean: lumaSum / LUMA_SIZE,
		lumaWorst,
		chromaMean: chromaSum / (CHROMA_SIZE * 2),
		chromaWorst
	};
}

/** Whether the encoder's pictures use a look for these. */
const fits = (effects: readonly GpuRenderEffect[]): boolean =>
	planarEffects(
		effects.map(({ effectId, params = {} }, index) => ({
			...{ id: `${index}`, type: 'gpu', enabled: true },
			...{ effectId, params }
		}))
	) !== null;

describe('colour looks', () => {
	const memory = new KernelMemory();
	const kernel = planarKernel(memory.memory);
	const target = takePlanes(memory, WIDTH, HEIGHT);
	const all = { left: 0, top: 0, right: WIDTH, bottom: HEIGHT };
	let gpuCanvas: OffscreenCanvas;
	let compositor: GpuCompositor;
	let readCanvas: OffscreenCanvas;
	let readCtx: OffscreenCanvasRenderingContext2D;
	let reader: PlanarCanvasReader;
	let refBuffer: Uint8Array<ArrayBuffer>;
	let bt709Fixture: TestFixture;

	beforeAll(() => {
		gpuCanvas = new OffscreenCanvas(WIDTH, HEIGHT);
		const created = GpuCompositor.create(gpuCanvas);
		if (!created) throw new Error('WebGL2 GpuCompositor unavailable in client test');
		compositor = created;

		readCanvas = new OffscreenCanvas(1, 1);
		readCtx = readCanvas.getContext('2d', { willReadFrequently: true })!;

		const planarReader = PlanarCanvasReader.create(WIDTH, HEIGHT);
		if (!planarReader) throw new Error('PlanarCanvasReader unavailable in client test');
		reader = planarReader;

		refBuffer = new Uint8Array(PlanarCanvasReader.byteLength(WIDTH, HEIGHT));
		bt709Fixture = buildFixture();
	});

	afterAll(() => {
		reader.dispose();
		compositor.dispose();
	});

	function makeGpuConverter(effects: readonly GpuRenderEffect[]): ConvertColours {
		return (input) => {
			const { width, height } = input;
			if (!compositor.render(input, width, height, effects, { time: 0 })) return null;
			if (readCanvas.width !== width || readCanvas.height !== height) {
				readCanvas.width = width;
				readCanvas.height = height;
			}
			readCtx.clearRect(0, 0, width, height);
			readCtx.drawImage(gpuCanvas, 0, 0);
			return readCtx.getImageData(0, 0, width, height).data;
		};
	}

	function measureCase(testCase: EffectCase): ErrorStats {
		const { planes, rgba } = testCase.input ? buildFixture(testCase.input) : bt709Fixture;
		const convert = makeGpuConverter(testCase.effects);
		const look = bakeLook(kernel, memory, testCase.input ?? PICTURE_COLOURS, convert);
		if (look === null) throw new Error('The effects did not run');
		memory.bytes.set(planes, target.address);
		applyLook(kernel, look, target, all);
		memory.give(look);

		// The GPU's own way, then the matrix of the encoder.
		expect(compositor.render(rgba, WIDTH, HEIGHT, testCase.effects, { time: 0 })).toBe(true);
		expect(reader.read(gpuCanvas, refBuffer)).toBe(true);
		const drawn = memory.bytes.subarray(target.address, target.address + planes.length);
		return comparePlanes(drawn, refBuffer);
	}

	const smoothCurves: GpuParamValues = {
		masterPoints: serializeCurveChannelPoints([
			{ x: 0, y: 0.04 },
			{ x: 0.25, y: 0.18 },
			{ x: 0.75, y: 0.84 },
			{ x: 1, y: 0.96 }
		]),
		redPoints: serializeCurveChannelPoints([
			{ x: 0, y: 0 },
			{ x: 0.5, y: 0.58 },
			{ x: 1, y: 1 }
		]),
		bluePoints: serializeCurveChannelPoints([
			{ x: 0, y: 0.05 },
			{ x: 0.5, y: 0.45 },
			{ x: 1, y: 0.92 }
		])
	};

	const gentleCurves: GpuParamValues = {
		masterPoints: serializeCurveChannelPoints([
			{ x: 0, y: 0.02 },
			{ x: 0.25, y: 0.21 },
			{ x: 0.75, y: 0.79 },
			{ x: 1, y: 0.98 }
		])
	};

	const acceptedCases: EffectCase[] = [
		// Pure colour space conversions (identity shader)
		{ name: 'identity (bt709 limited)', effects: [] },
		{
			name: 'colour-space (bt709 full)',
			effects: [],
			input: { matrix: 'bt709', fullRange: true }
		},
		{
			name: 'colour-space (bt601 limited)',
			effects: [],
			input: { matrix: 'bt601', fullRange: false }
		},
		{
			name: 'colour-space (bt601 full)',
			effects: [],
			input: { matrix: 'bt601', fullRange: true }
		},

		// 1. gpu-brightness (default + full schema extremes)
		{ name: 'gpu-brightness (default)', effects: [effect('gpu-brightness')] },
		{ name: 'gpu-brightness (+0.5)', effects: [effect('gpu-brightness', { amount: 0.5 })] },
		{ name: 'gpu-brightness (-0.5)', effects: [effect('gpu-brightness', { amount: -0.5 })] },
		{ name: 'gpu-brightness (+1.0)', effects: [effect('gpu-brightness', { amount: 1 })] },
		{ name: 'gpu-brightness (-1.0)', effects: [effect('gpu-brightness', { amount: -1 })] },

		// 2. gpu-contrast (default + accepted extremes)
		{ name: 'gpu-contrast (default)', effects: [effect('gpu-contrast')] },
		{ name: 'gpu-contrast (0.0)', effects: [effect('gpu-contrast', { amount: 0 })] },
		{ name: 'gpu-contrast (2.2)', effects: [effect('gpu-contrast', { amount: 2.2 })] },

		// 3. gpu-exposure (default + accepted extremes)
		{ name: 'gpu-exposure (default)', effects: [effect('gpu-exposure')] },
		{
			name: 'gpu-exposure (+1.15 EV, off +0.2)',
			effects: [effect('gpu-exposure', { exposure: 1.15, offset: 0.2, gamma: 1 })]
		},
		{
			name: 'gpu-exposure (-3 EV, gamma 0.45)',
			effects: [effect('gpu-exposure', { exposure: -3, offset: 0, gamma: 0.45 })]
		},
		{
			name: 'gpu-exposure (gamma 1.35)',
			effects: [effect('gpu-exposure', { exposure: 0, offset: 0, gamma: 1.35 })]
		},

		// 4. gpu-hue-shift (default + extreme shift with span=1, flow=0)
		{ name: 'gpu-hue-shift (default)', effects: [effect('gpu-hue-shift')] },
		{
			name: 'gpu-hue-shift (shift 0.33)',
			effects: [effect('gpu-hue-shift', { shift: 0.33, span: 1, flow: 0 })]
		},
		{
			name: 'gpu-hue-shift (shift 0.67)',
			effects: [effect('gpu-hue-shift', { shift: 0.67, span: 1, flow: 0 })]
		},

		// 5. gpu-invert
		{ name: 'gpu-invert', effects: [effect('gpu-invert')] },

		// 6. gpu-levels (default + accepted extremes)
		{ name: 'gpu-levels (default)', effects: [effect('gpu-levels')] },
		{
			name: 'gpu-levels (0.15..0.85, gamma 1.3)',
			effects: [
				effect('gpu-levels', {
					inputBlack: 0.15,
					inputWhite: 0.85,
					gamma: 1.3,
					outputBlack: 0.05,
					outputWhite: 0.95
				})
			]
		},
		{
			name: 'gpu-levels (gamma 0.5, inverted out)',
			effects: [
				effect('gpu-levels', {
					inputBlack: 0.1,
					inputWhite: 0.9,
					gamma: 0.5,
					outputBlack: 0.9,
					outputWhite: 0.1
				})
			]
		},

		// 7. gpu-saturation (default + full schema extremes)
		{ name: 'gpu-saturation (default)', effects: [effect('gpu-saturation')] },
		{ name: 'gpu-saturation (0.0)', effects: [effect('gpu-saturation', { amount: 0 })] },
		{ name: 'gpu-saturation (3.0)', effects: [effect('gpu-saturation', { amount: 3 })] },

		// 8. gpu-temperature (default + full schema extremes)
		{ name: 'gpu-temperature (default)', effects: [effect('gpu-temperature')] },
		{
			name: 'gpu-temperature (+1, tint +1)',
			effects: [effect('gpu-temperature', { temperature: 1, tint: 1 })]
		},
		{
			name: 'gpu-temperature (-1, tint -1)',
			effects: [effect('gpu-temperature', { temperature: -1, tint: -1 })]
		},

		// 9. gpu-grayscale (default + extremes)
		{ name: 'gpu-grayscale (default 1.0)', effects: [effect('gpu-grayscale')] },
		{ name: 'gpu-grayscale (0.5)', effects: [effect('gpu-grayscale', { amount: 0.5 })] },

		// 10. gpu-sepia (default + extremes)
		{ name: 'gpu-sepia (default 1.0)', effects: [effect('gpu-sepia')] },
		{ name: 'gpu-sepia (0.5)', effects: [effect('gpu-sepia', { amount: 0.5 })] },

		// 11. gpu-vibrance (default + full schema extremes)
		{ name: 'gpu-vibrance (default)', effects: [effect('gpu-vibrance')] },
		{ name: 'gpu-vibrance (+1.0)', effects: [effect('gpu-vibrance', { amount: 1 })] },
		{ name: 'gpu-vibrance (-1.0)', effects: [effect('gpu-vibrance', { amount: -1 })] },

		// 12. gpu-color-wheels (default + strong grade within accepted bounds)
		{ name: 'gpu-color-wheels (default)', effects: [effect('gpu-color-wheels')] },
		{
			name: 'gpu-color-wheels (creative grade)',
			effects: [
				effect('gpu-color-wheels', {
					shadowsHue: 220,
					shadowsAmount: 0.35,
					midtonesHue: 35,
					midtonesAmount: 0.3,
					highlightsHue: 50,
					highlightsAmount: 0.25,
					temperature: 30,
					tint: -20,
					exposure: 0.25,
					contrast: 1.25,
					saturation: 25,
					shadows: 15,
					highlights: -15,
					gamma: 1.15,
					hue: 56,
					colorBoost: 25
				})
			]
		},

		// 13. gpu-curves (default + strong S-curve)
		{ name: 'gpu-curves (default)', effects: [effect('gpu-curves')] },
		{ name: 'gpu-curves (strong S-curve)', effects: [effect('gpu-curves', smoothCurves)] },

		// 14. gpu-lut (default bypass + smooth 17^3 film LUT)
		{ name: 'gpu-lut (default)', effects: [effect('gpu-lut')] },
		{ name: 'gpu-lut (17^3 film LUT)', effects: [effect('gpu-lut', buildSmoothCubeLut(17))] },

		// Combined realistic grading stack
		{
			name: 'stack (wheels + exposure + curves)',
			effects: [
				effect('gpu-color-wheels', { contrast: 1.15, saturation: 14, temperature: 10 }),
				effect('gpu-exposure', { exposure: 0.12 }),
				effect('gpu-curves', gentleCurves)
			]
		}
	];

	it.each(acceptedCases)('$name stays within 0.6 mean and 99.9% <= 3 levels', (testCase) => {
		expect(fits(testCase.effects)).toBe(true);
		const stats = measureCase(testCase);
		expect(stats.mean).toBeLessThan(MEAN_LIMIT);
		expect(stats.withinThreeRatio).toBeGreaterThanOrEqual(WITHIN_THREE_MIN);
	});

	it('bakes every accepted colour chain on CPU without WebGL2 within the same accuracy bar', () => {
		for (const testCase of acceptedCases) {
			const { planes, rgba } = testCase.input ? buildFixture(testCase.input) : bt709Fixture;
			const look = bakeCpuLook(kernel, memory, testCase.input ?? PICTURE_COLOURS, testCase.effects);
			expect(look, testCase.name).not.toBeNull();
			memory.bytes.set(planes, target.address);
			applyLook(kernel, look!, target, all);
			memory.give(look!);

			expect(compositor.render(rgba, WIDTH, HEIGHT, testCase.effects, { time: 0 })).toBe(true);
			expect(reader.read(gpuCanvas, refBuffer)).toBe(true);
			const drawn = memory.bytes.subarray(target.address, target.address + planes.length);
			const stats = comparePlanes(drawn, refBuffer);
			expect(stats.mean, testCase.name).toBeLessThan(MEAN_LIMIT);
			expect(stats.withinThreeRatio, testCase.name).toBeGreaterThanOrEqual(WITHIN_THREE_MIN);
		}
	});

	it('measures rejected per-pixel edge cases to confirm why effectsFitLook refuses them', () => {
		const rejected: EffectCase[] = [
			{
				name: '[REFUSED] contrast (3.0)',
				effects: [effect('gpu-contrast', { amount: 3 })]
			},
			{
				name: '[REFUSED] secondary-qualifier mask',
				effects: [
					effect('gpu-secondary-qualifier', {
						hueCenter: 120,
						hueWidth: 35,
						hueSoftness: 5,
						showMask: true
					})
				]
			},
			{
				name: '[REFUSED] exposure (+3 EV)',
				effects: [effect('gpu-exposure', { exposure: 3 })]
			},
			{
				name: '[REFUSED] exposure (gamma 3.0)',
				effects: [effect('gpu-exposure', { gamma: 3 })]
			},
			{
				name: '[REFUSED] hue-shift (span 0.5)',
				effects: [effect('gpu-hue-shift', { shift: 0.25, span: 0.5 })]
			},
			{
				name: '[REFUSED] over-stacked contrast (2x2)',
				effects: [effect('gpu-contrast', { amount: 2 }), effect('gpu-contrast', { amount: 2 })]
			}
		];
		for (const testCase of rejected) {
			expect(fits(testCase.effects)).toBe(false);
			const stats = measureCase(testCase);
			// Every one of these genuinely violates the accuracy bar.
			expect(stats.mean >= MEAN_LIMIT || stats.withinThreeRatio < WITHIN_THREE_MIN).toBe(true);
		}
	});

	it('bakes standalone 3D LUTs directly without WebGL2 within the same accuracy bar', () => {
		const { planes, rgba } = bt709Fixture;
		for (const intensity of [1, 0.65]) {
			const effects = [effect('gpu-lut', { ...buildSmoothCubeLut(17), intensity })];
			const look = bakeDirectLut(kernel, memory, PICTURE_COLOURS, effects);
			expect(look).not.toBeNull();
			memory.bytes.set(planes, target.address);
			applyLook(kernel, look!, target, all);
			memory.give(look!);

			expect(compositor.render(rgba, WIDTH, HEIGHT, effects, { time: 0 })).toBe(true);
			expect(reader.read(gpuCanvas, refBuffer)).toBe(true);
			const drawn = memory.bytes.subarray(target.address, target.address + planes.length);
			const stats = comparePlanes(drawn, refBuffer);
			expect(stats.mean).toBeLessThan(MEAN_LIMIT);
			expect(stats.withinThreeRatio).toBeGreaterThanOrEqual(WITHIN_THREE_MIN);
		}
	});

	it('changes only the area it is given', () => {
		const white = bakeLook(kernel, memory, PICTURE_COLOURS, ({ data }) => data.fill(255))!;
		const width = 16;
		const height = 12;
		const planes = takePlanes(memory, width, height);
		const luma = width * height;
		memory.bytes.fill(40, planes.address, planes.address + luma);
		memory.bytes.fill(90, planes.address + luma, planes.address + luma * 1.5);
		// Three chroma samples across: one more than the kernel takes at once.
		applyLook(kernel, white, planes, { left: 4, top: 2, right: 10, bottom: 6 });
		const expected = Array.from({ length: luma * 1.5 }, (_, at) => {
			const [across, down, shrink] =
				at < luma ? [at % width, Math.floor(at / width), 1] : [at % 8, Math.floor(at / 8) % 6, 2];
			const [x, y] = [across * shrink, down * shrink];
			const inside = x >= 4 && x < 10 && y >= 2 && y < 6;
			return shrink === 1 ? (inside ? 235 : 40) : inside ? 128 : 90;
		});
		const { bytes } = memory;
		expect([...bytes.subarray(planes.address, planes.address + luma * 1.5)]).toEqual(expected);
	});
});
