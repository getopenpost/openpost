import { AudioSampleSink, type InputAudioTrack } from 'mediabunny';

/**
 * Decodes a range in source order as equal blocks, the last one shorter, so
 * memory stays bounded for recordings of any length. The first sample is
 * exactly at `start` and gaps between timestamps are silence.
 */
export async function* audioBlocks(
	track: InputAudioTrack,
	{ start, end }: { start: number; end: number },
	blockLength: (sampleRate: number) => number
): AsyncGenerator<{ channels: Float32Array[]; sampleRate: number }> {
	let sampleRate = 0;
	let block: Float32Array[] = [];
	let filled = 0;
	let consumed = 0;
	const take = () => {
		const channels = block.map((channel) => channel.subarray(0, filled));
		consumed += filled;
		block = block.map((channel) => new Float32Array(channel.length));
		filled = 0;
		return { channels, sampleRate };
	};
	for await (const sample of new AudioSampleSink(track).samples(start, end)) {
		try {
			if (sampleRate === 0) {
				sampleRate = sample.sampleRate;
				const length = blockLength(sampleRate);
				block = Array.from({ length: sample.numberOfChannels }, () => new Float32Array(length));
			} else if (sample.sampleRate !== sampleRate)
				throw new Error('Audio sample rate changes inside this source');
			const planes = block.map((_, planeIndex) => {
				const plane = new Float32Array(sample.numberOfFrames);
				if (planeIndex < sample.numberOfChannels)
					sample.copyTo(plane, { format: 'f32-planar', planeIndex });
				return plane;
			});
			const target = Math.round((sample.timestamp - start) * sampleRate);
			let from = Math.max(0, consumed + filled - target);
			// Rounding moves a sample by one position at most; larger jumps are gaps.
			let gap = Math.max(0, target - consumed - filled);
			if (gap <= 1) gap = 0;
			if (from <= 1) from = 0;
			const limit = Math.min(
				sample.numberOfFrames,
				Math.round((end - start) * sampleRate) - target
			);
			while (gap > 0) {
				const step = Math.min(gap, block[0]!.length - filled);
				filled += step;
				gap -= step;
				if (filled === block[0]!.length) yield take();
			}
			while (from < limit) {
				const step = Math.min(limit - from, block[0]!.length - filled);
				for (const [index, plane] of planes.entries())
					block[index]!.set(plane.subarray(from, from + step), filled);
				filled += step;
				from += step;
				if (filled === block[0]!.length) yield take();
			}
		} finally {
			sample.close();
		}
	}
	if (filled > 0) yield take();
}
