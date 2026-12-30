import { ALL_FORMATS, AudioSampleSink, BlobSource, EncodedPacketSink, Input } from 'mediabunny';
import { Chunker } from '../lib/chunker';
import { SpeechAudio } from '../lib/speech-audio';
import { downmixToMono } from '@openpost/editor-shared/transcript';
import { postMain } from './transcription-worker';
import type { PCMChunk } from '@openpost/editor-shared/transcript';
import { ensureAc3DecoderForCodec, isAc3AudioCodec } from '@openpost/editor-shared/media';

let port: MessagePort | null = null;
let transcriptionQueueSize = 0;
let transcriptionQueueWaiter: (() => void) | null = null;
let paused = false;
let pauseWaiter: (() => void) | null = null;
let startDecoding: (() => void) | null = null;

type DecoderWorkerMessage =
	| { type: 'port'; port: MessagePort }
	| { type: 'pause' }
	| { type: 'decode' }
	| { type: 'resume' }
	| {
			type: 'init';
			file: File;
			audioTrackIndex?: number;
			sourceStartSeconds?: number;
			sourceEndSeconds?: number;
	  };

self.onmessage = async (event: MessageEvent<DecoderWorkerMessage>) => {
	const message = event.data;

	if (message.type === 'port' && message.port) {
		port = message.port;
		port.onmessage = (portEvent: MessageEvent<number>) => {
			transcriptionQueueSize = portEvent.data;
			if (transcriptionQueueSize < 3 && transcriptionQueueWaiter) {
				transcriptionQueueWaiter();
				transcriptionQueueWaiter = null;
			}
		};
		return;
	}

	if (message.type === 'decode') {
		startDecoding?.();
		startDecoding = null;
		return;
	}

	if (message.type === 'pause') {
		paused = true;
		return;
	}

	if (message.type === 'resume') {
		paused = false;
		if (pauseWaiter) {
			const waiter = pauseWaiter;
			pauseWaiter = null;
			waiter();
		}
		return;
	}

	if (message.type === 'init') {
		try {
			await run(
				message.file,
				message.sourceStartSeconds ?? 0,
				message.sourceEndSeconds,
				message.audioTrackIndex
			);
		} catch (error) {
			postMain({
				type: 'error',
				message: error instanceof Error ? error.message : String(error)
			});
		}
	}
};

function awaitResume(): Promise<void> {
	if (!paused) return Promise.resolve();
	return new Promise<void>((resolve) => {
		pauseWaiter = resolve;
	});
}

async function run(
	file: File,
	requestedStart: number,
	requestedEnd?: number,
	audioTrackIndex?: number
): Promise<void> {
	const input = new Input({
		formats: ALL_FORMATS,
		source: new BlobSource(file)
	});

	const audioTrack =
		audioTrackIndex === undefined
			? await input.getPrimaryAudioTrack()
			: (await input.getAudioTracks())[audioTrackIndex];
	if (!audioTrack) {
		input.dispose();
		postMain({ type: 'error', code: 'no-audio', message: 'No audio track found in file' });
		return;
	}

	// Start the model only after finding audio, then wait until it can consume chunks.
	await new Promise<void>((resolve) => {
		startDecoding = resolve;
		postMain({ type: 'audio-ready' });
	});
	const mediaDuration = await audioTrack.computeDuration();
	const sourceStart = Math.min(Math.max(0, requestedStart), mediaDuration);
	const sourceEnd = Math.min(Math.max(sourceStart, requestedEnd ?? mediaDuration), mediaDuration);
	const duration = sourceEnd - sourceStart;
	const chunker = new Chunker((chunk: PCMChunk) => {
		if (!port) return;
		port.postMessage(chunk, [chunk.samples.buffer]);
	}, duration);
	const speech = new SpeechAudio(sourceStart, (samples) => chunker.push(samples));

	// MediaBunny reads PCM by itself, so a WAV file works in browsers without WebCodecs.
	const plainPcm = !globalThis.AudioDecoder && audioTrack.codec?.startsWith('pcm-');
	if (plainPcm || isAc3AudioCodec(audioTrack.codec)) {
		try {
			await ensureAc3DecoderForCodec(audioTrack.codec);
			let lastDecodePct = -1;
			for await (const sample of new AudioSampleSink(audioTrack).samples(sourceStart, sourceEnd)) {
				try {
					if (paused) await awaitResume();
					while (transcriptionQueueSize >= 3) {
						await new Promise<void>((resolve) => (transcriptionQueueWaiter = resolve));
					}
					const channels: Float32Array[] = [];
					for (let channel = 0; channel < sample.numberOfChannels; channel += 1) {
						const plane = new Float32Array(sample.numberOfFrames);
						sample.copyTo(plane, { format: 'f32-planar', planeIndex: channel });
						channels.push(plane);
					}
					speech.push(downmixToMono(channels), sample.sampleRate, sample.timestamp);
					if (duration > 0) {
						const progress = Math.min(Math.max(0, sample.timestamp - sourceStart) / duration, 1);
						const pct = Math.floor(progress * 100);
						if (pct > lastDecodePct) {
							lastDecodePct = pct;
							postMain({ type: 'progress', event: { stage: 'decoding', progress } });
						}
					}
				} finally {
					sample.close();
				}
			}
			speech.flush();
			chunker.flush();
			postMain({ type: 'progress', event: { stage: 'decoding', progress: 1 } });
			return;
		} finally {
			input.dispose();
		}
	}

	if (!globalThis.AudioDecoder) {
		input.dispose();
		throw new Error('WebCodecs AudioDecoder is not available in this browser');
	}
	const decoderConfig = await audioTrack.getDecoderConfig();
	if (!decoderConfig) {
		input.dispose();
		throw new Error('MediaBunny returned no decoder config for this file');
	}

	const support = await globalThis.AudioDecoder.isConfigSupported(decoderConfig);
	if (!support.supported) {
		input.dispose();
		throw new Error(`Audio codec is not supported by this browser (${decoderConfig.codec})`);
	}

	const decoder = new globalThis.AudioDecoder({
		output(audioData: AudioData) {
			try {
				const numChannels = audioData.numberOfChannels;
				const numFrames = audioData.numberOfFrames;
				const { sampleRate } = audioData;
				const timestamp = audioData.timestamp / 1_000_000;
				const planeSize = audioData.allocationSize({
					format: 'f32-planar',
					planeIndex: 0
				});
				const plane0 = new Float32Array(planeSize / 4);
				audioData.copyTo(plane0, { format: 'f32-planar', planeIndex: 0 });

				const channels: Float32Array[] = [plane0];
				for (let channelIndex = 1; channelIndex < numChannels; channelIndex++) {
					try {
						const channelSize = audioData.allocationSize({
							format: 'f32-planar',
							planeIndex: channelIndex
						});
						const channelBuffer = new Float32Array(channelSize / 4);
						audioData.copyTo(channelBuffer, {
							format: 'f32-planar',
							planeIndex: channelIndex
						});
						channels.push(channelBuffer);
					} catch {
						break;
					}
				}

				audioData.close();

				let mono: Float32Array;
				if (channels.length === numChannels) {
					mono = downmixToMono(channels);
				} else {
					const deinterleaved = Array.from(
						{ length: numChannels },
						() => new Float32Array(numFrames)
					);
					for (let frameIndex = 0; frameIndex < numFrames; frameIndex++) {
						for (let channelIndex = 0; channelIndex < numChannels; channelIndex++) {
							deinterleaved[channelIndex]![frameIndex] =
								plane0[frameIndex * numChannels + channelIndex] ?? 0;
						}
					}
					mono = downmixToMono(deinterleaved);
				}

				speech.push(mono, sampleRate, timestamp);
			} catch (error) {
				postMain({
					type: 'error',
					message: error instanceof Error ? error.message : String(error)
				});
			}
		},
		error(error) {
			postMain({
				type: 'error',
				message: `AudioDecoder error: ${error.message}`
			});
		}
	});

	decoder.configure(decoderConfig);

	// Throttle decoding progress to whole-percent steps. Audio has dozens of packets per
	// second (thousands for a multi-minute clip) and decoding outruns realtime, so emitting
	// per packet floods the main thread with progress events. When a consumer mirrors
	// them into a store that the media library subscribes to, pins the UI in a re-render storm.
	let lastDecodePct = -1;
	try {
		const sink = new EncodedPacketSink(audioTrack);
		const startPacket = sourceStart > 0 ? await sink.getPacket(sourceStart) : undefined;
		const endPacket = sourceEnd < mediaDuration ? await sink.getPacket(sourceEnd) : undefined;
		for await (const packet of sink.packets(startPacket ?? undefined, endPacket ?? undefined)) {
			if (paused) {
				await awaitResume();
			}

			while (decoder.decodeQueueSize > 10 || transcriptionQueueSize >= 3) {
				await new Promise<void>((resolve) => {
					if (decoder.decodeQueueSize > 10) {
						decoder.addEventListener('dequeue', () => resolve(), { once: true });
					} else {
						transcriptionQueueWaiter = resolve;
					}
				});
			}

			decoder.decode(packet.toEncodedAudioChunk());

			if (duration > 0) {
				const progress = Math.min(Math.max(0, packet.timestamp - sourceStart) / duration, 1);
				const pct = Math.floor(progress * 100);
				if (pct > lastDecodePct) {
					lastDecodePct = pct;
					postMain({ type: 'progress', event: { stage: 'decoding', progress } });
				}
			}
		}

		await decoder.flush();
		decoder.close();
		speech.flush();
		chunker.flush();
		postMain({ type: 'progress', event: { stage: 'decoding', progress: 1 } });
	} finally {
		input.dispose();
	}
}
