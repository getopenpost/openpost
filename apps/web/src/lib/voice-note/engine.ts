import { DETECT_LANGUAGE } from '@openpost/editor-shared/transcript';
import type { EngineTranscriptWord } from '@openpost/editor-shared/transcript';
import { analyzeAudioBlob } from '@openpost/editor-shared/audio';
import { inspectLocalModelCache } from '#lib/video-editor/local-ai/model-cache.ts';
import {
	detectModelBackend,
	transcriptionModelEntry
} from '#lib/video-editor/local-ai/model-manifest.ts';
import {
	createBestEffortAudioContext,
	micRecordingExtension
} from '#lib/video-editor/recorder/mic-recorder.ts';
import { DEFAULT_TRANSCRIPTION_MODEL } from '#lib/video-editor/transcript/engine/models.ts';
import { BrowserTranscriber } from '#lib/video-editor/transcript/engine/transcriber.ts';
import type { VoiceEngine } from './session.svelte.ts';
import { spokenText } from './spoken-text.ts';

/** A download that stopped halfway leaves some files. Only the whole model counts. */
const WHOLE = 0.98;

/** The recording as 16-bit WAV, decoded by the browser that made it. */
async function asWav(audio: Blob): Promise<File> {
	const context = createBestEffortAudioContext();
	if (!context) throw new Error('This browser cannot decode the recording');
	try {
		const decoded = await context.decodeAudioData(await audio.arrayBuffer());
		const { length, numberOfChannels, sampleRate } = decoded;
		const channels = Array.from({ length: numberOfChannels }, (_, index) =>
			decoded.getChannelData(index)
		);
		const view = new DataView(new ArrayBuffer(44 + length * 2));
		const tag = (offset: number, text: string) =>
			[...text].forEach((letter, index) => view.setUint8(offset + index, letter.charCodeAt(0)));
		tag(0, 'RIFF');
		view.setUint32(4, 36 + length * 2, true);
		tag(8, 'WAVEfmt ');
		view.setUint32(16, 16, true);
		view.setUint16(20, 1, true);
		view.setUint16(22, 1, true);
		view.setUint32(24, sampleRate, true);
		view.setUint32(28, sampleRate * 2, true);
		view.setUint16(32, 2, true);
		view.setUint16(34, 16, true);
		tag(36, 'data');
		view.setUint32(40, length * 2, true);
		for (let frame = 0; frame < length; frame += 1) {
			let sample = 0;
			for (const channel of channels) sample += channel[frame];
			sample = Math.max(-1, Math.min(1, sample / numberOfChannels));
			view.setInt16(44 + frame * 2, sample * 0x7fff, true);
		}
		return new File([view], 'voice.wav', { type: 'audio/wav' });
	} finally {
		void context.close().catch(() => undefined);
	}
}

/** The Video Editor's own transcription, in this browser, with the same model files. */
export const localVoiceEngine: VoiceEngine = {
	async model() {
		const entry = transcriptionModelEntry(DEFAULT_TRANSCRIPTION_MODEL);
		const bytes = entry.downloadBytes[await detectModelBackend()];
		const { totalBytes } = await inspectLocalModelCache(entry);
		return { ready: totalBytes >= bytes * WHOLE, bytes };
	},
	async write(audio, { seconds, signal, onDownload }) {
		const file =
			'AudioDecoder' in globalThis
				? new File([audio], `voice.${micRecordingExtension(audio.type)}`, { type: audio.type })
				: await asWav(audio);
		const { ready, bytes } = await this.model();
		const words: EngineTranscriptWord[] = [];
		let language = '';
		// Only paragraphs depend on this, so the words arrive without it too.
		const quiet = analyzeAudioBlob(file, {
			mode: 'signal',
			autoThresholds: true,
			minSilenceMs: 800,
			paddingMs: 0,
			smoothingMs: 50,
			signal
		}).then(
			// Whisper dates the last word past the end, so a silence that lasts to the end has no after.
			(ranges) =>
				ranges.map(({ start, end }) => ({ start, end: end > seconds - 0.3 ? Infinity : end })),
			() => undefined
		);
		await new BrowserTranscriber()
			.transcribe(file, {
				language: DETECT_LANGUAGE,
				signal,
				onRuntimeInfo: (info) => (language = info.language ?? language),
				onProgress({ stage, receivedBytes }) {
					if (ready) return;
					// Files announce themselves one by one, so the whole size comes from the manifest.
					if (stage !== 'downloading') onDownload({ received: bytes, total: bytes });
					else if (receivedBytes)
						onDownload({ received: Math.min(receivedBytes, bytes - 1), total: bytes });
				},
				onSegment: (segment) => void words.push(...(segment.words ?? []))
			})
			.collect();
		return spokenText(words, language, await quiet);
	}
};
