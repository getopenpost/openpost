import { ALL_FORMATS, AudioSampleSink, Input } from 'mediabunny';
import { ensureAc3DecoderForCodec } from '@openpost/editor-shared/media';
import { blockSource } from '../../media/block-source';
import { BeatAnalyzer } from './analyzer';
import { mixChannelsSync } from '../channel-mix';

export interface BeatWorkerRequest {
	id: string;
	blob?: Blob;
	samples?: Float32Array;
	channels?: Float32Array[];
	sampleRate?: number;
	duration?: number;
	config?: Partial<import('./types').BeatDetectionConfig>;
}

export interface BeatWorkerResponse {
	id: string;
	ok: true;
	result: import('./types').BeatAnalysisResult;
}

export interface BeatWorkerError {
	id: string;
	ok: false;
	error: string;
}

/** Stream-decode and downmix audio to mono inside the worker without whole-file RAM reads. */
async function decodeBlobToMono(
	blob: Blob
): Promise<{ mono: Float32Array; sampleRate: number; duration: number }> {
	const input = new Input({ formats: ALL_FORMATS, source: blockSource(blob) });
	try {
		const track = await input.getPrimaryAudioTrack();
		if (!track) throw new Error('No audio track found');
		await ensureAc3DecoderForCodec(track.codec);
		const duration = await track.computeDuration();
		let sampleRate = track.sampleRate > 0 ? track.sampleRate : 48_000;
		const chunks: Float32Array[] = [];
		let totalFrames = 0;
		let scratch = new Float32Array(0);
		for await (const sample of new AudioSampleSink(track).samples()) {
			try {
				const frames = sample.numberOfFrames;
				if (frames <= 0) continue;
				if (sample.sampleRate > 0) sampleRate = sample.sampleRate;
				const channels = Math.max(1, sample.numberOfChannels);
				if (frames > scratch.length) scratch = new Float32Array(frames);
				const plane = scratch.subarray(0, frames);
				const monoChunk = new Float32Array(frames);
				const scale = 1 / channels;
				for (let ch = 0; ch < channels; ch += 1) {
					sample.copyTo(plane, { planeIndex: ch, format: 'f32-planar' });
					for (let i = 0; i < frames; i += 1) {
						monoChunk[i] = monoChunk[i]! + plane[i]! * scale;
					}
				}
				chunks.push(monoChunk);
				totalFrames += frames;
			} finally {
				sample.close();
			}
		}
		const mono = new Float32Array(totalFrames);
		let offset = 0;
		for (const chunk of chunks) {
			mono.set(chunk, offset);
			offset += chunk.length;
		}
		return {
			mono,
			sampleRate,
			duration: duration > 0 ? duration : totalFrames / sampleRate
		};
	} finally {
		input.dispose();
	}
}

self.onmessage = async (event: MessageEvent<BeatWorkerRequest>) => {
	const { id, blob, samples, channels, sampleRate, duration, config } = event.data;
	try {
		let mono: Float32Array;
		let resolvedSampleRate = sampleRate ?? 48_000;
		let resolvedDuration = duration ?? 0;
		if (blob) {
			const decoded = await decodeBlobToMono(blob);
			mono = decoded.mono;
			resolvedSampleRate = decoded.sampleRate;
			resolvedDuration = decoded.duration;
		} else if (channels && channels.length > 0) {
			mono = mixChannelsSync(channels);
		} else if (samples) {
			mono = samples;
		} else {
			mono = new Float32Array(0);
		}
		const analyzer = new BeatAnalyzer(config);
		const result = await analyzer.analyzeChannelData(mono, resolvedSampleRate, resolvedDuration);
		const response: BeatWorkerResponse = { id, ok: true, result };
		self.postMessage(response);
	} catch (error) {
		const response: BeatWorkerError = {
			id,
			ok: false,
			error: error instanceof Error ? error.message : String(error)
		};
		self.postMessage(response);
	}
};
