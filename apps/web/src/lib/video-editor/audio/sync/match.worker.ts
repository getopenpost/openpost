import { ALL_FORMATS, BlobSource, Input } from 'mediabunny';
import { ensureAc3DecoderForCodec } from '@openpost/editor-shared/media';
import type { AnalysisWorkerResponse } from '../../media/analysis-worker-client';
import { mixChannelsSync } from '../channel-mix';
import { audioBlocks } from '../source-analysis/audio-blocks';
import type { SoundFeatures } from './features';
import type { SoundReader } from './match-pair';
import { matchRecordings, type MatchedRecordings } from './match-recordings';

export interface MatchRequest {
	recordings: Array<{
		mediaId: string;
		blob: Blob;
		features: SoundFeatures | null;
		recordedAt?: string;
	}>;
}

function reply(message: AnalysisWorkerResponse<MatchedRecordings>): void {
	self.postMessage(message);
}

/** Decodes only the few seconds the matcher asks to hear again. */
function readerFor(input: Input): SoundReader {
	return async (startSeconds, durationSeconds) => {
		const track = await input.getPrimaryAudioTrack();
		if (!track) throw new Error('This source has no audio track');
		await ensureAc3DecoderForCodec(track.codec);
		const start = Math.max(0, startSeconds);
		let sampleRate = track.sampleRate;
		let samples = new Float32Array(Math.round(durationSeconds * sampleRate));
		let position = Math.round((start - startSeconds) * sampleRate);
		for await (const block of audioBlocks(
			track,
			{ start, end: startSeconds + durationSeconds },
			(rate) => rate
		)) {
			if (block.sampleRate !== sampleRate) {
				// The decoder, not the container, knows the real rate of some AAC streams.
				sampleRate = block.sampleRate;
				samples = new Float32Array(Math.round(durationSeconds * sampleRate));
				position = Math.round((start - startSeconds) * sampleRate);
			}
			const mono = mixChannelsSync(block.channels);
			const room = Math.max(0, samples.length - position);
			samples.set(mono.length > room ? mono.subarray(0, room) : mono, position);
			position += Math.min(room, mono.length);
		}
		return { samples, sampleRate };
	};
}

self.onmessage = async ({ data }: MessageEvent<MatchRequest>) => {
	const inputs = data.recordings.map(
		({ blob }) => new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) })
	);
	try {
		let reported = 0;
		const analysis = await matchRecordings(
			data.recordings.map(({ mediaId, features, recordedAt }, index) => ({
				mediaId,
				features,
				recordedAt,
				read: readerFor(inputs[index]!)
			})),
			(value) => {
				if (value - reported < 0.01) return;
				reported = value;
				reply({ type: 'progress', progress: value });
			}
		);
		reply({ type: 'result', analysis });
	} catch (error) {
		reply({ type: 'error', message: error instanceof Error ? error.message : String(error) });
	} finally {
		for (const input of inputs) input.dispose();
	}
};
