import {
	ALL_FORMATS,
	AudioSampleSink,
	BlobSource,
	EncodedPacketSink,
	Input,
	type AudioSample,
	type InputAudioTrack
} from 'mediabunny';
import { Chunker } from '../lib/chunker';
import {
	CUT_SPEECH_SAMPLE_RATE,
	mixSliceIntoWindow,
	softClipMix,
	type FastCutWindowPlan
} from '../lib/cut-audio-mix';
import { RmsEnvelopeCollector } from '../lib/rms-envelope';
import { SpeechAudio } from '../lib/speech-audio';
import { SpeechChunker } from '../lib/speech-chunker';
import { postMain } from './transcription-worker';
import type { PCMChunk, TranscriptionEngine } from '@openpost/editor-shared/transcript';
import { ensureAc3DecoderForCodec, isAc3AudioCodec } from '@openpost/editor-shared/media';

const HOLE_SECONDS = 0.05;
const BACKPRESSURE_LIMIT = 8;
const CUT_CHUNK_SAMPLES = CUT_SPEECH_SAMPLE_RATE * 32;
const CUT_OVERLAP_SAMPLES = Math.round(CUT_SPEECH_SAMPLE_RATE * 2.5);
const CUT_ADVANCE_SAMPLES = CUT_CHUNK_SAMPLES - CUT_OVERLAP_SAMPLES;
/** Forward jump threshold below which streaming forward beats seeking + reopening AudioDecoder. */
const STREAM_FORWARD_MAX_GAP_SECONDS = 12.0;
const SEEK_PREROLL_SECONDS = 0.25;

let port: MessagePort | null = null;
let transcriptionQueueSize = 0;
let transcriptionQueueWaiter: (() => void) | null = null;
let paused = false;
let pauseWaiter: (() => void) | null = null;
let startDecoding: (() => void) | null = null;

/** What a job decodes: one recording, or the sound around the cuts of a timeline. */
export type DecoderInitMessage =
	| {
			type: 'init';
			file: File;
			engine?: TranscriptionEngine;
			collectQuietRanges?: boolean;
			audioTrackIndex?: number;
			sourceStartSeconds?: number;
			sourceEndSeconds?: number;
	  }
	| {
			type: 'init-cut-windows';
			files: Record<string, File>;
			windows: readonly FastCutWindowPlan[];
			totalDuration: number;
	  };

type DecoderWorkerMessage =
	| { type: 'port'; port: MessagePort }
	| { type: 'pause' }
	| { type: 'decode' }
	| { type: 'resume' }
	| DecoderInitMessage;

self.onmessage = async (event: MessageEvent<DecoderWorkerMessage>) => {
	const message = event.data;

	if (message.type === 'port' && message.port) {
		port = message.port;
		port.onmessage = (portEvent: MessageEvent<number>) => {
			transcriptionQueueSize = portEvent.data;
			if (transcriptionQueueSize < BACKPRESSURE_LIMIT && transcriptionQueueWaiter) {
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
				message.audioTrackIndex,
				message.engine ?? 'whisper',
				message.collectQuietRanges === true
			);
		} catch (error) {
			postMain({
				type: 'error',
				message: error instanceof Error ? error.message : String(error)
			});
		}
		return;
	}

	if (message.type === 'init-cut-windows') {
		try {
			await runCutWindows(message.files, message.windows, message.totalDuration);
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

/**
 * Reusable planar scratch buffers + mono downmix preserving opposite-phase stereo protection
 * (matching `downmixToMono` in `@openpost/editor-shared/transcript`).
 */
class ChannelDownmixer {
	private planes: Float32Array[] = [];
	private mono = new Float32Array(0);
	private energies = new Float64Array(0);

	getPlane(channelIndex: number, length: number): Float32Array {
		let buf = this.planes[channelIndex];
		if (!buf || buf.length < length) {
			buf = new Float32Array(length);
			this.planes[channelIndex] = buf;
		}
		return buf.subarray(0, length);
	}

	downmix(channels: readonly Float32Array[], length: number): Float32Array {
		const count = channels.length;
		if (count === 0 || length === 0) return new Float32Array(0);
		if (count === 1) return channels[0]!.subarray(0, length);
		if (this.mono.length < length) this.mono = new Float32Array(length);
		const mono = this.mono.subarray(0, length);
		if (this.energies.length < count) this.energies = new Float64Array(count);

		if (count === 2) {
			const c0 = channels[0]!;
			const c1 = channels[1]!;
			let e0 = 0;
			let e1 = 0;
			let eMix = 0;
			for (let i = 0; i < length; i += 1) {
				const s0 = c0[i]!;
				const s1 = c1[i]!;
				const m = (s0 + s1) * 0.5;
				mono[i] = m;
				e0 += s0 * s0;
				e1 += s1 * s1;
				eMix += m * m;
			}
			const strongestEnergy = e0 >= e1 ? e0 : e1;
			return eMix * 4 < strongestEnergy * 0.01 ? (e0 >= e1 ? c0 : c1).subarray(0, length) : mono;
		}

		for (let ch = 0; ch < count; ch += 1) this.energies[ch] = 0;
		const invCount = 1 / count;
		let eMix = 0;
		for (let i = 0; i < length; i += 1) {
			let sum = 0;
			for (let ch = 0; ch < count; ch += 1) {
				const s = channels[ch]![i]!;
				sum += s;
				this.energies[ch]! += s * s;
			}
			const m = sum * invCount;
			mono[i] = m;
			eMix += m * m;
		}
		let strongest = 0;
		let strongestEnergy = this.energies[0]!;
		for (let ch = 1; ch < count; ch += 1) {
			if (this.energies[ch]! > strongestEnergy) {
				strongestEnergy = this.energies[ch]!;
				strongest = ch;
			}
		}
		return eMix * count * count < strongestEnergy * 0.01
			? channels[strongest]!.subarray(0, length)
			: mono;
	}
}

async function run(
	file: File,
	requestedStart: number,
	requestedEnd?: number,
	audioTrackIndex?: number,
	engine: TranscriptionEngine = 'whisper',
	collectQuietRanges = false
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
	const emitChunk = (chunk: PCMChunk) => {
		if (!port) return;
		port.postMessage(chunk, [chunk.samples.buffer]);
	};
	const chunker =
		engine === 'parakeet'
			? new SpeechChunker(emitChunk, duration, {
					onSkipProgress: (seconds) =>
						emitChunk({
							samples: new Float32Array(0),
							timestamp: seconds,
							final: false,
							totalDuration: duration
						})
				})
			: new Chunker(emitChunk, duration);
	const speech = new SpeechAudio(sourceStart, (samples) => chunker.push(samples));
	const rmsCollector = collectQuietRanges ? new RmsEnvelopeCollector() : null;
	const downmixer = new ChannelDownmixer();

	let rmsRate = 0;
	let rmsPlaced = 0;
	const feedRms = (channels: readonly Float32Array[], sampleRate: number, timestamp: number) => {
		if (!rmsCollector) return;
		if (rmsRate === 0) rmsRate = sampleRate;
		const length = channels[0]?.length ?? 0;
		if (length === 0) return;
		const ahead = Math.round((timestamp - sourceStart) * rmsRate) - rmsPlaced;
		if (rmsPlaced === 0 && ahead < 0) {
			const skip = Math.min(length, -ahead);
			const remaining = length - skip;
			if (remaining > 0) {
				rmsCollector.pushChannels(
					channels.map((ch) => ch.subarray(skip, length)),
					rmsRate,
					remaining
				);
				rmsPlaced += remaining;
			}
			return;
		}
		if ((rmsPlaced === 0 || ahead > HOLE_SECONDS * rmsRate) && ahead > 0) {
			rmsCollector.pushSilence(ahead, rmsRate);
			rmsPlaced += ahead;
		}
		rmsCollector.pushChannels(channels, rmsRate, length);
		rmsPlaced += length;
	};
	const emitQuietRanges = () => {
		if (!rmsCollector) return;
		self.postMessage({
			type: 'quiet-ranges',
			ranges: rmsCollector.quietRanges(sourceStart, duration),
			sounds: rmsCollector.sounds(sourceStart)
		});
	};

	// MediaBunny reads PCM by itself, so a WAV file works in browsers without WebCodecs.
	const plainPcm = !globalThis.AudioDecoder && audioTrack.codec?.startsWith('pcm-');
	if (plainPcm || isAc3AudioCodec(audioTrack.codec)) {
		try {
			await ensureAc3DecoderForCodec(audioTrack.codec);
			let lastDecodePct = -1;
			for await (const sample of new AudioSampleSink(audioTrack).samples(sourceStart, sourceEnd)) {
				try {
					if (paused) await awaitResume();
					while (transcriptionQueueSize >= BACKPRESSURE_LIMIT) {
						await new Promise<void>((resolve) => (transcriptionQueueWaiter = resolve));
					}
					const channels: Float32Array[] = [];
					for (let channel = 0; channel < sample.numberOfChannels; channel += 1) {
						const plane = downmixer.getPlane(channel, sample.numberOfFrames);
						sample.copyTo(plane, { format: 'f32-planar', planeIndex: channel });
						channels.push(plane);
					}
					feedRms(channels, sample.sampleRate, sample.timestamp);
					speech.push(
						downmixer.downmix(channels, sample.numberOfFrames),
						sample.sampleRate,
						sample.timestamp
					);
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
			emitQuietRanges();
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

	let interleavedScratch = new Float32Array(0);
	const decoder = new globalThis.AudioDecoder({
		output(audioData: AudioData) {
			try {
				const numChannels = audioData.numberOfChannels;
				const numFrames = audioData.numberOfFrames;
				const { sampleRate } = audioData;
				const timestamp = audioData.timestamp / 1_000_000;
				const plane0Floats = audioData.allocationSize({ format: 'f32-planar', planeIndex: 0 }) / 4;

				let channels: Float32Array[];
				if (plane0Floats === numFrames) {
					const plane0 = downmixer.getPlane(0, numFrames);
					audioData.copyTo(plane0, { format: 'f32-planar', planeIndex: 0 });
					channels = [plane0];
					for (let ch = 1; ch < numChannels; ch += 1) {
						try {
							const plane = downmixer.getPlane(ch, numFrames);
							audioData.copyTo(plane, { format: 'f32-planar', planeIndex: ch });
							channels.push(plane);
						} catch {
							break;
						}
					}
				} else {
					if (interleavedScratch.length < plane0Floats) {
						interleavedScratch = new Float32Array(plane0Floats);
					}
					const view = interleavedScratch.subarray(0, plane0Floats);
					audioData.copyTo(view, { format: 'f32-planar', planeIndex: 0 });
					channels = Array.from({ length: numChannels }, (_, ch) =>
						downmixer.getPlane(ch, numFrames)
					);
					for (let frame = 0; frame < numFrames; frame += 1) {
						const base = frame * numChannels;
						for (let ch = 0; ch < numChannels; ch += 1) {
							channels[ch]![frame] = view[base + ch] ?? 0;
						}
					}
				}

				audioData.close();

				if (channels.length !== numChannels) {
					const plane0 = channels[0]!;
					channels = Array.from({ length: numChannels }, () => new Float32Array(numFrames));
					for (let frame = 0; frame < numFrames; frame += 1) {
						const base = frame * numChannels;
						for (let ch = 0; ch < numChannels; ch += 1) {
							channels[ch]![frame] = plane0[base + ch] ?? 0;
						}
					}
				}

				feedRms(channels, sampleRate, timestamp);
				speech.push(downmixer.downmix(channels, numFrames), sampleRate, timestamp);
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

			while (decoder.decodeQueueSize > 16 || transcriptionQueueSize >= BACKPRESSURE_LIMIT) {
				await new Promise<void>((resolve) => {
					if (decoder.decodeQueueSize > 16) {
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
		emitQuietRanges();
		chunker.flush();
		postMain({ type: 'progress', event: { stage: 'decoding', progress: 1 } });
	} finally {
		input.dispose();
	}
}

/**
 * Persistent audio reader for cut-window extraction: keeps one AudioSampleSink iterator open
 * per `(mediaId, audioStreamIndex)` and streams forward across small pauses (<= 2.5 s) instead
 * of closing and recreating WebCodecs AudioDecoder on every cut.
 */
class PersistentCutTrackReader {
	private samples: AsyncGenerator<AudioSample, void, unknown> | null = null;
	private pending: AudioSample | null = null;
	private cursorSeconds = Number.NEGATIVE_INFINITY;
	private readonly downmixer = new ChannelDownmixer();

	constructor(private readonly track: InputAudioTrack) {}

	async readMono16k(
		sourceStart: number,
		sourceEnd: number,
		targetSampleCount: number
	): Promise<Float32Array> {
		const out = new Float32Array(targetSampleCount);
		if (targetSampleCount <= 0 || sourceEnd <= sourceStart) return out;

		const start = Math.max(0, sourceStart);
		const end = Math.max(start, sourceEnd);
		const canStreamForward =
			this.samples !== null &&
			start >= this.cursorSeconds - 0.005 &&
			start <= this.cursorSeconds + STREAM_FORWARD_MAX_GAP_SECONDS;

		if (!canStreamForward) {
			await this.closeIterator();
			this.samples = new AudioSampleSink(this.track).samples(
				Math.max(0, start - SEEK_PREROLL_SECONDS)
			);
		}

		let writeOffset = 0;
		const speech = new SpeechAudio(start, (resampled) => {
			const take = Math.min(resampled.length, targetSampleCount - writeOffset);
			if (take > 0) {
				out.set(resampled.subarray(0, take), writeOffset);
				writeOffset += take;
			}
		});

		for (;;) {
			const sample = this.pending ?? (await this.samples!.next()).value;
			if (!sample) break;
			this.pending = sample;
			const sampleStart = sample.timestamp;
			const sampleEnd = sampleStart + sample.duration;
			if (sampleStart >= end) break;

			if (sampleEnd > start) {
				const numFrames = sample.numberOfFrames;
				const numChannels = Math.max(1, sample.numberOfChannels);
				const channels: Float32Array[] = [];
				for (let ch = 0; ch < numChannels; ch += 1) {
					const plane = this.downmixer.getPlane(ch, numFrames);
					sample.copyTo(plane, { format: 'f32-planar', planeIndex: ch });
					channels.push(plane);
				}
				speech.push(this.downmixer.downmix(channels, numFrames), sample.sampleRate, sampleStart);
			}

			if (sampleEnd > end) break;
			this.cursorSeconds = sampleEnd;
			sample.close();
			this.pending = null;
		}
		this.cursorSeconds = Math.max(this.cursorSeconds, end);
		speech.flush();
		return out;
	}

	async closeIterator(): Promise<void> {
		this.pending?.close();
		this.pending = null;
		this.cursorSeconds = Number.NEGATIVE_INFINITY;
		const iter = this.samples;
		this.samples = null;
		await iter?.return();
	}
}

async function runCutWindows(
	files: Record<string, File>,
	windows: readonly FastCutWindowPlan[],
	totalDuration: number
): Promise<void> {
	await new Promise<void>((resolve) => {
		startDecoding = resolve;
		postMain({ type: 'audio-ready' });
	});

	const emitChunk = (chunk: PCMChunk) => {
		if (!port) return;
		port.postMessage(chunk, [chunk.samples.buffer]);
	};

	if (windows.length === 0) {
		emitChunk({
			samples: new Float32Array(0),
			timestamp: totalDuration,
			final: true,
			totalDuration
		});
		return;
	}

	const inputs = new Map<string, Input>();
	const readers = new Map<string, PersistentCutTrackReader>();

	const getReader = async (
		mediaId: string,
		audioStreamIndex?: number
	): Promise<PersistentCutTrackReader | null> => {
		const key = `${mediaId}:${audioStreamIndex ?? 'primary'}`;
		const existing = readers.get(key);
		if (existing) return existing;
		let input = inputs.get(mediaId);
		if (!input) {
			const file = files[mediaId];
			if (!file) return null;
			input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
			inputs.set(mediaId, input);
		}
		const track =
			audioStreamIndex === undefined
				? await input.getPrimaryAudioTrack()
				: ((await input.getAudioTracks())[audioStreamIndex] ?? null);
		if (!track) return null;
		await ensureAc3DecoderForCodec(track.codec);
		const reader = new PersistentCutTrackReader(track);
		readers.set(key, reader);
		return reader;
	};

	try {
		for (let w = 0; w < windows.length; w += 1) {
			const plan = windows[w]!;
			const isLastWindow = w === windows.length - 1;
			const mix = new Float32Array(plan.totalSamples);

			// Decode slices in ascending timeline order so we can stream completed 32 s chunks
			// to the ASR worker while later slices are still decoding (overlaps decode with GPU/CPU).
			const orderedSlices = [...plan.slices].sort(
				(a, b) => a.targetSampleOffset - b.targetSampleOffset || a.sourceStart - b.sourceStart
			);
			let emittedOffset = 0;
			let clippedUpTo = 0;

			const flushReadyChunks = async (readyUpTo: number, flushTail: boolean) => {
				if (readyUpTo > clippedUpTo) {
					softClipMix(mix.subarray(clippedUpTo, readyUpTo));
					clippedUpTo = readyUpTo;
				}
				while (
					emittedOffset < mix.length &&
					(flushTail || emittedOffset + CUT_CHUNK_SAMPLES <= readyUpTo)
				) {
					if (paused) await awaitResume();
					while (transcriptionQueueSize >= BACKPRESSURE_LIMIT) {
						await new Promise<void>((resolve) => (transcriptionQueueWaiter = resolve));
					}
					const endOffset = Math.min(mix.length, emittedOffset + CUT_CHUNK_SAMPLES);
					const isLastChunkOfWindow = endOffset >= mix.length;
					if (!flushTail && !isLastChunkOfWindow && endOffset > readyUpTo) break;
					const isFinal = isLastWindow && isLastChunkOfWindow;
					const chunkSamples =
						emittedOffset === 0 && endOffset === mix.length
							? mix
							: mix.slice(emittedOffset, endOffset);
					emitChunk({
						samples: chunkSamples,
						timestamp: plan.window.start + emittedOffset / CUT_SPEECH_SAMPLE_RATE,
						final: isFinal,
						totalDuration
					});
					if (isLastChunkOfWindow) {
						emittedOffset = mix.length;
						break;
					}
					emittedOffset += CUT_ADVANCE_SAMPLES;
				}
			};

			for (let s = 0; s < orderedSlices.length; s += 1) {
				const slice = orderedSlices[s]!;
				if (paused) await awaitResume();
				const reader = await getReader(slice.mediaId, slice.audioStreamIndex);
				if (reader) {
					const mono16k = await reader.readMono16k(
						slice.sourceStart,
						slice.sourceEnd,
						slice.targetSampleCount
					);
					mixSliceIntoWindow(mix, mono16k, slice);
				}
				// Every slice with index > s starts at or after nextStart, so mix[0..nextStart) is final.
				const nextStart =
					s + 1 < orderedSlices.length ? orderedSlices[s + 1]!.targetSampleOffset : mix.length;
				if (nextStart >= emittedOffset + CUT_CHUNK_SAMPLES) {
					await flushReadyChunks(nextStart, false);
				}
			}

			if (mix.length === 0) {
				if (isLastWindow) {
					emitChunk({
						samples: new Float32Array(0),
						timestamp: plan.window.end,
						final: true,
						totalDuration
					});
				}
			} else {
				await flushReadyChunks(mix.length, true);
			}

			postMain({
				type: 'progress',
				event: { stage: 'decoding', progress: (w + 1) / windows.length }
			});
		}
	} finally {
		for (const reader of readers.values()) await reader.closeIterator();
		for (const input of inputs.values()) input.dispose();
	}
}
