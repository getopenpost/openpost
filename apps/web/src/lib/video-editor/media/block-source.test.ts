import { describe, expect, it, vi } from 'vitest';
import {
	ALL_FORMATS,
	BufferTarget,
	EncodedAudioPacketSource,
	EncodedPacket,
	EncodedPacketSink,
	Input,
	Mp4OutputFormat,
	Output
} from 'mediabunny';
import { blockSource } from './block-source';

/** A sound file of about 5 MB whose packets are told apart by their bytes. */
async function numberedPackets(count: number, size: number): Promise<ArrayBuffer> {
	const target = new BufferTarget();
	const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target });
	const source = new EncodedAudioPacketSource('opus');
	output.addAudioTrack(source);
	await output.start();
	for (let index = 0; index < count; index++) {
		const data = new Uint8Array(size + index).fill(index % 251);
		await source.add(new EncodedPacket(data, 'key', index * 0.02, 0.02), {
			decoderConfig: { codec: 'opus', numberOfChannels: 2, sampleRate: 48_000 }
		});
	}
	await output.finalize();
	return target.buffer!;
}

describe('blockSource', () => {
	it('gives every packet its own bytes from a few large reads', async () => {
		const blob = new Blob([await numberedPackets(300, 17_000)]);
		const slice = vi.spyOn(blob, 'slice');
		const input = new Input({ source: blockSource(blob), formats: ALL_FORMATS });
		const sink = new EncodedPacketSink((await input.getPrimaryAudioTrack())!);
		let index = 0;
		for await (const packet of sink.packets()) {
			expect(packet.byteLength).toBe(17_000 + index);
			expect(packet.data.every((value) => value === index % 251)).toBe(true);
			index++;
		}
		input.dispose();
		expect(index).toBe(300);
		expect(slice.mock.calls.length).toBeLessThanOrEqual(Math.ceil(blob.size / (1024 * 1024)) + 1);
	});
});
