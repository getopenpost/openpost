/** Loudness of one file every tenth of a second. Decodes in order, so memory stays small. */
import { ALL_FORMATS, AudioSampleSink, BlobSource, Input } from 'mediabunny';
import { ensureAc3DecoderForCodec } from '@openpost/editor-shared/media';
import type { AnalysisWorkerResponse } from '../media/analysis-worker-client';
import { LEVEL_STEP_SECONDS } from './auto-switch';

export interface MicrophoneLevelsRequest {
	blob: Blob;
	startSeconds: number;
	endSeconds: number;
}

const SILENCE_DB = -120;

function reply(message: AnalysisWorkerResponse<number[]>): void {
	self.postMessage(message);
}

async function measure({ blob, startSeconds, endSeconds }: MicrophoneLevelsRequest) {
	const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) });
	try {
		const track = await input.getPrimaryAudioTrack();
		if (!track) throw new Error('This file has no sound');
		await ensureAc3DecoderForCodec(track.codec);
		const steps = Math.max(1, Math.ceil((endSeconds - startSeconds) / LEVEL_STEP_SECONDS));
		const power = new Float64Array(steps);
		const counts = new Uint32Array(steps);
		let reported = 0;
		for await (const sample of new AudioSampleSink(track).samples(startSeconds, endSeconds)) {
			const plane = new Float32Array(sample.numberOfFrames);
			sample.copyTo(plane, { format: 'f32-planar', planeIndex: 0 });
			for (let index = 0; index < plane.length; index++) {
				const seconds = sample.timestamp + index / sample.sampleRate - startSeconds;
				const step = Math.floor(seconds / LEVEL_STEP_SECONDS);
				if (step < 0 || step >= steps) continue;
				power[step]! += plane[index]! ** 2;
				counts[step]!++;
			}
			const progress = (sample.timestamp - startSeconds) / (endSeconds - startSeconds);
			sample.close();
			if (progress > reported + 0.01) {
				reported = progress;
				reply({ type: 'progress', progress: Math.min(0.99, progress) });
			}
		}
		return Array.from(power, (sum, step) =>
			sum > 0 ? 10 * Math.log10(sum / counts[step]!) : SILENCE_DB
		);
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
