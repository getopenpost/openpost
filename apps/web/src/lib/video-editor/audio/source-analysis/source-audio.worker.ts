import { ALL_FORMATS, BlobSource, Input, type InputAudioTrack } from 'mediabunny';
import { ensureAc3DecoderForCodec } from '@openpost/editor-shared/media';
import type { AnalysisWorkerResponse } from '../../media/analysis-worker-client';
import { audioBlocks } from './audio-blocks';
import { SourceAudioAnalyzer, type SourceAudioAnalysis } from './source-audio';

export interface SourceAudioRequest {
	blob: Blob;
	startSeconds?: number;
	endSeconds?: number;
}

const BLOCK_SECONDS = 1;

function reply(message: AnalysisWorkerResponse<SourceAudioAnalysis>): void {
	self.postMessage(message);
}

async function analyze(track: InputAudioTrack, request: SourceAudioRequest) {
	await ensureAc3DecoderForCodec(track.codec);
	const duration = await track.computeDuration();
	const start = Math.min(request.startSeconds ?? 0, duration);
	const end = Math.min(request.endSeconds ?? duration, duration);
	if (end <= start) throw new Error('The range has no audio');
	let analyzer: SourceAudioAnalyzer | null = null;
	let consumed = 0;
	let reported = 0;
	const range = { start, end };
	const blockLength = (sampleRate: number) => {
		const multiple = SourceAudioAnalyzer.blockMultiple(sampleRate);
		return Math.ceil((sampleRate * BLOCK_SECONDS) / multiple) * multiple;
	};
	for await (const { channels, sampleRate } of audioBlocks(track, range, blockLength)) {
		analyzer ??= new SourceAudioAnalyzer(sampleRate, channels.length, range);
		analyzer.push(channels);
		consumed += channels[0]!.length;
		const progress = Math.floor((consumed / sampleRate / (end - start)) * 100);
		if (progress > reported) {
			reported = progress;
			reply({ type: 'progress', progress: Math.min(0.99, progress / 100) });
		}
	}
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
