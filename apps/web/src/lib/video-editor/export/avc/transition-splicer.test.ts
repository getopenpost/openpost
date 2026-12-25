import { spawnSync } from 'node:child_process';
import { ALL_FORMATS, BlobSource, Input } from 'mediabunny';
import { describe, expect, it } from 'vitest';
import { packetNals } from './bits.ts';
import { parseAvcC } from './parameter-sets.ts';
import { createJoinState, StreamJoiner } from './stream-joiner.ts';
import { toneMapOf } from './tone-map.ts';
import { spliceFadeTransition } from './transition-splicer.ts';

function encodeMp4(expr: string, frames = 30): Uint8Array<ArrayBuffer> {
	const duration = (frames / 30).toFixed(4);
	const res = spawnSync(
		'ffmpeg',
		[
			'-v',
			'error',
			'-f',
			'lavfi',
			'-i',
			`nullsrc=s=160x128:r=30:d=${duration},${expr}`,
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
			'0',
			'-x264-params',
			`ref=1:keyint=${frames * 2}:min-keyint=${frames * 2}:scenecut=0:weightp=0`,
			'-f',
			'mp4',
			'-movflags',
			'frag_keyframe+empty_moov',
			'pipe:1'
		],
		{ maxBuffer: 16 * 1024 * 1024 }
	);
	if (res.error || res.status !== 0) {
		throw new Error(`ffmpeg mp4 encode failed: ${res.stderr?.toString('utf8') ?? res.error}`);
	}
	const bytes = new Uint8Array(res.stdout.byteLength);
	bytes.set(res.stdout);
	return bytes;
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

function decodeH264(
	description: Uint8Array,
	packets: readonly Uint8Array[],
	width: number,
	height: number
): Array<{ y: Uint8Array; u: Uint8Array; v: Uint8Array }> {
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
	const yBytes = width * height;
	const cBytes = yBytes >> 2;
	const fb = yBytes + cBytes * 2;
	expect(raw.length % fb).toBe(0);
	const frames: Array<{ y: Uint8Array; u: Uint8Array; v: Uint8Array }> = [];
	for (let i = 0; i < raw.length / fb; i++) {
		const base = i * fb;
		frames.push({
			y: raw.subarray(base, base + yBytes),
			u: raw.subarray(base + yBytes, base + yBytes + cBytes),
			v: raw.subarray(base + yBytes + cBytes, base + fb)
		});
	}
	return frames;
}

describe('transition-splicer', () => {
	it('splices a crossfade (with monochrome tone) and clip fade-out cleanly with zero ffmpeg warnings', async () => {
		const mp4A = encodeMp4("geq=lum='60+40*X/W':cb='104':cr='144'", 24);
		const mp4B = encodeMp4("geq=lum='160+30*Y/H':cb='152':cr='108'", 24);
		const inputA = new Input({ formats: ALL_FORMATS, source: new BlobSource(new Blob([mp4A])) });
		const inputB = new Input({ formats: ALL_FORMATS, source: new BlobSource(new Blob([mp4B])) });
		try {
			const trackA = (await inputA.getPrimaryVideoTrack())!;
			const trackB = (await inputB.getPrimaryVideoTrack())!;
			const rawDescA = (await trackA.getDecoderConfig())!.description!;
			const rawDescB = (await trackB.getDecoderConfig())!.description!;
			const descA = ArrayBuffer.isView(rawDescA)
				? new Uint8Array(rawDescA.buffer, rawDescA.byteOffset, rawDescA.byteLength)
				: new Uint8Array(rawDescA);
			const descB = ArrayBuffer.isView(rawDescB)
				? new Uint8Array(rawDescB.buffer, rawDescB.byteOffset, rawDescB.byteLength)
				: new Uint8Array(rawDescB);
			const joiner = new StreamJoiner([descA, descB]);
			const mono = toneMapOf([{ effectId: 'gpu-grayscale', params: { amount: 1 } }])!;
			const tracks = new Map([
				['a', trackA],
				['b', trackB]
			]);
			const count = 10;
			const times = Array.from({ length: count }, (_, i) => (i + 4) / 30);
			const progress = Array.from({ length: count }, (_, i) => (i + 1) / (count + 1));

			let reported = 0;
			const crossfadePkts = await spliceFadeTransition(
				joiner,
				async (id) => tracks.get(id) ?? null,
				{
					kind: 'crossfade',
					outgoing: { mediaId: 'a', input: 0, keyStart: 0, sourceTimes: times, tone: mono },
					incoming: { mediaId: 'b', input: 1, keyStart: 0, sourceTimes: times },
					values: progress
				},
				0,
				30,
				createJoinState(0),
				() => {
					reported++;
				}
			);
			expect(reported).toBe(count);
			expect(crossfadePkts).toHaveLength(count);
			expect(crossfadePkts[0]!.type).toBe('key');

			const decodedCross = decodeH264(
				joiner.description,
				crossfadePkts.map((p) => p.data),
				160,
				128
			);
			expect(decodedCross).toHaveLength(count);
			const meanY = (y: Uint8Array) => y.reduce((s, v) => s + v, 0) / y.length;
			expect(meanY(decodedCross[0]!.y)).toBeLessThan(meanY(decodedCross[count >> 1]!.y));
			expect(meanY(decodedCross[count >> 1]!.y)).toBeLessThan(meanY(decodedCross[count - 1]!.y));

			const fadeOutValues = Array.from({ length: count }, (_, i) => 1 - i / (count - 1));
			const fadeOutPkts = await spliceFadeTransition(
				joiner,
				async (id) => tracks.get(id) ?? null,
				{
					kind: 'clip-fade',
					outgoing: { mediaId: 'b', input: 1, keyStart: 0, sourceTimes: times },
					values: fadeOutValues
				},
				0,
				30,
				createJoinState(1),
				() => {}
			);
			const decodedFade = decodeH264(
				joiner.description,
				fadeOutPkts.map((p) => p.data),
				160,
				128
			);
			expect(decodedFade).toHaveLength(count);
			expect(meanY(decodedFade[0]!.y)).toBeGreaterThan(150);
			expect(meanY(decodedFade[count - 1]!.y)).toBeLessThan(20);
		} finally {
			inputA.dispose();
			inputB.dispose();
		}
	}, 30_000);
});
