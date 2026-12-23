/** Splits the sound of a long export into packet ranges that separate workers mix and encode. */
import { isAudioEqStageActive } from '../audio/audio-eq';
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

/** A range shorter than this is not worth another worker. */
const MIN_RANGE_SECONDS = 60;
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

/** Whether a clip's sound from this sample on is the same when nothing before it was processed. */
function startsAt(entry: MixEntry, sample: number): boolean {
	const skipped = sample - samplePosition(entry.whenSeconds, MIX_SAMPLE_RATE);
	return (
		(entry.tone ? Number.isInteger(skipped) : skipped % RESAMPLING_PERIOD === 0) &&
		entry.playbackRate === 1 &&
		!entry.playbackRateCurve?.length &&
		entry.pitchShiftSemitones === 0 &&
		!entry.reversed &&
		!entry.loudness &&
		!isNoiseReductionActive(entry.noiseReduction) &&
		!entry.ducking &&
		!entry.audioEqStages.some(isAudioEqStageActive) &&
		entry.audioEffects.length === 0
	);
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
	count: number
): AudioPacketRange[] {
	const packets = audioPacketCount(durationSeconds);
	const most = Math.max(1, Math.min(count, Math.floor(durationSeconds / MIN_RANGE_SECONDS)));
	const canStart = (packet: number): boolean => {
		// The range's encoder starts a few packets early to settle.
		const sample = (packet - SPLICE_WARMUP_PACKETS) * AAC_FRAME_SAMPLES;
		const seconds = sample / MIX_SAMPLE_RATE;
		return entries.every(
			(entry) =>
				entry.whenSeconds > seconds + BORDER_MARGIN_SECONDS ||
				entry.whenSeconds + entry.durationSeconds < seconds - BORDER_MARGIN_SECONDS ||
				startsAt(entry, sample)
		);
	};
	const borders: number[] = [];
	for (let index = 1; index < most; index++) {
		const even = Math.round((packets * index) / most);
		const last = even + Math.floor((packets / most) * BORDER_SEARCH_SHARE);
		for (let packet = even; packet < last; packet++) {
			if (!canStart(packet)) continue;
			borders.push(packet);
			break;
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
