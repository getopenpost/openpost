import { describe, expect, it } from 'vitest';
import {
	ALL_FORMATS,
	AudioSampleSink,
	BlobSource,
	BufferTarget,
	Input,
	VideoSampleSink,
	type InputVideoTrack
} from 'mediabunny';
import h264AUrl from './fixtures/h264-bframes-a.mp4?url';
import h264BUrl from './fixtures/h264-bframes-b.mp4?url';
import vp9Url from './fixtures/vp9.webm?url';
import { copyPackets, PacketCopyError, type PacketCopyPart } from './packet-copy';
import { probeInstantSourceFile } from './instant-sources';
import type { ExportContainer } from './container-formats';

const FPS = 30;

async function fixture(url: string): Promise<Blob> {
	return (await fetch(url)).blob();
}

/** A small luminance thumbnail; bit-exact packets decode to identical thumbnails. */
async function signatures(
	track: InputVideoTrack
): Promise<{ timestamps: number[]; prints: number[][] }> {
	const canvas = new OffscreenCanvas(16, 9);
	const context = canvas.getContext('2d', { willReadFrequently: true })!;
	const timestamps: number[] = [];
	const prints: number[][] = [];
	for await (const sample of new VideoSampleSink(track).samples()) {
		try {
			timestamps.push(sample.timestamp);
			sample.draw(context, 0, 0, 16, 9);
			const pixels = context.getImageData(0, 0, 16, 9).data;
			const print: number[] = [];
			for (let index = 0; index < pixels.length; index += 4) print.push(pixels[index + 1]!);
			prints.push(print);
		} finally {
			sample.close();
		}
	}
	return { timestamps, prints };
}

function difference(left: number[], right: number[]): number {
	let total = 0;
	for (let index = 0; index < left.length; index++) total += Math.abs(left[index]! - right[index]!);
	return total / left.length;
}

async function decodeVideo(blob: Blob) {
	const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) });
	const track = (await input.getPrimaryVideoTrack())!;
	return { input, track, ...(await signatures(track)) };
}

async function exportParts(
	format: ExportContainer,
	sources: Record<string, Blob>,
	parts: PacketCopyPart[],
	audio: 'copy' | 'none' = 'copy'
): Promise<Blob> {
	const target = new BufferTarget();
	await copyPackets({
		format,
		target,
		sources: new Map(
			Object.entries(sources).map(([id, blob]) => [id, { open: async () => new BlobSource(blob) }])
		),
		parts,
		video: true,
		audio: { mode: audio },
		frameRate: FPS
	});
	return new Blob([target.buffer!]);
}

/** Every output frame decodes, frames are consecutive, and each equals its source frame. */
async function expectFramesMatch(
	output: Blob,
	sources: Record<string, Blob>,
	parts: PacketCopyPart[]
): Promise<void> {
	const decoded = await decodeVideo(output);
	const expectedFrames = parts.reduce(
		(total, part) => total + Math.round((part.sourceEnd - part.sourceStart) * FPS),
		0
	);
	try {
		expect(decoded.timestamps).toHaveLength(expectedFrames);
		decoded.timestamps.forEach((timestamp, index) => expect(timestamp).toBeCloseTo(index / FPS, 3));
		const sourcePrints = new Map<string, Awaited<ReturnType<typeof decodeVideo>>>();
		for (const [id, blob] of Object.entries(sources)) sourcePrints.set(id, await decodeVideo(blob));
		let outputIndex = 0;
		for (const part of parts) {
			const source = sourcePrints.get(part.sourceId)!;
			const firstSourceFrame = Math.round(part.sourceStart * FPS);
			const frames = Math.round((part.sourceEnd - part.sourceStart) * FPS);
			for (let frame = 0; frame < frames; frame++, outputIndex++) {
				expect(
					difference(decoded.prints[outputIndex]!, source.prints[firstSourceFrame + frame]!),
					`output frame ${outputIndex}`
				).toBeLessThan(0.5);
			}
		}
		for (const source of sourcePrints.values()) source.input.dispose();
	} finally {
		decoded.input.dispose();
	}
}

describe('packet copy', () => {
	it('joins keyframe cuts of an H.264 B-frame source and every frame decodes as the source', async () => {
		const a = await fixture(h264AUrl);
		const probe = await probeInstantSourceFile('a', new BlobSource(a));
		expect(probe.video?.closedCuts).not.toBeNull();
		// A clean out-point between keyframes, after 2.4 s.
		const midCut = probe.video!.closedCuts!.find((cut) => cut > 2.4)!;
		expect(probe.video!.keyframes).not.toContainEqual(expect.closeTo(midCut, 3));
		const parts: PacketCopyPart[] = [
			{ sourceId: 'a', sourceStart: 0, sourceEnd: 1, outputStart: 0 },
			{ sourceId: 'a', sourceStart: 2, sourceEnd: midCut, outputStart: 1 },
			{ sourceId: 'a', sourceStart: 3, sourceEnd: 4, outputStart: midCut - 1 }
		];
		const output = await exportParts('mp4', { a }, parts);
		await expectFramesMatch(output, { a }, parts);

		const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(output) });
		const audio = (await input.getPrimaryAudioTrack())!;
		expect(await audio.getCodec()).toBe('aac');
		let samples = 0;
		for await (const sample of new AudioSampleSink(audio).samples()) {
			samples += sample.numberOfFrames;
			sample.close();
		}
		const seconds = 1 + (midCut - 2) + 1;
		expect(samples / audio.sampleRate).toBeGreaterThan(seconds - 0.1);
		expect(samples / audio.sampleRate).toBeLessThan(seconds + 0.1);
		input.dispose();
	});

	it('joins two H.264 sources with identical encoder settings', async () => {
		const sources = { a: await fixture(h264AUrl), b: await fixture(h264BUrl) };
		const parts: PacketCopyPart[] = [
			{ sourceId: 'a', sourceStart: 0, sourceEnd: 1, outputStart: 0 },
			{ sourceId: 'b', sourceStart: 1, sourceEnd: 2, outputStart: 1 },
			{ sourceId: 'a', sourceStart: 3, sourceEnd: 4, outputStart: 2 }
		];
		await expectFramesMatch(await exportParts('mp4', sources, parts), sources, parts);
	});

	it('copies VP9 WebM cuts that end on any frame', async () => {
		const source = { v: await fixture(vp9Url) };
		const parts: PacketCopyPart[] = [
			{ sourceId: 'v', sourceStart: 1, sourceEnd: 1 + 17 / FPS, outputStart: 0 },
			{ sourceId: 'v', sourceStart: 3, sourceEnd: 3 + 11 / FPS, outputStart: 17 / FPS }
		];
		await expectFramesMatch(await exportParts('webm', source, parts), source, parts);
	});

	it('refuses an out-point inside a group of reordered frames instead of dropping frames', async () => {
		const a = await fixture(h264AUrl);
		const probe = await probeInstantSourceFile('a', new BlobSource(a));
		const open = [...Array(30).keys()]
			.map((frame) => 2 + frame / FPS)
			.find((time) => !probe.video!.closedCuts!.some((cut) => Math.abs(cut - time) < 0.001))!;
		await expect(
			exportParts('mp4', { a }, [
				{ sourceId: 'a', sourceStart: 2, sourceEnd: open, outputStart: 0 }
			])
		).rejects.toMatchObject({ code: 'out-point' });
	});

	it('refuses a start between keyframes and sources with different codecs', async () => {
		const a = await fixture(h264AUrl);
		const v = await fixture(vp9Url);
		await expect(
			exportParts('mp4', { a }, [{ sourceId: 'a', sourceStart: 0.5, sourceEnd: 1, outputStart: 0 }])
		).rejects.toBeInstanceOf(PacketCopyError);
		await expect(
			exportParts(
				'mkv',
				{ a, v },
				[
					{ sourceId: 'a', sourceStart: 0, sourceEnd: 1, outputStart: 0 },
					{ sourceId: 'v', sourceStart: 0, sourceEnd: 1, outputStart: 1 }
				],
				'none'
			)
		).rejects.toMatchObject({ code: 'codec' });
	});
});
