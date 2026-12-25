/** Loudness of one file every tenth of a second, per channel or channel 0. Decodes in order so memory stays small. */
import { ALL_FORMATS, AudioSampleSink, BlobSource, Input } from 'mediabunny';
import { ensureAc3DecoderForCodec } from '@openpost/editor-shared/media';
import type { AnalysisWorkerResponse } from '../media/analysis-worker-client';
import { LEVEL_STEP_SECONDS } from './auto-switch';

export interface MicrophoneLevelsRequest {
	blob: Blob;
	startSeconds: number;
	endSeconds: number;
	/** Channel index to measure (default 0), or 'all' to return one level array per channel. */
	channel?: number | 'all';
	/** When true, return [] if the container genuinely has no audio track instead of throwing. */
	allowMissingAudio?: boolean;
}

export type MicrophoneLevelsResult = number[][];

const SILENCE_DB = -120;

function reply(message: AnalysisWorkerResponse<MicrophoneLevelsResult>): void {
	self.postMessage(message);
}

async function measure({
	blob,
	startSeconds,
	endSeconds,
	channel = 0,
	allowMissingAudio = false
}: MicrophoneLevelsRequest): Promise<MicrophoneLevelsResult> {
	const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) });
	try {
		const track = await input.getPrimaryAudioTrack();
		if (!track) {
			if (allowMissingAudio) return [];
			throw new Error('This file has no sound');
		}
		await ensureAc3DecoderForCodec(track.codec);
		const steps = Math.max(1, Math.ceil((endSeconds - startSeconds) / LEVEL_STEP_SECONDS));
		const measureAll = channel === 'all';
		const requestedChannel = channel === 'all' ? 0 : Math.max(0, Math.floor(channel));

		let channelCount = 0;
		let powers: Float64Array[] = [];
		let counts: Uint32Array[] = [];
		let reported = 0;

		for await (const sample of new AudioSampleSink(track).samples(startSeconds, endSeconds)) {
			const availableChannels = Math.max(1, sample.numberOfChannels);
			if (channelCount === 0) {
				channelCount = measureAll ? availableChannels : 1;
				powers = Array.from({ length: channelCount }, () => new Float64Array(steps));
				counts = Array.from({ length: channelCount }, () => new Uint32Array(steps));
			}

			const plane = new Float32Array(sample.numberOfFrames);
			const durationSpan = Math.max(1e-6, endSeconds - startSeconds);

			if (measureAll) {
				const toRead = Math.min(channelCount, availableChannels);
				for (let ch = 0; ch < toRead; ch++) {
					sample.copyTo(plane, { format: 'f32-planar', planeIndex: ch });
					const power = powers[ch]!;
					const count = counts[ch]!;
					for (let index = 0; index < plane.length; index++) {
						const seconds = sample.timestamp + index / sample.sampleRate - startSeconds;
						const step = Math.floor(seconds / LEVEL_STEP_SECONDS);
						if (step < 0 || step >= steps) continue;
						power[step]! += plane[index]! ** 2;
						count[step]!++;
					}
				}
			} else {
				const planeIndex = Math.min(requestedChannel, availableChannels - 1);
				sample.copyTo(plane, { format: 'f32-planar', planeIndex });
				const power = powers[0]!;
				const count = counts[0]!;
				for (let index = 0; index < plane.length; index++) {
					const seconds = sample.timestamp + index / sample.sampleRate - startSeconds;
					const step = Math.floor(seconds / LEVEL_STEP_SECONDS);
					if (step < 0 || step >= steps) continue;
					power[step]! += plane[index]! ** 2;
					count[step]!++;
				}
			}

			const progress = (sample.timestamp - startSeconds) / durationSpan;
			sample.close();
			if (progress > reported + 0.01) {
				reported = progress;
				reply({ type: 'progress', progress: Math.min(0.99, progress) });
			}
		}

		const toDb = (power: Float64Array, count: Uint32Array) =>
			Array.from(power, (sum, step) =>
				sum > 0 && count[step]! > 0 ? 10 * Math.log10(sum / count[step]!) : SILENCE_DB
			);

		if (channelCount === 0) return [Array.from({ length: steps }, () => SILENCE_DB)];
		return powers.map((power, ch) => toDb(power, counts[ch]!));
	} finally {
		input.dispose();
	}
}

self.onmessage = async (event: MessageEvent<MicrophoneLevelsRequest>) => {
	try {
		reply({ type: 'result', analysis: await measure(event.data) });
	} catch (error) {
		reply({ type: 'error', message: error instanceof Error ? error.message : String(error) });
	}
};
