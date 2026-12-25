import { ALL_FORMATS, BlobSource, Input } from 'mediabunny';
import { ensureAc3DecoderForCodec } from '@openpost/editor-shared/media';
import type { AnalysisWorkerResponse } from '../../media/analysis-worker-client';
import { mixChannelsSync } from '../channel-mix';
import { audioBlocks } from '../source-analysis/audio-blocks';
import { FeatureExtractor, HOP_SECONDS, type SoundFeatures } from './features';

/** Null when the file has no audio track. */
export type FeaturesResult = SoundFeatures | null;

function reply(message: AnalysisWorkerResponse<FeaturesResult>, transfer: Transferable[] = []) {
	self.postMessage(message, { transfer });
}

self.onmessage = async (event: MessageEvent<{ blob: Blob }>) => {
	const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(event.data.blob) });
	try {
		const track = await input.getPrimaryAudioTrack();
		if (!track) {
			reply({ type: 'result', analysis: null });
			return;
		}
		await ensureAc3DecoderForCodec(track.codec);
		const end = await track.computeDuration();
		let extractor: FeatureExtractor | null = null;
		let heard = 0;
		let reported = 0;
		for await (const { channels, sampleRate } of audioBlocks(
			track,
			{ start: 0, end },
			(rate) => rate
		)) {
			extractor ??= new FeatureExtractor(sampleRate, HOP_SECONDS);
			extractor.push(mixChannelsSync(channels));
			heard += channels[0]!.length / sampleRate;
			const progress = Math.floor((heard / end) * 100);
			if (progress > reported) {
				reported = progress;
				reply({ type: 'progress', progress: Math.min(1, progress / 100) });
			}
		}
		const features = extractor?.finish() ?? null;
		reply({ type: 'result', analysis: features }, features ? [features.values.buffer] : []);
	} catch (error) {
		reply({ type: 'error', message: error instanceof Error ? error.message : String(error) });
	} finally {
		input.dispose();
	}
};
