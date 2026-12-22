import { ALL_FORMATS, AudioSampleSink, BlobSource, Input, type InputAudioTrack } from 'mediabunny';
import { ensureAc3DecoderForCodec } from '@openpost/editor-shared/media';
import { SourceAudioAnalyzer, type SourceAudioAnalysis } from './source-audio';

export interface SourceAudioRequest {
	blob: Blob;
	startSeconds?: number;
	endSeconds?: number;
}

export type SourceAudioResponse =
	| { type: 'progress'; progress: number }
	| { type: 'result'; analysis: SourceAudioAnalysis }
	| { type: 'error'; message: string };

const BLOCK_SECONDS = 1;

function reply(message: SourceAudioResponse): void {
	self.postMessage(message);
}

/** Decodes the range in source order and hands over one-second blocks. Timestamp gaps are silence. */
async function analyze(track: InputAudioTrack, request: SourceAudioRequest) {
	await ensureAc3DecoderForCodec(track.codec);
	const duration = await track.computeDuration();
	const start = Math.min(request.startSeconds ?? 0, duration);
	const end = Math.min(request.endSeconds ?? duration, duration);
	if (end <= start) throw new Error('The range has no audio');
	let analyzer: SourceAudioAnalyzer | null = null;
	let sampleRate = track.sampleRate;
	let block: Float32Array[] = [];
	let filled = 0;
	let consumed = 0;
	let reported = 0;
	const flush = () => {
		if (!analyzer || filled === 0) return;
		analyzer.push(block.map((channel) => channel.subarray(0, filled)));
		consumed += filled;
		block = block.map((channel) => new Float32Array(channel.length));
		filled = 0;
		const progress = Math.floor((consumed / sampleRate / (end - start)) * 100);
		if (progress > reported) {
			reported = progress;
			reply({ type: 'progress', progress: Math.min(0.99, progress / 100) });
		}
	};
	for await (const sample of new AudioSampleSink(track).samples(start, end)) {
		try {
			if (!analyzer) {
				sampleRate = sample.sampleRate;
				analyzer = new SourceAudioAnalyzer(sampleRate, sample.numberOfChannels, { start, end });
				const length =
					Math.ceil((sampleRate * BLOCK_SECONDS) / analyzer.blockMultiple) * analyzer.blockMultiple;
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
				if (filled === block[0]!.length) flush();
			}
			while (from < limit) {
				const step = Math.min(limit - from, block[0]!.length - filled);
				for (const [index, plane] of planes.entries())
					block[index]!.set(plane.subarray(from, from + step), filled);
				filled += step;
				from += step;
				if (filled === block[0]!.length) flush();
			}
		} finally {
			sample.close();
		}
	}
	flush();
	if (!analyzer) throw new Error('The range has no audio');
	return analyzer.finish();
}

self.onmessage = async (event: MessageEvent<SourceAudioRequest>) => {
	const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(event.data.blob) });
	try {
		const track = await input.getPrimaryAudioTrack();
		if (!track) throw new Error('This source has no audio track');
		reply({ type: 'result', analysis: await analyze(track, event.data) });
	} catch (error) {
		reply({ type: 'error', message: error instanceof Error ? error.message : String(error) });
	} finally {
		input.dispose();
	}
};
