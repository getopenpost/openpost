/**
 * One loudness for all the pieces of a recording.
 *
 * Cutting a talk leaves many short clips of the same voice. Bringing each to the target by itself
 * would turn a quiet sentence up, a loud one down and a breath into noise, so the level would jump
 * at every cut. Pieces of one recording with the same processing therefore share the loudness
 * they have together, and with it one gain.
 */
import type { TimelineItem } from '../project/types';
import { itemRecordingKey } from './loudness-key';

export interface LoudnessPiece {
	lufs: number;
	seconds: number;
}

/** Pieces this far below the rest are breaths and room noise, as in the BS.1770 relative gate. */
const RELATIVE_GATE_LU = 10;

function energyMean(pieces: readonly LoudnessPiece[]): number {
	const seconds = pieces.reduce((sum, piece) => sum + piece.seconds, 0);
	const energy = pieces.reduce((sum, piece) => sum + piece.seconds * 10 ** (piece.lufs / 10), 0);
	return seconds > 0 ? 10 * Math.log10(energy / seconds) : Number.NEGATIVE_INFINITY;
}

/** Loudness of the pieces played one after the other. */
export function combinedLoudness(pieces: readonly LoudnessPiece[]): number {
	const heard = pieces.filter((piece) => Number.isFinite(piece.lufs) && piece.seconds > 0);
	const gate = energyMean(heard) - RELATIVE_GATE_LU;
	return energyMean(heard.filter((piece) => piece.lufs >= gate));
}

/**
 * The shared loudness of each clip's recording, by clip id. A recording is left out until at least
 * half of it is measured, so one stray piece never sets the level of all others.
 */
export function recordingLoudness(
	items: readonly TimelineItem[],
	measuredLufs: (item: TimelineItem) => number | undefined = (item) =>
		item.audioLoudness?.measuredLufs
): Map<string, number> {
	const recordings = Map.groupBy(
		items.filter((item) => item.audioLoudness && item.mediaId),
		itemRecordingKey
	);
	const result = new Map<string, number>();
	for (const pieces of recordings.values()) {
		const measured = pieces.flatMap((item) => {
			const lufs = measuredLufs(item);
			return lufs === undefined ? [] : [{ lufs, seconds: item.durationInFrames }];
		});
		const total = pieces.reduce((sum, item) => sum + item.durationInFrames, 0);
		if (measured.reduce((sum, piece) => sum + piece.seconds, 0) * 2 < total) continue;
		const lufs = combinedLoudness(measured);
		for (const item of pieces) result.set(item.id, lufs);
	}
	return result;
}
