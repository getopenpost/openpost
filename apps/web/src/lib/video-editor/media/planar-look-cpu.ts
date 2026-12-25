/**
 * Evaluates per-pixel colour effects accepted by `planar-look-limits.ts` directly on the CPU over
 * the 52^3 RGB colour cube, matching the WebGL2 shaders in `effects/gpu/shaders/color.ts`,
 * `effects/gpu/curves.ts`, and `effects/gpu/lut.ts` (with 8-bit inter-pass quantization matching
 * `effects/gpu/color-batch.ts` and RGBA8 framebuffers).
 *
 * Avoids spinning up WebGL2 / SwiftShader contexts in every export worker when baking colour looks.
 */
import { buildCurvesLut } from '#lib/editor-color-grade/curves.ts';
import type { GpuRenderEffect } from '../effects/gpu/compositor';
import { readNumber, readString, type GpuParamValues } from '../effects/gpu/types';

type CpuPass = (buf: Uint8ClampedArray) => void;

const INV_255 = 1 / 255;

function clamp01(value: number): number {
	return value < 0 ? 0 : value > 1 ? 1 : value;
}

function quantize(value: number): number {
	if (value <= 0) return 0;
	if (value >= 1) return 255;
	return Math.round(value * 255);
}

function fract(value: number): number {
	return value - Math.floor(value);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
	const t = clamp01((x - edge0) / (edge1 - edge0));
	return t * t * (3 - 2 * t);
}

function rgb2hsv(r: number, g: number, b: number): [number, number, number] {
	const bg = b <= g;
	const px = bg ? g : b;
	const py = bg ? b : g;
	const pz = bg ? 0 : -1;
	const pw = bg ? -1 / 3 : 2 / 3;
	const pr = px <= r;
	const qx = pr ? r : px;
	const qz = pr ? pz : pw;
	const qw = pr ? px : r;
	const d = qx - Math.min(qw, py);
	const e = 1e-10;
	return [Math.abs(qz + (qw - py) / (6 * d + e)), d / (qx + e), qx];
}

function hsv2rgb(h: number, s: number, v: number): [number, number, number] {
	const pr = Math.abs(fract(h + 1) * 6 - 3);
	const pg = Math.abs(fract(h + 2 / 3) * 6 - 3);
	const pb = Math.abs(fract(h + 1 / 3) * 6 - 3);
	return [
		v * (1 + (clamp01(pr - 1) - 1) * s),
		v * (1 + (clamp01(pg - 1) - 1) * s),
		v * (1 + (clamp01(pb - 1) - 1) * s)
	];
}

function build1dPass(fn: (value: number) => number): CpuPass {
	const lut = new Uint8Array(256);
	for (let i = 0; i < 256; i++) lut[i] = quantize(fn(i * INV_255));
	return (buf) => {
		for (let i = 0; i < buf.length; i += 4) {
			buf[i] = lut[buf[i]!]!;
			buf[i + 1] = lut[buf[i + 1]!]!;
			buf[i + 2] = lut[buf[i + 2]!]!;
		}
	};
}

function buildHueShiftPass(params: GpuParamValues): CpuPass | null {
	const flow = readNumber(params, 'flow', 0);
	if (flow !== 0) return null;
	const shift = readNumber(params, 'shift', 0);
	const span = readNumber(params, 'span', 1);
	if (shift === 0 && span === 1) return () => {};
	return (buf) => {
		for (let i = 0; i < buf.length; i += 4) {
			const [h, s, v] = rgb2hsv(buf[i]! * INV_255, buf[i + 1]! * INV_255, buf[i + 2]! * INV_255);
			const [r, g, b] = hsv2rgb(fract(shift + h * span), s, v);
			buf[i] = quantize(r);
			buf[i + 1] = quantize(g);
			buf[i + 2] = quantize(b);
		}
	};
}

function buildSaturationPass(amount: number): CpuPass {
	if (amount === 1) return () => {};
	return (buf) => {
		for (let i = 0; i < buf.length; i += 4) {
			const r = buf[i]! * INV_255;
			const g = buf[i + 1]! * INV_255;
			const b = buf[i + 2]! * INV_255;
			const gray = 0.299 * r + 0.587 * g + 0.114 * b;
			buf[i] = quantize(gray + (r - gray) * amount);
			buf[i + 1] = quantize(gray + (g - gray) * amount);
			buf[i + 2] = quantize(gray + (b - gray) * amount);
		}
	};
}

function buildTemperaturePass(temperature: number, tint: number): CpuPass {
	const dr = temperature * 0.1 + tint * 0.05;
	const dg = -tint * 0.1;
	const db = -temperature * 0.1 + tint * 0.05;
	if (dr === 0 && dg === 0 && db === 0) return () => {};
	const lutR = new Uint8Array(256);
	const lutG = new Uint8Array(256);
	const lutB = new Uint8Array(256);
	for (let i = 0; i < 256; i++) {
		const v = i * INV_255;
		lutR[i] = quantize(v + dr);
		lutG[i] = quantize(v + dg);
		lutB[i] = quantize(v + db);
	}
	return (buf) => {
		for (let i = 0; i < buf.length; i += 4) {
			buf[i] = lutR[buf[i]!]!;
			buf[i + 1] = lutG[buf[i + 1]!]!;
			buf[i + 2] = lutB[buf[i + 2]!]!;
		}
	};
}

function buildGrayscalePass(amount: number): CpuPass {
	if (amount === 0) return () => {};
	const keep = 1 - amount;
	return (buf) => {
		for (let i = 0; i < buf.length; i += 4) {
			const r = buf[i]! * INV_255;
			const g = buf[i + 1]! * INV_255;
			const b = buf[i + 2]! * INV_255;
			const gray = 0.299 * r + 0.587 * g + 0.114 * b;
			buf[i] = quantize(r * keep + gray * amount);
			buf[i + 1] = quantize(g * keep + gray * amount);
			buf[i + 2] = quantize(b * keep + gray * amount);
		}
	};
}

function buildSepiaPass(amount: number): CpuPass {
	if (amount === 0) return () => {};
	const keep = 1 - amount;
	return (buf) => {
		for (let i = 0; i < buf.length; i += 4) {
			const r = buf[i]! * INV_255;
			const g = buf[i + 1]! * INV_255;
			const b = buf[i + 2]! * INV_255;
			const sr = 0.393 * r + 0.769 * g + 0.189 * b;
			const sg = 0.349 * r + 0.686 * g + 0.168 * b;
			const sb = 0.272 * r + 0.534 * g + 0.131 * b;
			buf[i] = quantize(r * keep + sr * amount);
			buf[i + 1] = quantize(g * keep + sg * amount);
			buf[i + 2] = quantize(b * keep + sb * amount);
		}
	};
}

function buildVibrancePass(amount: number): CpuPass {
	if (amount === 0) return () => {};
	return (buf) => {
		for (let i = 0; i < buf.length; i += 4) {
			const r = buf[i]! * INV_255;
			const g = buf[i + 1]! * INV_255;
			const b = buf[i + 2]! * INV_255;
			const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
			const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
			const sat = (maxC - minC) / (maxC + 0.001);
			const factor = 1 + amount * (1 - sat);
			const gray = 0.299 * r + 0.587 * g + 0.114 * b;
			buf[i] = quantize(gray + (r - gray) * factor);
			buf[i + 1] = quantize(gray + (g - gray) * factor);
			buf[i + 2] = quantize(gray + (b - gray) * factor);
		}
	};
}

function wheelScale(hue: number, amount: number): [number, number, number] | null {
	if (amount < 0.001) return null;
	const [tr, tg, tb] = hsv2rgb(hue / 360, 1, 1);
	return [1 + (tr - 1) * amount, 1 + (tg - 1) * amount, 1 + (tb - 1) * amount];
}

function buildColorWheelsPass(params: GpuParamValues): CpuPass {
	const shScale = wheelScale(
		readNumber(params, 'shadowsHue', 0),
		readNumber(params, 'shadowsAmount', 0)
	);
	const midScale = wheelScale(
		readNumber(params, 'midtonesHue', 0),
		readNumber(params, 'midtonesAmount', 0)
	);
	const hlScale = wheelScale(
		readNumber(params, 'highlightsHue', 0),
		readNumber(params, 'highlightsAmount', 0)
	);
	const offScale = wheelScale(
		readNumber(params, 'offsetHue', 0),
		readNumber(params, 'offsetAmount', 0)
	);

	const temp = readNumber(params, 'temperature', 0) / 100;
	const tint = readNumber(params, 'tint', 0) / 100;
	const dr = temp * 0.1 + tint * 0.05;
	const dg = -tint * 0.1;
	const db = -temp * 0.1 + tint * 0.05;

	const expMul = Math.pow(2, readNumber(params, 'exposure', 0));
	const contrast = readNumber(params, 'contrast', 1);
	const pivot = readNumber(params, 'pivot', 0.5);
	const midDetail = readNumber(params, 'midDetail', 0);
	const hasMidDetail = Math.abs(midDetail) > 0.001;
	const midDetailFactor = 1 + midDetail / 100;

	const liftOffset = readNumber(params, 'lift', 0) + readNumber(params, 'offset', 0);
	const gain = readNumber(params, 'gain', 1);
	const invGamma = 1 / Math.max(readNumber(params, 'gamma', 1), 0.05);
	const blackPoint = readNumber(params, 'blackPoint', 0);
	const invPointSpan = 1 / Math.max(readNumber(params, 'whitePoint', 1) - blackPoint, 0.001);
	const shadows = readNumber(params, 'shadows', 0) / 100;
	const highlights = readNumber(params, 'highlights', 0) / 100;
	const sat = 1 + readNumber(params, 'saturation', 0) / 100;
	const colorBoost = readNumber(params, 'colorBoost', 0) / 100;
	const hasColorBoost = Math.abs(colorBoost) > 0.001;
	const hue = readNumber(params, 'hue', 50);
	const hasHueShift = Math.abs(hue - 50) > 0.001;
	const hueDelta = (hue - 50) / 100;
	const lumMix = clamp01(readNumber(params, 'lumMix', 100) / 100);

	return (buf) => {
		for (let i = 0; i < buf.length; i += 4) {
			let r = buf[i]! * INV_255;
			let g = buf[i + 1]! * INV_255;
			let b = buf[i + 2]! * INV_255;

			const luma = 0.299 * r + 0.587 * g + 0.114 * b;
			const shadowMask = 1 - smoothstep(0, 0.5, luma);
			const highlightMask = smoothstep(0.5, 1, luma);
			const midtoneMask = 1 - shadowMask - highlightMask;

			if (shScale) {
				r += r * (shScale[0] - 1) * shadowMask;
				g += g * (shScale[1] - 1) * shadowMask;
				b += b * (shScale[2] - 1) * shadowMask;
			}
			if (midScale) {
				r += r * (midScale[0] - 1) * midtoneMask;
				g += g * (midScale[1] - 1) * midtoneMask;
				b += b * (midScale[2] - 1) * midtoneMask;
			}
			if (hlScale) {
				r += r * (hlScale[0] - 1) * highlightMask;
				g += g * (hlScale[1] - 1) * highlightMask;
				b += b * (hlScale[2] - 1) * highlightMask;
			}
			if (offScale) {
				r *= offScale[0];
				g *= offScale[1];
				b *= offScale[2];
			}

			r += dr;
			g += dg;
			b += db;

			r = (r * expMul - pivot) * contrast + pivot;
			g = (g * expMul - pivot) * contrast + pivot;
			b = (b * expMul - pivot) * contrast + pivot;

			if (hasMidDetail) {
				const detailLuma = 0.299 * r + 0.587 * g + 0.114 * b;
				const adjR = detailLuma + (r - detailLuma) * midDetailFactor;
				const adjG = detailLuma + (g - detailLuma) * midDetailFactor;
				const adjB = detailLuma + (b - detailLuma) * midDetailFactor;
				r += (adjR - r) * midtoneMask;
				g += (adjG - g) * midtoneMask;
				b += (adjB - b) * midtoneMask;
			}

			r = (r + liftOffset) * gain;
			g = (g + liftOffset) * gain;
			b = (b + liftOffset) * gain;

			r = r > 0 ? (invGamma === 1 ? r : Math.pow(r, invGamma)) : 0;
			g = g > 0 ? (invGamma === 1 ? g : Math.pow(g, invGamma)) : 0;
			b = b > 0 ? (invGamma === 1 ? b : Math.pow(b, invGamma)) : 0;

			const shAdd = shadows * shadowMask + highlights * highlightMask;
			r = (r - blackPoint) * invPointSpan + shAdd;
			g = (g - blackPoint) * invPointSpan + shAdd;
			b = (b - blackPoint) * invPointSpan + shAdd;

			if (sat !== 1) {
				const gray = 0.299 * r + 0.587 * g + 0.114 * b;
				r = gray + (r - gray) * sat;
				g = gray + (g - gray) * sat;
				b = gray + (b - gray) * sat;
			}

			if (hasColorBoost) {
				const boostedGray = 0.299 * r + 0.587 * g + 0.114 * b;
				const cr = r - boostedGray;
				const cg = g - boostedGray;
				const cb = b - boostedGray;
				const len = Math.sqrt(cr * cr + cg * cg + cb * cb);
				const factor = 1 + colorBoost * (1 - clamp01(len));
				r = boostedGray + cr * factor;
				g = boostedGray + cg * factor;
				b = boostedGray + cb * factor;
			}

			if (hasHueShift) {
				const [h, s, v] = rgb2hsv(r, g, b);
				[r, g, b] = hsv2rgb(fract(h + hueDelta), s, v);
			}

			if (lumMix < 1) {
				const postLuma = 0.299 * r + 0.587 * g + 0.114 * b;
				r = postLuma + (r - postLuma) * lumMix;
				g = postLuma + (g - postLuma) * lumMix;
				b = postLuma + (b - postLuma) * lumMix;
			}

			buf[i] = quantize(r);
			buf[i + 1] = quantize(g);
			buf[i + 2] = quantize(b);
		}
	};
}

function buildCurvesPass(params: GpuParamValues): CpuPass {
	const lut = buildCurvesLut(params);
	return (buf) => {
		for (let i = 0; i < buf.length; i += 4) {
			buf[i] = lut[buf[i]! * 4]!;
			buf[i + 1] = lut[buf[i + 1]! * 4 + 1]!;
			buf[i + 2] = lut[buf[i + 2]! * 4 + 2]!;
		}
	};
}

function buildLutPass(params: GpuParamValues): CpuPass {
	const intensity = clamp01(readNumber(params, 'intensity', 1));
	const size = Math.min(129, Math.max(2, Math.floor(readNumber(params, 'lutSize', 2))));
	const encoded = readString(params, 'lutData', '');
	if (encoded.length === 0 || intensity === 0) return () => {};
	let raw: Uint8Array;
	try {
		const binary = atob(encoded);
		raw = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i++) raw[i] = binary.charCodeAt(i);
	} catch {
		return () => {};
	}
	if (raw.length !== size * size * size * 4) return () => {};
	const maxIdx = size - 1;
	const scale = maxIdx * INV_255;
	const strideG = size * 4;
	const strideB = size * size * 4;
	const keep = 1 - intensity;

	return (buf) => {
		for (let i = 0; i < buf.length; i += 4) {
			const rByte = buf[i]!;
			const gByte = buf[i + 1]!;
			const bByte = buf[i + 2]!;
			const sx = rByte * scale;
			const sy = gByte * scale;
			const sz = bByte * scale;
			const x0 = Math.floor(sx);
			const y0 = Math.floor(sy);
			const z0 = Math.floor(sz);
			const x1 = x0 < maxIdx ? x0 + 1 : maxIdx;
			const y1 = y0 < maxIdx ? y0 + 1 : maxIdx;
			const z1 = z0 < maxIdx ? z0 + 1 : maxIdx;
			const fx = sx - x0;
			const fy = sy - y0;
			const fz = sz - z0;
			const o000 = z0 * strideB + y0 * strideG + x0 * 4;
			const o100 = z0 * strideB + y0 * strideG + x1 * 4;
			const o010 = z0 * strideB + y1 * strideG + x0 * 4;
			const o110 = z0 * strideB + y1 * strideG + x1 * 4;
			const o001 = z1 * strideB + y0 * strideG + x0 * 4;
			const o101 = z1 * strideB + y0 * strideG + x1 * 4;
			const o011 = z1 * strideB + y1 * strideG + x0 * 4;
			const o111 = z1 * strideB + y1 * strideG + x1 * 4;
			for (let c = 0; c < 3; c++) {
				const c00 = raw[o000 + c]! + (raw[o100 + c]! - raw[o000 + c]!) * fx;
				const c10 = raw[o010 + c]! + (raw[o110 + c]! - raw[o010 + c]!) * fx;
				const c01 = raw[o001 + c]! + (raw[o101 + c]! - raw[o001 + c]!) * fx;
				const c11 = raw[o011 + c]! + (raw[o111 + c]! - raw[o011 + c]!) * fx;
				const c0 = c00 + (c10 - c00) * fy;
				const c1 = c01 + (c11 - c01) * fy;
				const graded = c0 + (c1 - c0) * fz;
				const src = c === 0 ? rByte : c === 1 ? gByte : bByte;
				buf[i + c] = Math.round(src * keep + graded * intensity);
			}
		}
	};
}

function compileCpuPass(effect: GpuRenderEffect): CpuPass | null {
	const { effectId, params } = effect;
	switch (effectId) {
		case 'gpu-brightness': {
			const amount = readNumber(params, 'amount', 0);
			return amount === 0 ? () => {} : build1dPass((v) => v + amount);
		}
		case 'gpu-contrast': {
			const amount = readNumber(params, 'amount', 1);
			return amount === 1 ? () => {} : build1dPass((v) => (v - 0.5) * amount + 0.5);
		}
		case 'gpu-exposure': {
			const exp = readNumber(params, 'exposure', 0);
			const offset = readNumber(params, 'offset', 0);
			const gamma = readNumber(params, 'gamma', 1);
			if (gamma <= 0) return null;
			if (exp === 0 && offset === 0 && gamma === 1) return () => {};
			const mul = Math.pow(2, exp);
			const invGamma = 1 / gamma;
			return build1dPass((v) => {
				const shifted = v * mul + offset;
				return shifted > 0 ? Math.pow(shifted, invGamma) : 0;
			});
		}
		case 'gpu-hue-shift':
			return buildHueShiftPass(params);
		case 'gpu-invert':
			return build1dPass((v) => 1 - v);
		case 'gpu-levels': {
			const inBlack = readNumber(params, 'inputBlack', 0);
			const inWhite = readNumber(params, 'inputWhite', 1);
			const gamma = readNumber(params, 'gamma', 1);
			const outBlack = readNumber(params, 'outputBlack', 0);
			const outWhite = readNumber(params, 'outputWhite', 1);
			const span = inWhite - inBlack;
			if (Math.abs(span) < 1e-6 || gamma <= 0) return null;
			const invGamma = 1 / gamma;
			return build1dPass((v) => {
				const norm = clamp01((v - inBlack) / span);
				const curved = norm > 0 ? Math.pow(norm, invGamma) : 0;
				return outBlack + (outWhite - outBlack) * curved;
			});
		}
		case 'gpu-saturation':
			return buildSaturationPass(readNumber(params, 'amount', 1));
		case 'gpu-temperature':
			return buildTemperaturePass(
				readNumber(params, 'temperature', 0),
				readNumber(params, 'tint', 0)
			);
		case 'gpu-grayscale':
			return buildGrayscalePass(readNumber(params, 'amount', 1));
		case 'gpu-sepia':
			return buildSepiaPass(readNumber(params, 'amount', 1));
		case 'gpu-vibrance':
			return buildVibrancePass(readNumber(params, 'amount', 0));
		case 'gpu-color-wheels':
			return buildColorWheelsPass(params);
		case 'gpu-curves':
			return buildCurvesPass(params);
		case 'gpu-lut':
			return buildLutPass(params);
		default:
			return null;
	}
}

/**
 * Evaluate `effects` over a `steps^3` RGB cube in RGBA8 order (red fastest), matching the
 * layout `planar-look.ts` passes to `bakeLattice`. Returns `null` if any effect cannot run on CPU.
 */
export function evaluateCpuLookCube(
	effects: readonly GpuRenderEffect[],
	steps: number
): Uint8ClampedArray<ArrayBuffer> | null {
	const passes: CpuPass[] = [];
	for (const effect of effects) {
		const compiled = compileCpuPass(effect);
		if (!compiled) return null;
		passes.push(compiled);
	}
	const step = 255 / (steps - 1);
	const cube = new Uint8ClampedArray(steps * steps * steps * 4);
	let at = 0;
	for (let blue = 0; blue < steps; blue++) {
		const bByte = Math.round(blue * step);
		for (let green = 0; green < steps; green++) {
			const gByte = Math.round(green * step);
			for (let red = 0; red < steps; red++) {
				cube[at++] = Math.round(red * step);
				cube[at++] = gByte;
				cube[at++] = bByte;
				cube[at++] = 255;
			}
		}
	}
	for (const pass of passes) pass(cube);
	return cube;
}
