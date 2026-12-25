import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
	blendPicturePatch,
	createPicturePatch,
	type PicturePatch
} from '../../media/planar-picture';
import { colorGradeOf, compileYuvEvaluator } from './affine-grade.ts';
import { annexBNals, joinNals, nalType, packetNals } from './bits.ts';
import { ColorTranscoder } from './color-transcoder.ts';
import { buildAvcC, parseAvcC } from './parameter-sets.ts';
import { createJoinState, StreamJoiner } from './stream-joiner.ts';
import type { ToneEffect } from './tone-map.ts';

const GRADED_EFFECTS: readonly ToneEffect[] = [
	{
		enabled: true,
		effectId: 'gpu-color-wheels',
		params: { contrast: 1.12, saturation: 14, temperature: 6 }
	},
	{ enabled: true, effectId: 'gpu-exposure', params: { exposure: 0.12 } }
];

const CURVE_EFFECTS: readonly ToneEffect[] = [
	{
		enabled: true,
		effectId: 'gpu-curves',
		params: {
			masterShadowX: 0.22,
			masterShadowY: 0.12,
			masterHighlightX: 0.78,
			masterHighlightY: 0.9
		}
	}
];

function load264(name: 'reconstruct-main' | 'reconstruct-high') {
	const url = new URL(`../fixtures/avc-${name}.264`, import.meta.url);
	const nals = [...annexBNals(new Uint8Array(readFileSync(url)))];
	const packets: Uint8Array[][] = [];
	for (const nal of nals) {
		if (nalType(nal) !== 1 && nalType(nal) !== 5) continue;
		if ((nal[1]! & 0x80) !== 0) packets.push([]);
		packets.at(-1)?.push(nal);
	}
	const sps = nals.filter((nal) => nalType(nal) === 7)[0]!;
	const pps = nals.filter((nal) => nalType(nal) === 8)[0]!;
	const description = buildAvcC(sps, [pps]);
	const second = packets.findIndex((packet, index) => index > 0 && nalType(packet[0]!) === 5);
	const group = packets.slice(0, second < 0 ? packets.length : second).map(joinNals);
	return { description, group };
}

/** Convert length-prefixed AVCC packets + avcC description into an Annex B bitstream. */
function toAnnexB(description: Uint8Array, packets: readonly Uint8Array[]): Uint8Array {
	const cfg = parseAvcC(description);
	const chunks: Uint8Array[] = [];
	const startCode = new Uint8Array([0, 0, 0, 1]);
	let at = 5;
	const numSps = description[at++]! & 31;
	for (let i = 0; i < numSps; i++) {
		const len = (description[at]! << 8) | description[at + 1]!;
		at += 2;
		chunks.push(startCode, description.subarray(at, at + len));
		at += len;
	}
	const numPps = description[at++]!;
	for (let i = 0; i < numPps; i++) {
		const len = (description[at]! << 8) | description[at + 1]!;
		at += 2;
		chunks.push(startCode, description.subarray(at, at + len));
		at += len;
	}
	for (const packet of packets) {
		for (const nal of packetNals(packet, cfg.lengthSize)) {
			chunks.push(startCode, nal);
		}
	}
	const total = chunks.reduce((sum, c) => sum + c.length, 0);
	const out = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.length;
	}
	return out;
}

interface YuvFrame {
	width: number;
	height: number;
	y: Uint8Array;
	u: Uint8Array;
	v: Uint8Array;
}

/** Decode an H.264 Annex B stream with ffmpeg, asserting zero decoder warnings or errors. */
function ffmpegDecode(description: Uint8Array, packets: readonly Uint8Array[]): YuvFrame[] {
	const cfg = parseAvcC(description);
	const sps = cfg.sps[0]!;
	const width = sps.mbWidth * 16 - sps.crop.left - sps.crop.right;
	const height = sps.mbHeight * 16 - sps.crop.top - sps.crop.bottom;
	const stream = toAnnexB(description, packets);
	const res = spawnSync(
		'ffmpeg',
		[
			'-v',
			'warning',
			'-f',
			'h264',
			'-i',
			'pipe:0',
			'-f',
			'rawvideo',
			'-pix_fmt',
			'yuv420p',
			'pipe:1'
		],
		{ input: stream, maxBuffer: 64 * 1024 * 1024 }
	);
	if (res.error) throw res.error;
	expect(res.status).toBe(0);
	expect(res.stderr.toString('utf8').trim()).toBe('');
	const raw = new Uint8Array(res.stdout);
	const lumaBytes = width * height;
	const chromaBytes = lumaBytes >> 2;
	const frameBytes = lumaBytes + chromaBytes * 2;
	expect(raw.length % frameBytes).toBe(0);
	const count = raw.length / frameBytes;
	const frames: YuvFrame[] = [];
	for (let i = 0; i < count; i++) {
		const base = i * frameBytes;
		frames.push({
			width,
			height,
			y: raw.subarray(base, base + lumaBytes),
			u: raw.subarray(base + lumaBytes, base + lumaBytes + chromaBytes),
			v: raw.subarray(base + lumaBytes + chromaBytes, base + frameBytes)
		});
	}
	return frames;
}

/** Exact per-pixel BT.709 limited-range reference grade (+ optional blended patches). */
function referenceGrade(
	src: YuvFrame,
	effects: readonly ToneEffect[],
	patches: readonly PicturePatch[] = []
): YuvFrame {
	const evaluate = compileYuvEvaluator(effects)!;
	const { width, height } = src;
	const cw = width >> 1;
	const ch = height >> 1;
	const lumaBytes = width * height;
	const chromaBytes = cw * ch;
	const data = new Uint8Array(lumaBytes + chromaBytes * 2);
	const dstY = data.subarray(0, lumaBytes);
	const dstU = data.subarray(lumaBytes, lumaBytes + chromaBytes);
	const dstV = data.subarray(lumaBytes + chromaBytes);
	const out = new Float64Array(3);
	const clampY = (v: number) => Math.max(16, Math.min(235, Math.round(v)));
	const clampC = (v: number) => Math.max(16, Math.min(240, Math.round(v)));
	for (let cy = 0; cy < ch; cy++) {
		for (let cx = 0; cx < cw; cx++) {
			const cIdx = cy * cw + cx;
			const u = src.u[cIdx]!;
			const v = src.v[cIdx]!;
			let sumU = 0;
			let sumV = 0;
			for (let dy = 0; dy < 2; dy++) {
				for (let dx = 0; dx < 2; dx++) {
					const yIdx = (cy * 2 + dy) * width + (cx * 2 + dx);
					evaluate(src.y[yIdx]!, u, v, out);
					dstY[yIdx] = clampY(out[0]!);
					sumU += out[1]!;
					sumV += out[2]!;
				}
			}
			dstU[cIdx] = clampC(sumU * 0.25);
			dstV[cIdx] = clampC(sumV * 0.25);
		}
	}
	if (patches.length > 0) {
		const planar = { format: 'I420' as const, width, height, data };
		for (const patch of patches) blendPicturePatch(planar, patch);
	}
	return { width, height, y: dstY, u: dstU, v: dstV };
}

function psnr(a: Uint8Array, b: Uint8Array): number {
	let sse = 0;
	for (let i = 0; i < a.length; i++) {
		const diff = a[i]! - b[i]!;
		sse += diff * diff;
	}
	return sse === 0 ? Infinity : 10 * Math.log10((255 * 255 * a.length) / sse);
}

function colourSquare(x: number, y: number, r: number, g: number, b: number): PicturePatch {
	const pixels = new Uint8ClampedArray(24 * 24 * 4);
	for (let row = 0; row < 24; row++) {
		for (let col = 0; col < 24; col++) {
			const inside = row > 3 && row < 20 && col > 3 && col < 20;
			pixels.set(inside ? [r, g, b, 255] : [0, 0, 0, 128], (row * 24 + col) * 4);
		}
	}
	return createPicturePatch(pixels, { x, y, width: 24, height: 24 })!;
}

describe('colorGradeOf classification', () => {
	it('classifies monochrome, closed-loop colour grades, and unsupported effects', () => {
		expect(colorGradeOf([{ effectId: 'gpu-grayscale', params: { amount: 1 } }])?.mode).toBe(
			'monochrome'
		);
		const graded = colorGradeOf(GRADED_EFFECTS)!;
		expect(graded.mode).toBe('closed-loop');
		expect(graded.rgbMatrix).toBeDefined();
		expect(colorGradeOf(CURVE_EFFECTS)?.mode).toBe('closed-loop');
		expect(colorGradeOf([{ effectId: 'gpu-sepia', params: { amount: 0.8 } }])?.mode).toBe(
			'closed-loop'
		);
		expect(
			colorGradeOf([{ effectId: 'gpu-hue-shift', params: { shift: 0.25, span: 1, flow: 0 } }])?.mode
		).toBe('closed-loop');
		expect(
			colorGradeOf([{ effectId: 'gpu-hue-shift', params: { shift: 0.25, span: 1, flow: 1 } }])
		).toBeNull();
		expect(colorGradeOf([{ effectId: 'gpu-gaussian-blur', params: { radius: 8 } }])).toBeNull();
	});
});

describe('ColorTranscoder', () => {
	it('transcodes graded IPPP streams closed-loop with high PSNR and zero ffmpeg warnings', () => {
		const spec = colorGradeOf(GRADED_EFFECTS)!;
		expect(spec.mode).toBe('closed-loop');

		for (const fixture of ['reconstruct-high', 'reconstruct-main'] as const) {
			const { description, group } = load264(fixture);
			const joiner = new StreamJoiner([description]);
			const transcoder = new ColorTranscoder(joiner, 0, spec);
			try {
				const out = transcoder.splice(
					group.map((packet) => ({ packet, grayscale: false, patches: [] })),
					createJoinState()
				);
				expect(out).toHaveLength(group.length);
				const srcFrames = ffmpegDecode(description, group);
				const outFrames = ffmpegDecode(joiner.description, out);
				expect(outFrames).toHaveLength(srcFrames.length);
				for (let i = 0; i < srcFrames.length; i++) {
					const ref = referenceGrade(srcFrames[i]!, GRADED_EFFECTS);
					expect(psnr(outFrames[i]!.y, ref.y), `${fixture} Y f${i}`).toBeGreaterThan(34);
					expect(psnr(outFrames[i]!.u, ref.u), `${fixture} U f${i}`).toBeGreaterThan(35);
					expect(psnr(outFrames[i]!.v, ref.v), `${fixture} V f${i}`).toBeGreaterThan(35);
				}
			} finally {
				transcoder.release();
			}
		}
	});

	it('handles strong exposure clipping cleanly closed-loop', () => {
		const extreme: readonly ToneEffect[] = [
			{ effectId: 'gpu-exposure', params: { exposure: 1.8 } }
		];
		const spec = colorGradeOf(extreme)!;
		const { description, group } = load264('reconstruct-high');
		const joiner = new StreamJoiner([description]);
		const transcoder = new ColorTranscoder(joiner, 0, spec);
		try {
			const out = transcoder.splice(
				group.map((packet) => ({ packet, grayscale: false, patches: [] })),
				createJoinState()
			);
			const srcFrames = ffmpegDecode(description, group);
			const outFrames = ffmpegDecode(joiner.description, out);
			expect(outFrames).toHaveLength(srcFrames.length);
			for (let i = 0; i < srcFrames.length; i++) {
				const ref = referenceGrade(srcFrames[i]!, extreme);
				expect(psnr(outFrames[i]!.y, ref.y), `extreme Y f${i}`).toBeGreaterThan(33);
				expect(psnr(outFrames[i]!.u, ref.u), `extreme U f${i}`).toBeGreaterThan(33);
				expect(psnr(outFrames[i]!.v, ref.v), `extreme V f${i}`).toBeGreaterThan(33);
			}
		} finally {
			transcoder.release();
		}
	});

	it('transcodes non-affine curves and graded clips with overlay patches closed-loop', () => {
		const { description, group } = load264('reconstruct-high');
		const curveSpec = colorGradeOf(CURVE_EFFECTS)!;
		expect(curveSpec.mode).toBe('closed-loop');
		const joiner = new StreamJoiner([description]);
		const transcoder = new ColorTranscoder(joiner, 0, curveSpec);
		const patch = colourSquare(16, 16, 230, 80, 40);
		try {
			const out = transcoder.splice(
				group.map((packet) => ({ packet, grayscale: false, patches: [patch] })),
				createJoinState()
			);
			const srcFrames = ffmpegDecode(description, group);
			const outFrames = ffmpegDecode(joiner.description, out);
			expect(outFrames).toHaveLength(srcFrames.length);
			for (let i = 0; i < srcFrames.length; i++) {
				const ref = referenceGrade(srcFrames[i]!, CURVE_EFFECTS, [patch]);
				expect(psnr(outFrames[i]!.y, ref.y), `curve+patch Y f${i}`).toBeGreaterThan(34);
				expect(psnr(outFrames[i]!.u, ref.u), `curve+patch U f${i}`).toBeGreaterThan(35);
				expect(psnr(outFrames[i]!.v, ref.v), `curve+patch V f${i}`).toBeGreaterThan(35);
			}
		} finally {
			transcoder.release();
		}
	});
});
