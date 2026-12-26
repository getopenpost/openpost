import { describe, expect, it } from 'vitest';
import bUrl from '../fixtures/avc-smart-head-b.264?url';
import pUrl from '../fixtures/avc-smart-head-p.264?url';
import refsUrl from '../fixtures/avc-smart-head-refs.264?url';
import { annexBNals, joinNals, nalType } from './bits.ts';
import { GopSplicer } from './gop-splicer.ts';
import { buildAvcC, parseAvcC } from './parameter-sets.ts';
import { rewriteSmartHeadGroup, type CodedPacket } from './smart-head.ts';
import { createJoinState, StreamJoiner, StreamJoinError } from './stream-joiner.ts';

// A moving gradient at 160x128 and 30 fps from x264, one keyframe, `b-adapt=0:b-pyramid=none`.
// `p` has 24 pictures and one reference, `refs` has 20 and four references. `b` has 46 with two
// B-frames between its P-frames: picture order counts reach 90 and wrap at 64.
const FPS = 30;

interface Stream {
	description: Uint8Array;
	packets: CodedPacket[];
}

/** The first `frames` pictures of a stored stream, in decoding order with their display times. */
async function load(url: string, bframes = 0, frames = Infinity): Promise<Stream> {
	const nals = [...annexBNals(new Uint8Array(await (await fetch(url)).arrayBuffer()))];
	const slices = nals.filter((nal) => nalType(nal) === 1 || nalType(nal) === 5).slice(0, frames);
	const step = bframes + 1;
	return {
		description: buildAvcC(
			nals.find((nal) => nalType(nal) === 7)!,
			nals.filter((nal) => nalType(nal) === 8)
		),
		packets: slices.map((nal, index) => {
			// Every P-frame comes before the B-frames it closes: 0, 3, 1, 2, 6, 4, 5, ...
			const group = Math.floor((index - 1) / step) * step;
			const place = (index - 1) % step;
			const shown = index === 0 ? 0 : group + (place === 0 ? step : place);
			return { data: joinNals([nal]), timestamp: shown / FPS };
		})
	};
}

/** Y, U and V of every picture as the browser's own decoder shows them, in display order. */
async function decode(
	description: Uint8Array,
	packets: readonly CodedPacket[]
): Promise<Uint8Array[][]> {
	const { sps } = parseAvcC(description);
	const width = sps[0]!.mbWidth * 16;
	const height = sps[0]!.mbHeight * 16;
	const frames: VideoFrame[] = [];
	let failure: DOMException | null = null;
	const decoder = new VideoDecoder({
		output: (frame) => frames.push(frame),
		error: (error) => (failure = error)
	});
	const hex = [...description.subarray(1, 4)].map((byte) => byte.toString(16).padStart(2, '0'));
	decoder.configure({
		codec: `avc1.${hex.join('')}`,
		description: description.slice(),
		hardwareAcceleration: 'prefer-software'
	});
	for (const [index, { data, timestamp }] of packets.entries()) {
		decoder.decode(
			new EncodedVideoChunk({
				type: index === 0 ? 'key' : 'delta',
				timestamp: Math.round(timestamp * 1e6),
				data: data.slice()
			})
		);
	}
	await decoder.flush();
	expect(failure).toBeNull();
	decoder.close();
	const pictures: Uint8Array[][] = [];
	for (const frame of frames) {
		expect(frame.format).toBe('I420');
		const luma = width * height;
		const bytes = new Uint8Array(luma * 1.5);
		await frame.copyTo(bytes, {
			rect: { x: 0, y: 0, width, height },
			layout: [
				{ offset: 0, stride: width },
				{ offset: luma, stride: width / 2 },
				{ offset: luma * 1.25, stride: width / 2 }
			]
		});
		frame.close();
		pictures.push([
			bytes.subarray(0, luma),
			bytes.subarray(luma, luma * 1.25),
			bytes.subarray(luma * 1.25)
		]);
	}
	return pictures;
}

function psnr(a: Uint8Array, b: Uint8Array): number {
	const error = a.reduce((sum, value, index) => sum + (value - b[index]!) ** 2, 0) / a.length;
	return error === 0 ? Infinity : 10 * Math.log10((255 * 255) / error);
}

/** Cut before display frame `cut` and compare every picture that is left with the source. */
async function expectCleanCut({ description, packets }: Stream, cut: number): Promise<void> {
	const joiner = new StreamJoiner([description]);
	const head = rewriteSmartHeadGroup(joiner, 0, packets, cut / FPS);
	const splicer = new GopSplicer(joiner, 0);
	try {
		const coded = splicer.splice(
			head.map(({ data }) => ({ packet: data, grayscale: false, patches: [] })),
			createJoinState()
		);
		const source = await decode(description, packets);
		const output = await decode(
			joiner.description,
			coded.map((data, index) => ({ data, timestamp: head[index]!.timestamp }))
		);
		expect(source).toHaveLength(packets.length);
		expect(output).toHaveLength(packets.length - cut);
		for (const [index, [y, u, v]] of output.entries()) {
			const [wantedY, wantedU, wantedV] = source[cut + index]!;
			expect(psnr(y!, wantedY!), `Y of picture ${index}`).toBeGreaterThan(36);
			expect(psnr(u!, wantedU!), `U of picture ${index}`).toBeGreaterThan(38);
			expect(psnr(v!, wantedV!), `V of picture ${index}`).toBeGreaterThan(38);
		}
	} finally {
		splicer.release();
	}
}

describe('smart-head', () => {
	it('starts a clean stream in the middle of a group of P-frames', async () => {
		await expectCleanCut(await load(pUrl), 10);
	});

	it('starts at a P-frame of a B-frame stream, skipping all B ancestors', async () => {
		await expectCleanCut(await load(bUrl, 2, 25), 9);
	});

	it('follows picture order counts that wrap across B-frames nothing refers to', async () => {
		await expectCleanCut(await load(bUrl, 2), 6);
	});

	it('refuses a cut when later pictures refer to dropped ones', async () => {
		const { description, packets } = await load(refsUrl);
		const joiner = new StreamJoiner([description]);
		expect(() => rewriteSmartHeadGroup(joiner, 0, packets, 10 / FPS)).toThrow(StreamJoinError);
	});
});
