/** Splits the sound of a long export into packet ranges that separate workers mix and encode. */
import { isAudioEqStageActive } from '../audio/audio-eq';
import { getAudioEffectTailSeconds } from '../audio/audio-effects';
import { isNoiseReductionActive } from '../audio/audio-noise-reduction';
import { MIX_SAMPLE_RATE } from '../audio/bounded-audio-mixer';
import { samplePosition } from '../audio/mix-sources';
import { AAC_FRAME_SAMPLES } from './aac-lc-encoder';
import type { AudioSplicePiece } from './audio-packet-splice';
import type { MixEntry } from './mix-types';

/** An encoder that continues other packets makes this many before its first and drops them. */
export const SPLICE_WARMUP_PACKETS = 4;

export interface AudioPacketRange {
	firstPacket: number;
	endPacket: number;
}

export interface AudioPacketRangeOptions {
	/** Shortest range worth splitting onto another worker (defaults to 60 s). */
	minRangeSeconds?: number;
	/** Max seconds of an overlapping stateful clip to preroll from its true start (defaults to 15 s). */
	maxStatefulPrerollSeconds?: number;
}

/** A range shorter than this is not worth another worker. */
const MIN_RANGE_SECONDS = 60;
const DEFAULT_MAX_STATEFUL_PREROLL_SECONDS = 15;
/** Ducking and effects of a clip reach a little past its end. */
const BORDER_MARGIN_SECONDS = 5;
/** How far from an even share a border may lie. */
const BORDER_SEARCH_SHARE = 0.25;
/**
 * A clip is resampled from its own start. This many samples later, 44.1 kHz and the other usual
 * rates are at a whole sample again, so a mix that starts there gets the same values.
 */
const RESAMPLING_PERIOD = 960;
/** Both sides of a border use this window shape (KBD), or their halves would not add up. */
const BORDER_WINDOW_SHAPE = 1;

function isSimpleUnityClip(entry: MixEntry): boolean {
	return (
		entry.playbackRate === 1 &&
		!entry.playbackRateCurve?.length &&
		entry.pitchShiftSemitones === 0 &&
		!entry.reversed &&
		!entry.ducking
	);
}

function isStatelessClip(entry: MixEntry): boolean {
	return (
		!entry.voice &&
		!entry.loudness &&
		!isNoiseReductionActive(entry.noiseReduction) &&
		!entry.audioEqStages.some(isAudioEqStageActive) &&
		entry.audioEffects.length === 0
	);
}

/**
 * Evaluate whether `entry` can cleanly start at `sample` (the warmup boundary of a new range).
 * Returns `-1` when the boundary is disallowed, `0` when no stateful preroll is required, or the
 * positive preroll sample count needed to warm a crossing stateful clip from its true start.
 */
function entryBoundaryPreroll(
	entry: MixEntry,
	sample: number,
	seconds: number,
	maxStatefulPrerollSamples: number
): number {
	if (!isSimpleUnityClip(entry)) {
		return entry.whenSeconds > seconds + BORDER_MARGIN_SECONDS ||
			entry.whenSeconds + entry.durationSeconds < seconds - BORDER_MARGIN_SECONDS
			? 0
			: -1;
	}

	const entryStartSample = Math.floor(samplePosition(entry.whenSeconds, MIX_SAMPLE_RATE));
	const tailSamples = Math.ceil(
		samplePosition(getAudioEffectTailSeconds(entry.audioEffects), MIX_SAMPLE_RATE)
	);
	const entryEndSample =
		entryStartSample +
		Math.ceil(samplePosition(entry.durationSeconds, MIX_SAMPLE_RATE)) +
		tailSamples;

	if (entryEndSample <= sample || entryStartSample >= sample) {
		return 0;
	}

	if (isStatelessClip(entry)) {
		const skipped = sample - samplePosition(entry.whenSeconds, MIX_SAMPLE_RATE);
		return (entry.tone ? Number.isInteger(skipped) : skipped % RESAMPLING_PERIOD === 0) ? 0 : -1;
	}

	// Stateful clip (voice / EQ / NR / effects / loudness) crossing the border: allowed when its
	// recording loudness is already known and we can run it within the preroll budget. Position-
	// invariant Enhance voice v2 clips (without legacy NR or stateful effects) only need 2 s warmup.
	if (entry.loudness && entry.loudness.recordingLufs === undefined) return -1;
	const preroll = sample - entryStartSample;
	if (
		entry.voice &&
		!isNoiseReductionActive(entry.noiseReduction) &&
		entry.audioEffects.length === 0
	) {
		return Math.min(preroll, Math.round(2 * MIX_SAMPLE_RATE));
	}
	return preroll >= 0 && preroll <= maxStatefulPrerollSamples ? preroll : -1;
}

/** The packets of the whole sound. The encoder is one packet behind its input. */
export function audioPacketCount(durationSeconds: number): number {
	const samples = Math.ceil(samplePosition(durationSeconds, MIX_SAMPLE_RATE));
	return Math.ceil(samples / AAC_FRAME_SAMPLES) + 1;
}

/** At most `count` ranges. A border needs a place where the sound of every clip can start. */
export function audioPacketRanges(
	entries: readonly MixEntry[],
	durationSeconds: number,
	count: number,
	options?: AudioPacketRangeOptions
): AudioPacketRange[] {
	const packets = audioPacketCount(durationSeconds);
	const minRangeSeconds = Math.max(1, options?.minRangeSeconds ?? MIN_RANGE_SECONDS);
	const maxStatefulPrerollSamples = Math.max(
		0,
		Math.round(
			(options?.maxStatefulPrerollSeconds ?? DEFAULT_MAX_STATEFUL_PREROLL_SECONDS) * MIX_SAMPLE_RATE
		)
	);
	const most = Math.max(1, Math.min(count, Math.floor(durationSeconds / minRangeSeconds)));

	const borderPreroll = (packet: number): number => {
		// The range's encoder starts a few packets early to settle.
		const sample = (packet - SPLICE_WARMUP_PACKETS) * AAC_FRAME_SAMPLES;
		if (sample < 0) return -1;
		const seconds = sample / MIX_SAMPLE_RATE;
		let totalPreroll = 0;
		for (const entry of entries) {
			const preroll = entryBoundaryPreroll(entry, sample, seconds, maxStatefulPrerollSamples);
			if (preroll < 0) return -1;
			totalPreroll += preroll;
		}
		return totalPreroll;
	};

	const borders: number[] = [];
	for (let index = 1; index < most; index++) {
		const even = Math.round((packets * index) / most);
		const last = Math.min(packets - 1, even + Math.floor((packets / most) * BORDER_SEARCH_SHARE));
		let bestPacket = -1;
		let bestPreroll = Number.POSITIVE_INFINITY;
		for (let packet = even; packet < last; packet++) {
			const preroll = borderPreroll(packet);
			if (preroll < 0) continue;
			if (preroll === 0) {
				bestPacket = packet;
				break;
			}
			if (preroll < bestPreroll) {
				bestPreroll = preroll;
				bestPacket = packet;
			}
		}
		if (bestPacket >= 0 && (borders.length === 0 || bestPacket > borders[borders.length - 1]!)) {
			borders.push(bestPacket);
		}
	}
	return [0, ...borders].map((firstPacket, index) => ({
		firstPacket,
		endPacket: borders[index] ?? packets
	}));
}

/** The parts of these pieces inside a range, which is encoded without knowing the others. */
export function piecesInRange(
	pieces: readonly AudioSplicePiece[],
	range: AudioPacketRange
): AudioSplicePiece[] {
	return pieces.flatMap((piece): AudioSplicePiece[] => {
		const firstPacket = Math.max(piece.firstPacket, range.firstPacket);
		const endPacket = Math.min(piece.endPacket, range.endPacket);
		if (firstPacket >= endPacket) return [];
		const skipped = firstPacket - piece.firstPacket;
		if (piece.kind === 'copy') {
			return [
				{
					...piece,
					firstPacket,
					endPacket,
					sourceFirstPacket: piece.sourceFirstPacket + skipped,
					sourceFirstSample: piece.sourceFirstSample + skipped * AAC_FRAME_SAMPLES
				}
			];
		}
		return [
			{
				kind: 'encode',
				firstPacket,
				endPacket,
				prevCopiedWindowShape: skipped > 0 ? BORDER_WINDOW_SHAPE : piece.prevCopiedWindowShape,
				nextCopiedPrevWindowShape:
					endPacket < piece.endPacket ? BORDER_WINDOW_SHAPE : piece.nextCopiedPrevWindowShape
			}
		];
	});
}
