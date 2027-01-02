import { expect, it } from 'vitest';
import {
	BufferSource,
	BufferTarget,
	CustomVideoDecoder,
	EncodedPacket,
	EncodedVideoPacketSource,
	Input,
	MATROSKA,
	MkvOutputFormat,
	Output,
	registerDecoder,
	VideoSample,
	VideoSampleSink
} from 'mediabunny';

const SIDE = 16;
const PICTURES = 24;
const made: VideoSample[] = [];
const closed = new Set<VideoSample>();
let failAt = Infinity;
let finished = Promise.withResolvers<void>();

/** Hands out real pictures, keeps going after an error like a phone's decoder can, and counts what is closed. */
class CountingDecoder extends CustomVideoDecoder {
	#decoded = 0;
	static override supports() {
		return true;
	}
	init() {}
	async decode(packet: EncodedPacket) {
		await new Promise((resolve) => setTimeout(resolve));
		this.#decoded += 1;
		if (this.#decoded === failAt) this.onError(new Error('The decoder gave up'));
		const sample = new VideoSample(new Uint8Array(SIDE * SIDE * 4), {
			format: 'RGBA',
			codedWidth: SIDE,
			codedHeight: SIDE,
			timestamp: packet.timestamp,
			duration: packet.duration
		});
		made.push(sample);
		const close = sample.close.bind(sample);
		sample.close = () => {
			closed.add(sample);
			close();
		};
		this.onSample(sample);
	}
	flush() {}
	close() {
		finished.resolve();
	}
}
registerDecoder(CountingDecoder);

async function video() {
	const target = new BufferTarget();
	const output = new Output({ format: new MkvOutputFormat(), target });
	const source = new EncodedVideoPacketSource('vp8');
	output.addVideoTrack(source);
	await output.start();
	for (let index = 0; index < PICTURES; index += 1) {
		// The first bit of a VP8 picture says whether it stands alone.
		const key = index === 0;
		await source.add(
			new EncodedPacket(
				new Uint8Array([key ? 0 : 1, 0, 0]),
				key ? 'key' : 'delta',
				index / 10,
				0.1
			),
			{ decoderConfig: { codec: 'vp8', codedWidth: SIDE, codedHeight: SIDE } }
		);
	}
	await output.finalize();
	const input = new Input({ source: new BufferSource(target.buffer!), formats: [MATROSKA] });
	const track = await input.getPrimaryVideoTrack();
	made.length = 0;
	closed.clear();
	finished = Promise.withResolvers<void>();
	return { input, sink: new VideoSampleSink(track!) };
}

it('closes every picture when the decoder fails half way', async () => {
	const { sink } = await video();
	failAt = 3;
	await expect(async () => {
		for await (const sample of sink.samples()) sample.close();
	}).rejects.toThrow('The decoder gave up');
	await finished.promise;
	expect(made.length).toBeGreaterThan(2);
	expect(made.filter((sample) => !closed.has(sample))).toHaveLength(0);
});

it('closes every picture when the file is put away during a conversion', async () => {
	const { input, sink } = await video();
	failAt = Infinity;
	await expect(async () => {
		for await (const sample of sink.samples()) {
			sample.close();
			input.dispose();
		}
	}).rejects.toThrow();
	await finished.promise;
	expect(made.length).toBeGreaterThan(0);
	expect(made.filter((sample) => !closed.has(sample))).toHaveLength(0);
});
