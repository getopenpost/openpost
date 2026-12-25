/* oxlint-disable anti-slop/no-unsafe-dictionary-type, anti-slop/no-runtime-typeof, anti-slop/no-known-value-widening -- Agent preview requests arrive as untrusted MCP JSON and return JSON evidence records. */
/**
 * Compact audio inspection and listening for agents, up to 60 seconds per call,
 * for either the composed timeline mix or a raw source file. Defaults to
 * structured sound facts without audio bytes (set include_audio true to receive
 * compact mono audio): transcript words, loudness per second, silences, and
 * cached possible_music and possible_applause when `audio_analyze` has already
 * measured the source.
 */
import { ALL_FORMATS, BlobSource, Input } from 'mediabunny';
import { ensureAc3DecoderForCodec, type MediaMetadata } from '@openpost/editor-shared/media';
import {
	MIX_CHANNELS,
	MIX_SAMPLE_RATE,
	mixAudioWindows
} from '#lib/video-editor/audio/bounded-audio-mixer.ts';
import { mixChannelsSync } from '#lib/video-editor/audio/channel-mix.ts';
import { LoudnessMeter } from '#lib/video-editor/audio/loudness.ts';
import { AbsolutePhaseResampler } from '#lib/video-editor/audio/sample-rate-converter.ts';
import { audioBlocks } from '#lib/video-editor/audio/source-analysis/audio-blocks.ts';
import { quietRanges } from '#lib/video-editor/audio/source-analysis/source-audio.ts';
import { AAC_FRAME_SAMPLES, AacLcEncoder } from '#lib/video-editor/media/aac-lc-encoder.ts';
import { resolveMediaBlob } from '#lib/video-editor/media/import.svelte.ts';
import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
import {
	applyMixEntryGain,
	masterBusGain,
	planNestedMixdown,
	sliceMixEntries,
	type MixEntry
} from '#lib/video-editor/media/render-plan.ts';
import type { Project, TimelineItem } from '#lib/video-editor/project/types.ts';
import { sourceFrameToTimelineOffset } from '#lib/video-editor/timeline/source-time-map.ts';
import {
	getSourceTranscript,
	sourceTranscriptMatchesMedia,
	type SourceTranscriptStorage
} from '#lib/video-editor/workspace-fs/source-transcripts.ts';
import { readCachedAudioAnalysis } from './audio-analysis-jobs';
import { EditorAgentOperationError } from './browser-relay';
import { rangePairs, round } from './analysis-jobs';
import { AUDIO_PREVIEW_MAX_BYTES, encodeEditorAudioBytes } from './preview';

export const MAX_AUDIO_PREVIEW_SECONDS = 60;
/** Leave headroom below the 1 MB audio cap so base64 + JSON facts stay well inside the 2 MB relay limit. */
const SAFE_AUDIO_BYTES = 980_000;
const WAV_HEADER_BYTES = 44;
const WAV_RATES = [16_000, 12_000, 8_000] as const;
const AAC_SAMPLE_RATE = 24_000;
const AAC_BITRATE = 48_000;
const QUIET_BELOW_LOUDNESS_LU = 20;
const QUIET_FLOOR_LUFS = -60;
const MAX_TRANSCRIPT_WORDS = 300;

export type AudioPreviewFormat = 'auto' | 'wav' | 'aac';

interface AudioFacts {
	integrated_lufs: number | null;
	true_peak_dbtp: number | null;
	loudness_per_second_lufs: number[];
	silences: Array<[number, number]>;
}

/** Pick the highest mono PCM WAV sample rate that fits `durationSeconds` inside `SAFE_AUDIO_BYTES`. */
export function chooseMonoWavRate(durationSeconds: number): number {
	const budgetBytes = SAFE_AUDIO_BYTES - WAV_HEADER_BYTES;
	for (const rate of WAV_RATES) {
		if (Math.ceil(durationSeconds * rate) * 2 <= budgetBytes) return rate;
	}
	return WAV_RATES.at(-1)!;
}

/** Encode mono float samples (-1..1) as compact 16-bit PCM WAV bytes. */
export function encodeMonoPcm16Wav(samples: Float32Array, sampleRate: number): Uint8Array {
	const dataBytes = samples.length * 2;
	const out = new Uint8Array(WAV_HEADER_BYTES + dataBytes);
	const view = new DataView(out.buffer);
	const writeAscii = (offset: number, text: string) => {
		for (let i = 0; i < text.length; i++) out[offset + i] = text.charCodeAt(i);
	};
	writeAscii(0, 'RIFF');
	view.setUint32(4, 36 + dataBytes, true);
	writeAscii(8, 'WAVE');
	writeAscii(12, 'fmt ');
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true); // PCM
	view.setUint16(22, 1, true); // mono
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, sampleRate * 2, true);
	view.setUint16(32, 2, true);
	view.setUint16(34, 16, true);
	writeAscii(36, 'data');
	view.setUint32(40, dataBytes, true);
	for (let index = 0; index < samples.length; index++) {
		const clamped = Math.max(-1, Math.min(1, samples[index]!));
		view.setInt16(WAV_HEADER_BYTES + index * 2, Math.round(clamped * 32767), true);
	}
	return out;
}

/** Encode mono float samples at `AAC_SAMPLE_RATE` into an ADTS AAC stream. */
export function encodeMonoAacAdts(samples: Float32Array, sampleRate = AAC_SAMPLE_RATE): Uint8Array {
	const encoder = new AacLcEncoder({
		sampleRate,
		numberOfChannels: 1,
		bitrate: AAC_BITRATE,
		adts: true
	});
	const chunks: Uint8Array[] = [];
	let total = 0;
	const block = [new Float32Array(AAC_FRAME_SAMPLES)];
	for (let offset = 0; offset < samples.length; offset += AAC_FRAME_SAMPLES) {
		const slice = samples.subarray(offset, Math.min(samples.length, offset + AAC_FRAME_SAMPLES));
		block[0]!.fill(0);
		block[0]!.set(slice, 0);
		const packet = encoder.encodeBlock(block, 0);
		if (packet) {
			chunks.push(packet);
			total += packet.length;
		}
	}
	for (const packet of encoder.flush()) {
		chunks.push(packet);
		total += packet.length;
	}
	const out = new Uint8Array(total);
	let cursor = 0;
	for (const chunk of chunks) {
		out.set(chunk, cursor);
		cursor += chunk.length;
	}
	return out;
}

function concatFloat32(parts: readonly Float32Array[]): Float32Array {
	const total = parts.reduce((sum, part) => sum + part.length, 0);
	const merged = new Float32Array(total);
	let offset = 0;
	for (const part of parts) {
		merged.set(part, offset);
		offset += part.length;
	}
	return merged;
}

/** Measure full-rate loudness, per-second curve and silences while downsampling mono audio for transfer. */
class PreviewAudioCollector {
	private readonly meter: LoudnessMeter;
	private readonly resampler: AbsolutePhaseResampler | null;
	private readonly chunks: Float32Array[] = [];
	private readonly includeAudio: boolean;

	constructor(
		sourceSampleRate: number,
		channelCount: number,
		readonly targetSampleRate: number,
		includeAudio: boolean
	) {
		this.meter = new LoudnessMeter(sourceSampleRate, channelCount, { truePeak: true });
		this.includeAudio = includeAudio;
		this.resampler =
			includeAudio && sourceSampleRate !== targetSampleRate
				? new AbsolutePhaseResampler(sourceSampleRate, targetSampleRate)
				: null;
	}

	push(channels: Float32Array[], isLast = false): void {
		this.meter.push(channels);
		if (!this.includeAudio) return;
		const mono = mixChannelsSync(channels);
		const resampled = this.resampler ? this.resampler.processChunk(mono, isLast) : mono;
		if (resampled.length > 0) this.chunks.push(resampled);
	}

	finish(startSeconds: number, endSeconds: number): { mono: Float32Array; facts: AudioFacts } {
		if (this.includeAudio && this.resampler) {
			const tail = this.resampler.processChunk(new Float32Array(0), true);
			if (tail.length > 0) this.chunks.push(tail);
		}
		const integrated = this.meter.integratedLoudness();
		const truePeak = this.meter.truePeakDb();
		const loud = Number.isFinite(integrated);
		const quietBelow = Math.max(
			QUIET_FLOOR_LUFS,
			loud ? integrated - QUIET_BELOW_LOUDNESS_LU : QUIET_FLOOR_LUFS
		);
		const steps100ms = this.meter.levels(1);
		const perSecond = this.meter
			.levels(10)
			.map((level) => (Number.isFinite(level) ? Math.max(-90, round(level, 1)) : -90));
		const { silences } = quietRanges(steps100ms, quietBelow, {
			start: startSeconds,
			end: endSeconds
		});
		return {
			mono: this.includeAudio ? concatFloat32(this.chunks) : new Float32Array(0),
			facts: {
				integrated_lufs: loud ? round(integrated, 1) : null,
				true_peak_dbtp: Number.isFinite(truePeak) ? round(truePeak, 1) : null,
				loudness_per_second_lufs: perSecond,
				silences: rangePairs(silences)
			}
		};
	}
}

function parseFormat(raw: unknown): AudioPreviewFormat {
	if (raw === undefined || raw === 'auto') return 'auto';
	if (raw === 'wav' || raw === 'aac') return raw;
	throw new EditorAgentOperationError('invalid_operation', 'format must be auto, wav or aac');
}

function clipRangesToWindow(
	ranges: ReadonlyArray<{ start: number; end: number }>,
	start: number,
	end: number
): Array<{ start: number; end: number }> {
	const clipped: Array<{ start: number; end: number }> = [];
	for (const range of ranges) {
		const from = Math.max(start, range.start);
		const to = Math.min(end, range.end);
		if (to > from + 0.05) clipped.push({ start: from, end: to });
	}
	return clipped;
}

function entriesWithAudioSources(entries: MixEntry[]): MixEntry[] {
	return entries.filter((entry) => {
		const media = mediaPool.get(entry.mediaId);
		if (!media) return true;
		return (
			media.audioCodecSupported !== false &&
			(Boolean(media.audioCodec) || media.tags.includes('audio'))
		);
	});
}

async function gatherSourceNonHearingEvidence(
	media: MediaMetadata,
	startSeconds: number,
	endSeconds: number,
	storage: SourceTranscriptStorage
) {
	const measured: string[] = [
		'loudness_per_second_lufs',
		'integrated_lufs',
		'true_peak_dbtp',
		'silences'
	];
	const unmeasured: string[] = [];

	const transcript = await getSourceTranscript(media.id, storage).catch(() => null);
	const validTranscript =
		transcript && sourceTranscriptMatchesMedia(transcript, media) ? transcript : null;
	let transcriptRecord: Record<string, unknown>;
	if (validTranscript) {
		measured.push('transcript');
		const inRange = validTranscript.words.filter(
			(word) => word.endSeconds > startSeconds && word.startSeconds < endSeconds
		);
		transcriptRecord = {
			status: 'available',
			word_count: inRange.length,
			truncated: inRange.length > MAX_TRANSCRIPT_WORDS,
			text: inRange
				.slice(0, MAX_TRANSCRIPT_WORDS)
				.map((word) => word.text)
				.join(' '),
			words: inRange.slice(0, MAX_TRANSCRIPT_WORDS).map((word) => ({
				text: word.text,
				start_seconds: round(word.startSeconds, 2),
				end_seconds: round(word.endSeconds, 2)
			}))
		};
	} else {
		unmeasured.push('transcript (run media_analyze or speech.transcribe first)');
		transcriptRecord = { status: 'unavailable', words: [], text: '' };
	}

	const cachedAudio = await readCachedAudioAnalysis(media);
	let eventsRecord: Record<string, unknown>;
	if (cachedAudio?.events) {
		measured.push('possible_music', 'possible_applause');
		eventsRecord = {
			status: 'available',
			possible_music: rangePairs(
				clipRangesToWindow(cachedAudio.events.possibleMusic ?? [], startSeconds, endSeconds)
			),
			possible_applause: rangePairs(
				clipRangesToWindow(cachedAudio.events.possibleApplause ?? [], startSeconds, endSeconds)
			)
		};
	} else {
		unmeasured.push('audio_events (run audio_analyze first for possible music and applause)');
		eventsRecord = { status: 'unavailable', possible_music: [], possible_applause: [] };
	}

	return { transcriptRecord, eventsRecord, measured, unmeasured };
}

async function gatherTimelineNonHearingEvidence(
	items: readonly TimelineItem[],
	fps: number,
	startFrame: number,
	endFrame: number,
	storage: SourceTranscriptStorage
) {
	const startSeconds = startFrame / fps;
	const endSeconds = endFrame / fps;
	const measured: string[] = [
		'loudness_per_second_lufs',
		'integrated_lufs',
		'true_peak_dbtp',
		'silences'
	];
	const unmeasured: string[] = [];

	const overlapping = items.filter(
		(item) =>
			!item.disabled &&
			(item.type === 'video' || item.type === 'audio') &&
			Boolean(item.mediaId) &&
			item.from < endFrame &&
			item.from + item.durationInFrames > startFrame
	);

	const words: Array<{
		text: string;
		start_seconds: number;
		end_seconds: number;
		item_id: string;
	}> = [];
	const possibleMusic: Array<{ start: number; end: number }> = [];
	const possibleApplause: Array<{ start: number; end: number }> = [];

	let transcriptHits = 0;
	let transcriptMisses = 0;
	let eventHits = 0;
	let eventMisses = 0;

	const seenMediaTranscript = new Map<string, Awaited<ReturnType<typeof getSourceTranscript>>>();
	const seenMediaAudio = new Map<string, Awaited<ReturnType<typeof readCachedAudioAnalysis>>>();

	for (const item of overlapping) {
		const media = item.mediaId ? mediaPool.get(item.mediaId) : undefined;
		if (!media || media.hasAudio === false) continue;

		if (!seenMediaTranscript.has(media.id)) {
			seenMediaTranscript.set(
				media.id,
				await getSourceTranscript(media.id, storage).catch(() => null)
			);
		}
		const transcript = seenMediaTranscript.get(media.id);
		const validTranscript =
			transcript && sourceTranscriptMatchesMedia(transcript, media) ? transcript : null;
		const sourceFps = item.sourceFps || fps;

		if (validTranscript) {
			transcriptHits++;
			for (const word of validTranscript.words) {
				const startOffset = sourceFrameToTimelineOffset(item, word.startSeconds * sourceFps, fps);
				const endOffset = sourceFrameToTimelineOffset(item, word.endSeconds * sourceFps, fps);
				const clipStart = Math.min(startOffset, endOffset);
				const clipEnd = Math.max(startOffset, endOffset);
				if (clipEnd <= 0 || clipStart >= item.durationInFrames) continue;
				const timelineStart = (item.from + Math.max(0, clipStart)) / fps;
				const timelineEnd = (item.from + Math.min(item.durationInFrames, clipEnd)) / fps;
				if (timelineEnd <= startSeconds || timelineStart >= endSeconds) continue;
				words.push({
					text: word.text,
					start_seconds: round(Math.max(startSeconds, timelineStart), 2),
					end_seconds: round(Math.min(endSeconds, timelineEnd), 2),
					item_id: item.id
				});
			}
		} else {
			transcriptMisses++;
		}

		if (!seenMediaAudio.has(media.id)) {
			seenMediaAudio.set(media.id, await readCachedAudioAnalysis(media));
		}
		const cachedAudio = seenMediaAudio.get(media.id);
		if (cachedAudio?.events) {
			eventHits++;
			const mapEventRanges = (
				ranges: ReadonlyArray<{ start: number; end: number }>,
				target: Array<{ start: number; end: number }>
			) => {
				for (const range of ranges) {
					const startOffset = sourceFrameToTimelineOffset(item, range.start * sourceFps, fps);
					const endOffset = sourceFrameToTimelineOffset(item, range.end * sourceFps, fps);
					const clipStart = Math.min(startOffset, endOffset);
					const clipEnd = Math.max(startOffset, endOffset);
					if (clipEnd <= 0 || clipStart >= item.durationInFrames) continue;
					const tStart = Math.max(startSeconds, (item.from + Math.max(0, clipStart)) / fps);
					const tEnd = Math.min(
						endSeconds,
						(item.from + Math.min(item.durationInFrames, clipEnd)) / fps
					);
					if (tEnd > tStart + 0.05) target.push({ start: tStart, end: tEnd });
				}
			};
			mapEventRanges(cachedAudio.events.possibleMusic ?? [], possibleMusic);
			mapEventRanges(cachedAudio.events.possibleApplause ?? [], possibleApplause);
		} else {
			eventMisses++;
		}
	}

	words.sort((left, right) => left.start_seconds - right.start_seconds);

	if (transcriptHits > 0) measured.push('transcript');
	if (transcriptMisses > 0) {
		unmeasured.push(
			transcriptHits > 0
				? `transcript (${transcriptMisses} overlapping clip(s) have no cached transcript)`
				: 'transcript (run media_analyze or speech.transcribe first)'
		);
	}
	if (eventHits > 0) measured.push('possible_music', 'possible_applause');
	if (eventMisses > 0) {
		unmeasured.push(
			eventHits > 0
				? `audio_events (${eventMisses} overlapping clip(s) not measured by audio_analyze yet)`
				: 'audio_events (run audio_analyze first for possible music and applause)'
		);
	}

	const transcriptStatus =
		transcriptHits === 0 ? 'unavailable' : transcriptMisses > 0 ? 'partial' : 'available';
	const eventsStatus = eventHits === 0 ? 'unavailable' : eventMisses > 0 ? 'partial' : 'available';

	return {
		transcriptRecord: {
			status: transcriptStatus,
			word_count: words.length,
			truncated: words.length > MAX_TRANSCRIPT_WORDS,
			text: words
				.slice(0, MAX_TRANSCRIPT_WORDS)
				.map((word) => word.text)
				.join(' '),
			words: words.slice(0, MAX_TRANSCRIPT_WORDS)
		},
		eventsRecord: {
			status: eventsStatus,
			possible_music: rangePairs(possibleMusic),
			possible_applause: rangePairs(possibleApplause)
		},
		measured,
		unmeasured
	};
}

function encodePreviewPayload(
	mono: Float32Array,
	sampleRate: number,
	format: AudioPreviewFormat
): Record<string, unknown> {
	if (format === 'aac') {
		const aac = encodeMonoAacAdts(mono, sampleRate);
		if (aac.length <= AUDIO_PREVIEW_MAX_BYTES) {
			return {
				...encodeEditorAudioBytes(aac, 'audio/aac'),
				channels: 1,
				sample_rate_hz: sampleRate,
				bitrate_kbps: Math.round(AAC_BITRATE / 1000)
			};
		}
	}
	const wav = encodeMonoPcm16Wav(mono, sampleRate);
	return {
		...encodeEditorAudioBytes(wav, 'audio/wav'),
		channels: 1,
		sample_rate_hz: sampleRate,
		bitrate_kbps: Math.round((sampleRate * 16) / 1000)
	};
}

export async function renderSourceAudioPreview(
	media: MediaMetadata,
	args: Record<string, unknown>,
	revision: string,
	storage: SourceTranscriptStorage
): Promise<Record<string, unknown>> {
	if (media.hasAudio === false || media.audioCodecSupported === false)
		throw new EditorAgentOperationError('no_audio', `Media ${media.id} has no decodable audio`);
	const format = parseFormat(args.format);
	const includeAudio = args.include_audio === true;
	const startSeconds = args.start_seconds === undefined ? 0 : Number(args.start_seconds);
	if (!Number.isFinite(startSeconds) || startSeconds < 0)
		throw new EditorAgentOperationError('invalid_operation', 'start_seconds must be nonnegative');

	const blob = await resolveMediaBlob(media);
	const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) });
	try {
		const track = await input.getPrimaryAudioTrack();
		if (!track)
			throw new EditorAgentOperationError('no_audio', `Media ${media.id} has no audio track`);
		await ensureAc3DecoderForCodec(track.codec);
		const duration = media.duration > 0 ? media.duration : await track.computeDuration();
		const requestedEnd =
			args.end_seconds === undefined ? duration : Math.min(duration, Number(args.end_seconds));
		if (!Number.isFinite(requestedEnd) || requestedEnd <= startSeconds)
			throw new EditorAgentOperationError(
				'invalid_operation',
				`end_seconds must be greater than start_seconds and within 0 to ${round(duration, 2)}`
			);

		const deliveredEnd = Math.min(requestedEnd, startSeconds + MAX_AUDIO_PREVIEW_SECONDS);
		const deliveredDuration = deliveredEnd - startSeconds;
		const truncated = deliveredEnd < requestedEnd - 1e-3;
		const targetRate = format === 'aac' ? AAC_SAMPLE_RATE : chooseMonoWavRate(deliveredDuration);

		let collector: PreviewAudioCollector | null = null;
		for await (const { channels, sampleRate } of audioBlocks(
			track,
			{ start: startSeconds, end: deliveredEnd },
			(rate) => rate
		)) {
			collector ??= new PreviewAudioCollector(
				sampleRate,
				channels.length,
				targetRate,
				includeAudio
			);
			collector.push(channels);
		}
		if (!collector)
			throw new EditorAgentOperationError('no_audio', 'The requested source range has no audio');

		const { mono, facts } = collector.finish(startSeconds, deliveredEnd);
		const evidence = await gatherSourceNonHearingEvidence(
			media,
			startSeconds,
			deliveredEnd,
			storage
		);
		const audioPayload = includeAudio
			? encodePreviewPayload(mono, targetRate, format)
			: {
					audio_omitted: true,
					audio_note: 'Set include_audio true if you can play audio.'
				};

		return {
			media_id: media.id,
			revision,
			start_seconds: round(startSeconds, 3),
			end_seconds: round(deliveredEnd, 3),
			requested_end_seconds: round(requestedEnd, 3),
			duration_seconds: round(deliveredDuration, 3),
			truncated,
			...(truncated && {
				next: {
					media_id: media.id,
					start_seconds: round(deliveredEnd, 3),
					end_seconds: round(requestedEnd, 3)
				}
			}),
			provenance: 'decoded source audio, before timeline composition',
			...facts,
			transcript: evidence.transcriptRecord,
			audio_events: evidence.eventsRecord,
			measured: evidence.measured,
			unmeasured: evidence.unmeasured,
			...audioPayload
		};
	} finally {
		input.dispose?.();
	}
}

export async function renderTimelineAudioPreview(
	project: Project,
	durationInFrames: number,
	sequenceId: string,
	args: Record<string, unknown>,
	revision: string,
	storage: SourceTranscriptStorage
): Promise<Record<string, unknown>> {
	const fps = project.metadata.fps;
	const startFrame = Number(args.start_frame);
	const requestedEndFrame = Number(args.end_frame);
	if (
		!Number.isSafeInteger(startFrame) ||
		startFrame < 0 ||
		!Number.isSafeInteger(requestedEndFrame) ||
		requestedEndFrame <= startFrame ||
		requestedEndFrame > durationInFrames
	) {
		throw new EditorAgentOperationError(
			'invalid_operation',
			'start_frame and end_frame must be integer frames within the active sequence'
		);
	}
	const format = parseFormat(args.format);
	const includeAudio = args.include_audio === true;
	const maxFrames = Math.max(1, Math.floor(MAX_AUDIO_PREVIEW_SECONDS * fps));
	const deliveredEndFrame = Math.min(requestedEndFrame, startFrame + maxFrames);
	const truncated = deliveredEndFrame < requestedEndFrame;
	const startSeconds = startFrame / fps;
	const deliveredEndSeconds = deliveredEndFrame / fps;
	const deliveredDuration = deliveredEndSeconds - startSeconds;

	const timeline = project.timeline;
	const entries = entriesWithAudioSources(
		sliceMixEntries(
			applyMixEntryGain(
				planNestedMixdown(
					timeline?.items ?? [],
					timeline?.tracks ?? [],
					fps,
					timeline?.transitions ?? [],
					timeline?.compositions ?? [],
					new Set(),
					timeline?.busAudioEq
				),
				masterBusGain(timeline)
			),
			startSeconds,
			deliveredEndSeconds
		)
	);
	if (entries.length === 0)
		throw new EditorAgentOperationError('no_audio', 'The requested range has no audible mix');

	const targetRate = format === 'aac' ? AAC_SAMPLE_RATE : chooseMonoWavRate(deliveredDuration);
	const collector = new PreviewAudioCollector(
		MIX_SAMPLE_RATE,
		MIX_CHANNELS,
		targetRate,
		includeAudio
	);
	for await (const { samples } of mixAudioWindows(entries, deliveredDuration)) {
		collector.push(samples);
	}
	const { mono, facts } = collector.finish(startSeconds, deliveredEndSeconds);
	const evidence = await gatherTimelineNonHearingEvidence(
		timeline?.items ?? [],
		fps,
		startFrame,
		deliveredEndFrame,
		storage
	);
	const audioPayload = includeAudio
		? encodePreviewPayload(mono, targetRate, format)
		: {
				audio_omitted: true,
				audio_note: 'Set include_audio true if you can play audio.'
			};

	return {
		project_id: project.id,
		sequence_id: sequenceId,
		revision,
		start_frame: startFrame,
		end_frame: deliveredEndFrame,
		requested_end_frame: requestedEndFrame,
		fps,
		start_seconds: round(startSeconds, 3),
		end_seconds: round(deliveredEndSeconds, 3),
		duration_seconds: round(deliveredDuration, 3),
		truncated,
		...(truncated && {
			next: {
				start_frame: deliveredEndFrame,
				end_frame: requestedEndFrame
			}
		}),
		provenance: 'composited timeline audio export renderer',
		...facts,
		transcript: evidence.transcriptRecord,
		audio_events: evidence.eventsRecord,
		measured: evidence.measured,
		unmeasured: evidence.unmeasured,
		...audioPayload
	};
}
