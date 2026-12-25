import { describe, expect, it } from 'vitest';
import { applyImageGradePixels } from '#lib/editor-color-grade/image-grade.ts';
import {
	defaultEditorColorGradeAdjustments,
	type EditorColorGrade
} from '#lib/editor-color-grade/model.ts';
import { LivePixelKernel } from './live-pixel-kernel';

function makeSamplePixels(count: number): Uint8ClampedArray {
	const data = new Uint8ClampedArray(count * 4);
	for (let i = 0; i < count; i++) {
		data[i * 4] = (i * 37) & 255;
		data[i * 4 + 1] = (i * 113 + 7) & 255;
		data[i * 4 + 2] = (i * 211 + 19) & 255;
		data[i * 4 + 3] = (i * 53 + 17) & 255;
	}
	return data;
}

function referenceTentBlur(
	src: Uint8ClampedArray,
	width: number,
	height: number,
	radius: number
): Uint8ClampedArray {
	const samples = 30;
	const pass = (input: Uint8ClampedArray, horizontal: boolean): Uint8ClampedArray => {
		const out = new Uint8ClampedArray(input.length);
		for (let y = 0; y < height; y++) {
			for (let x = 0; x < width; x++) {
				let r = 0;
				let g = 0;
				let b = 0;
				let a = 0;
				let totalA = 0;
				let totalC = 0;
				for (let s = -samples; s <= samples; s++) {
					const percent = s / samples;
					const weight = 1 - Math.abs(percent);
					if (weight <= 0) continue;
					const offset = Math.round(percent * radius);
					const sx = horizontal ? Math.max(0, Math.min(width - 1, x + offset)) : x;
					const sy = horizontal ? y : Math.max(0, Math.min(height - 1, y + offset));
					const idx = (sy * width + sx) * 4;
					const sa = input[idx + 3] / 255;
					const wa = weight * sa;
					r += input[idx] * wa;
					g += input[idx + 1] * wa;
					b += input[idx + 2] * wa;
					a += wa;
					totalA += weight;
					totalC += wa;
				}
				const at = (y * width + x) * 4;
				out[at + 3] = Math.round((a / totalA) * 255);
				if (totalC > 0 && out[at + 3] > 0) {
					out[at] = Math.round(r / totalC);
					out[at + 1] = Math.round(g / totalC);
					out[at + 2] = Math.round(b / totalC);
				}
			}
		}
		return out;
	};
	return pass(pass(src, true), false);
}

describe('LivePixelKernel', () => {
	it('matches the shared grade bit-for-bit on channel-only controls and preserves alpha', () => {
		const kernel = new LivePixelKernel();
		try {
			const source = makeSamplePixels(1024);
			const target = new Uint8ClampedArray(source.length);
			const grade: EditorColorGrade = {
				...defaultEditorColorGradeAdjustments(),
				brightness: 0.14,
				exposure: -0.25,
				contrast: 0.3,
				temperature: 0.35,
				tint: -0.2,
				curves: { masterPoints: '[[0,0],[0.3,0.2],[0.7,0.85],[1,1]]' }
			};
			expect(kernel.processRgba(source, target, 32, 32, grade, 0)).toBe(true);
			const expected = source.slice();
			applyImageGradePixels(expected, grade);
			expect([...target]).toEqual([...expected]);
		} finally {
			kernel.dispose();
		}
	});

	it('stays within 3/255 of the shared grade for 3D colour controls and preserves alpha', () => {
		const kernel = new LivePixelKernel();
		try {
			const source = makeSamplePixels(1024);
			const target = new Uint8ClampedArray(source.length);
			const cases: EditorColorGrade[] = [
				{ ...defaultEditorColorGradeAdjustments(), saturation: 0.6 },
				{ ...defaultEditorColorGradeAdjustments(), vibrance: 0.5 },
				{ ...defaultEditorColorGradeAdjustments(), hue: 0.17 },
				{
					...defaultEditorColorGradeAdjustments(),
					shadows: 0.4,
					highlights: -0.3
				},
				{
					...defaultEditorColorGradeAdjustments(),
					wheels: {
						shadowsHue: 210,
						shadowsAmount: 0.4,
						midtonesHue: 40,
						midtonesAmount: 0.3,
						highlightsHue: 320,
						highlightsAmount: 0.4,
						offsetHue: 0,
						offsetAmount: 0,
						lift: 0.05,
						gamma: 1.2,
						gain: 1.1,
						offset: 0
					}
				}
			];
			for (const grade of cases) {
				expect(kernel.processRgba(source, target, 32, 32, grade, 0)).toBe(true);
				const expected = source.slice();
				applyImageGradePixels(expected, grade);
				let maxChannelDiff = 0;
				let totalDiff = 0;
				for (let i = 0; i < source.length; i++) {
					if ((i & 3) === 3) {
						expect(target[i]).toBe(source[i]);
						continue;
					}
					const diff = Math.abs(target[i] - expected[i]);
					if (diff > maxChannelDiff) maxChannelDiff = diff;
					totalDiff += diff;
				}
				expect(maxChannelDiff).toBeLessThanOrEqual(3);
				expect(totalDiff / (source.length * 0.75)).toBeLessThan(0.6);
			}
		} finally {
			kernel.dispose();
		}
	});

	it('matches premultiplied tent blur on opaque and transparent edges without dark fringes', () => {
		const kernel = new LivePixelKernel();
		try {
			const width = 48;
			const height = 40;
			const opaque = new Uint8ClampedArray(width * height * 4);
			const cutout = new Uint8ClampedArray(width * height * 4);
			for (let y = 0; y < height; y++) {
				for (let x = 0; x < width; x++) {
					const at = (y * width + x) * 4;
					const inside = x >= 12 && x < 36 && y >= 10 && y < 30;
					opaque[at] = inside ? 240 : 20;
					opaque[at + 1] = Math.round((x / width) * 255);
					opaque[at + 2] = Math.round((y / height) * 255);
					opaque[at + 3] = 255;

					cutout[at] = inside ? 240 : 0;
					cutout[at + 1] = inside ? 120 : 0;
					cutout[at + 2] = inside ? 40 : 0;
					cutout[at + 3] = inside ? 255 : 0;
				}
			}
			const outOpaque = new Uint8ClampedArray(opaque.length);
			expect(kernel.processRgba(opaque, outOpaque, width, height, null, 5.5)).toBe(true);
			const refOpaque = referenceTentBlur(opaque, width, height, 5.5);
			let sumOpaque = 0;
			for (let i = 0; i < opaque.length; i++) sumOpaque += Math.abs(outOpaque[i] - refOpaque[i]);
			expect(sumOpaque / opaque.length).toBeLessThan(1.5);

			const outCutout = new Uint8ClampedArray(cutout.length);
			expect(kernel.processRgba(cutout, outCutout, width, height, null, 5.5)).toBe(true);
			// Every blurred pixel with non-zero alpha keeps the uniform foreground colour (no black fringe).
			for (let i = 0; i < outCutout.length; i += 4) {
				if (outCutout[i + 3] === 0) continue;
				expect(Math.abs(outCutout[i] - 240)).toBeLessThanOrEqual(2);
				expect(Math.abs(outCutout[i + 1] - 120)).toBeLessThanOrEqual(2);
				expect(Math.abs(outCutout[i + 2] - 40)).toBeLessThanOrEqual(2);
			}

			// Releasing memory on page switch leaves the kernel ready for the next page.
			kernel.release();
			expect(kernel.processRgba(opaque, outOpaque, width, height, null, 3.0)).toBe(true);
		} finally {
			kernel.dispose();
		}
	});

	it('blurs an alpha silhouette into a tinted drop shadow matching Gaussian stdDev = blur / 2', () => {
		const kernel = new LivePixelKernel();
		try {
			const width = 64;
			const height = 64;
			const alpha = new Uint8Array(width * height);
			for (let y = 20; y < 44; y++) {
				for (let x = 20; x < 44; x++) alpha[y * width + x] = 255;
			}
			const target = new Uint8ClampedArray(width * height * 4);
			const rgb = 0x00112233; // R=0x33, G=0x22, B=0x11
			expect(kernel.blurAlphaShadow(alpha, target, width, height, 10, rgb, 0.5)).toBe(true);
			// Center pixel is well inside the solid square: ~128 alpha, exact shadow RGB.
			const center = (32 * width + 32) * 4;
			expect(target[center]).toBe(0x33);
			expect(target[center + 1]).toBe(0x22);
			expect(target[center + 2]).toBe(0x11);
			expect(Math.abs(target[center + 3] - 128)).toBeLessThanOrEqual(4);
			// Corner pixel far from the square stays transparent.
			expect(target[3]).toBe(0);
		} finally {
			kernel.dispose();
		}
	});
});
