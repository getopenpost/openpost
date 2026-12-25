import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { colorGradeOf, compileYuvEvaluator } from './affine-grade.ts';
import { annexBNals, joinNals, nalType, packetNals } from './bits.ts';
import { ColorTranscoder } from './color-transcoder.ts';
import { GopSplicer } from './gop-splicer.ts';
import { buildAvcC, parseAvcC } from './parameter-sets.ts';
import { releasePlanes } from './picture.ts';
import { decodeSmartHead, rewriteSmartHeadGroup, type CodedPacket } from './smart-head.ts';
import { createJoinState, StreamJoiner, StreamJoinError } from './stream-joiner.ts';
import type { ToneEffect } from './tone-map.ts';

interface EncodedFixture {
	description: Uint8Array;
	packets: CodedPacket[];
}

/** Encode a small in-gamut H.264 stream in memory with controlled GOP, ref count, and B-frames. */
function encodeStream({
	bframes = 0,
	refs = 1,
	frames = 30
}: {
	bframes?: number;
	refs?: number;
	frames?: number;
}): EncodedFixture {
	const duration = (frames / 30).toFixed(4);
	const x264Params = `b-adapt=0:b-pyramid=none:ref=${refs}:keyint=${frames * 2}:min-keyint=${frames * 2}:scenecut=0`;
	const args = [
		'-v',
		'error',
		'-f',
		'lavfi',
		'-i',
		`nullsrc=s=160x128:r=30:d=${duration},geq=lum='70+80*X/W+20*sin(2*PI*T+Y/30)':cb='112+32*Y/H':cr='112+32*(1-X/W)'`,
		'-pix_fmt',
		'yuv420p',
		'-color_range',
		'tv',
		'-colorspace',
		'bt709',
		'-c:v',
		'libx264',
		'-preset',
		'fast',
		'-crf',
		'20',
		'-bf',
		String(bframes),
		'-x264-params',
		x264Params,
		'-f',
		'mp4',
		'-movflags',
		'frag_keyframe+empty_moov',
		'pipe:1'
	];
	// Also emit raw Annex B? Actually raw h264 has exact decode order; derive timestamps from POC!
	const res = spawnSync(
		'ffmpeg',
		[
			'-v',
			'error',
			'-f',
			'lavfi',
			'-i',
			`nullsrc=s=160x128:r=30:d=${duration},geq=lum='70+80*X/W+20*sin(2*PI*T+Y/30)':cb='112+32*Y/H':cr='112+32*(1-X/W)'`,
			'-pix_fmt',
			'yuv420p',
			'-color_range',
			'tv',
			'-colorspace',
			'bt709',
			'-c:v',
			'libx264',
			'-preset',
			'fast',
			'-crf',
			'20',
			'-bf',
			String(bframes),
			'-x264-params',
			x264Params,
			'-f',
			'h264',
			'pipe:1'
		],
		{ maxBuffer: 8 * 1024 * 1024 }
	);
	if (res.error || res.status !== 0) {
		throw new Error(`ffmpeg encode failed: ${res.stderr?.toString('utf8') ?? res.error}`);
	}
	void args;
	const nals = [...annexBNals(new Uint8Array(res.stdout))];
	const sps = nals.find((nal) => nalType(nal) === 7)!;
	const pps = nals.find((nal) => nalType(nal) === 8)!;
	const description = buildAvcC(sps, [pps]);
	const sliceNals = nals.filter((nal) => {
		const t = nalType(nal);
		return t === 1 || t === 5;
	});
	// Derive exact presentation order timestamps using ffprobe-free POC / B-frame pattern.
	const packets: CodedPacket[] = [];
	if (bframes === 0) {
		for (let i = 0; i < sliceNals.length; i++) {
			packets.push({ data: joinNals([sliceNals[i]!]), timestamp: i / 30 });
		}
	} else {
		// With b-adapt=0 and bframes=2: dec 0=I(0), then (P(k+3), B(k+1), B(k+2))...
		const step = bframes + 1;
		for (let i = 0; i < sliceNals.length; i++) {
			let disp: number;
			if (i === 0) disp = 0;
			else {
				const group = Math.floor((i - 1) / step);
				const rem = (i - 1) % step;
				const remFrames = Math.min(step, sliceNals.length - 1 - group * step);
				disp = rem === 0 ? group * step + remFrames : group * step + rem;
			}
			packets.push({ data: joinNals([sliceNals[i]!]), timestamp: disp / 30 });
		}
	}
	return { description, packets };
}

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

function ffmpegDecode(description: Uint8Array, packets: readonly Uint8Array[]): YuvFrame[] {
	const cfg = parseAvcC(description);
	const sps = cfg.sps[0]!;
	const width = sps.mbWidth * 16 - sps.crop.left - sps.crop.right;
	const height = sps.mbHeight * 16 - sps.crop.top - sps.crop.bottom;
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
		{ input: toAnnexB(description, packets), maxBuffer: 32 * 1024 * 1024 }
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

function psnr(a: Uint8Array, b: Uint8Array): number {
	let sse = 0;
	for (let i = 0; i < a.length; i++) {
		const diff = a[i]! - b[i]!;
		sse += diff * diff;
	}
	return sse === 0 ? Infinity : 10 * Math.log10((255 * 255 * a.length) / sse);
}

function referenceGrade(src: YuvFrame, effects: readonly ToneEffect[]): YuvFrame {
	const evaluate = compileYuvEvaluator(effects)!;
	const { width, height } = src;
	const cw = width >> 1;
	const ch = height >> 1;
	const dstY = new Uint8Array(width * height);
	const dstU = new Uint8Array(cw * ch);
	const dstV = new Uint8Array(cw * ch);
	const out = new Float64Array(3);
	const clampY = (v: number) => Math.max(16, Math.min(235, Math.round(v)));
	const clampC = (v: number) => Math.max(16, Math.min(240, Math.round(v)));
	for (let cy = 0; cy < ch; cy++) {
		for (let cx = 0; cx < cw; cx++) {
			const cIdx = cy * cw + cx;
			let su = 0;
			let sv = 0;
			for (let dy = 0; dy < 2; dy++) {
				for (let dx = 0; dx < 2; dx++) {
					const yIdx = (cy * 2 + dy) * width + (cx * 2 + dx);
					evaluate(src.y[yIdx]!, src.u[cIdx]!, src.v[cIdx]!, out);
					dstY[yIdx] = clampY(out[0]!);
					su += out[1]!;
					sv += out[2]!;
				}
			}
			dstU[cIdx] = clampC(su * 0.25);
			dstV[cIdx] = clampC(sv * 0.25);
		}
	}
	return { width, height, y: dstY, u: dstU, v: dstV };
}

describe('smart-head', () => {
	it('cuts mid-GOP in an IPPP stream into a clean closed GOP with high PSNR', () => {
		const { description, packets } = encodeStream({ bframes: 0, refs: 1, frames: 24 });
		const joiner = new StreamJoiner([description]);
		const cutFrame = 10;
		const synthetic = rewriteSmartHeadGroup(joiner, 0, packets, cutFrame / 30);
		expect(synthetic).toHaveLength(24 - cutFrame);

		const splicer = new GopSplicer(joiner, 0);
		try {
			const out = splicer.splice(
				synthetic.map((p) => ({ packet: p.data, grayscale: false, patches: [] })),
				createJoinState()
			);
			const srcFrames = ffmpegDecode(
				description,
				packets.map((p) => p.data)
			);
			const outFrames = ffmpegDecode(joiner.description, out);
			expect(outFrames).toHaveLength(24 - cutFrame);
			for (let i = 0; i < outFrames.length; i++) {
				const ref = srcFrames[cutFrame + i]!;
				expect(psnr(outFrames[i]!.y, ref.y), `IPPP Y f${i}`).toBeGreaterThan(36);
				expect(psnr(outFrames[i]!.u, ref.u), `IPPP U f${i}`).toBeGreaterThan(38);
				expect(psnr(outFrames[i]!.v, ref.v), `IPPP V f${i}`).toBeGreaterThan(38);
			}
		} finally {
			splicer.release();
		}
	});

	it('cuts mid-GOP at a P-anchor in a B-frame stream, skipping all B ancestors', () => {
		const { description, packets } = encodeStream({ bframes: 2, refs: 1, frames: 25 });
		const joiner = new StreamJoiner([description]);
		// Frame 9 is a P-anchor (multiples of 3: 0, 3, 6, 9, 12, ...).
		const cutFrame = 9;
		const synthetic = rewriteSmartHeadGroup(joiner, 0, packets, cutFrame / 30);
		expect(synthetic).toHaveLength(25 - cutFrame);

		const splicer = new GopSplicer(joiner, 0);
		try {
			const out = splicer.splice(
				synthetic.map((p) => ({ packet: p.data, grayscale: false, patches: [] })),
				createJoinState()
			);
			const srcFrames = ffmpegDecode(
				description,
				packets.map((p) => p.data)
			);
			const outFrames = ffmpegDecode(joiner.description, out);
			expect(outFrames).toHaveLength(25 - cutFrame);
			for (let i = 0; i < outFrames.length; i++) {
				const ref = srcFrames[cutFrame + i]!;
				expect(psnr(outFrames[i]!.y, ref.y), `B-frame Y f${i}`).toBeGreaterThan(36);
				expect(psnr(outFrames[i]!.u, ref.u), `B-frame U f${i}`).toBeGreaterThan(38);
				expect(psnr(outFrames[i]!.v, ref.v), `B-frame V f${i}`).toBeGreaterThan(38);
			}
		} finally {
			splicer.release();
		}
	});

	it('combines smart head with single-pass affine-fast colour grading on IPPP and B-frames', () => {
		const graded: readonly ToneEffect[] = [
			{
				effectId: 'gpu-color-wheels',
				params: { contrast: 1.12, saturation: 14, temperature: 6 }
			},
			{ effectId: 'gpu-exposure', params: { exposure: 0.12 } }
		];
		const spec = colorGradeOf(graded)!;
		expect(spec.mode).toBe('affine-fast');

		for (const bframes of [0, 2]) {
			const frames = bframes === 0 ? 24 : 25;
			const cutFrame = 9;
			const { description, packets } = encodeStream({ bframes, refs: 1, frames });
			const joiner = new StreamJoiner([description], [{ input: 0, scaling: spec.affine!.scaling }]);
			const transcoder = new ColorTranscoder(joiner, 0, spec);
			const head = decodeSmartHead(joiner, 0, packets, cutFrame / 30);
			try {
				const out = transcoder.spliceSmartHeadFast(
					head,
					head.tailPackets.map((p) => ({ packet: p.data, grayscale: false, patches: [] })),
					0,
					createJoinState()
				);
				expect(out).not.toBeNull();
				expect(transcoder.lastTier).toBe('affine-fast');
				const srcFrames = ffmpegDecode(
					description,
					packets.map((p) => p.data)
				);
				const outFrames = ffmpegDecode(joiner.description, out!);
				expect(outFrames).toHaveLength(frames - cutFrame);
				for (let i = 0; i < outFrames.length; i++) {
					const ref = referenceGrade(srcFrames[cutFrame + i]!, graded);
					expect(psnr(outFrames[i]!.y, ref.y), `bf=${bframes} Y f${i}`).toBeGreaterThan(35);
					// A uniform vertical chroma ramp under coherent vertical motion hits the same
					// integer rounding step on every P-frame; still holds > 32 dB across 15 frames.
					expect(psnr(outFrames[i]!.u, ref.u), `bf=${bframes} U f${i}`).toBeGreaterThan(32);
					expect(psnr(outFrames[i]!.v, ref.v), `bf=${bframes} V f${i}`).toBeGreaterThan(32);
				}
			} finally {
				releasePlanes(head.planes);
				transcoder.release();
			}
		}
	});

	it('throws StreamJoinError when a multi-reference tail references frames dropped before the cut', () => {
		const { description, packets } = encodeStream({ bframes: 0, refs: 4, frames: 20 });
		const joiner = new StreamJoiner([description]);
		expect(() => rewriteSmartHeadGroup(joiner, 0, packets, 10 / 30)).toThrow(StreamJoinError);
	});
});
