/**
 * What Enhance voice does between the clips of a recording: cuts blend over a few milliseconds
 * instead of stepping, and short gaps play the recording's own room instead of dropping to
 * digital silence. Pure: it only plans mix entries.
 */
import { needsTimeStretch } from './micro-speed';
import type { MixEntry } from '../media/mix-types';
import type { VoiceProfile } from './voice-stage';

/** Half of the blend over a cut. Longer would blur the first sound of a word. */
const HALF_BLEND_SECONDS = 0.004;
const ROOM_BLEND_SECONDS = 0.04;
/** A longer gap is a break in the talk, which stays as it was edited. */
const MAX_ROOM_SECONDS = 10;
const SAME_PLACE_SECONDS = 0.0005;

const end = (entry: MixEntry) => entry.whenSeconds + entry.durationSeconds;

/** Entries whose source runs one second per second, so either end can reach further into it. */
function canReach(entry: MixEntry): boolean {
	return (
		entry.voice !== undefined &&
		!entry.reversed &&
		!entry.playbackRateCurve?.length &&
		entry.playbackRate === 1 &&
		!needsTimeStretch(entry.playbackRate) &&
		entry.pitchShiftSemitones === 0
	);
}

function continues(left: MixEntry, right: MixEntry): boolean {
	return (
		left.mediaId === right.mediaId &&
		left.audioStreamIndex === right.audioStreamIndex &&
		Math.abs(left.sourceOffsetSeconds + left.durationSeconds - right.sourceOffsetSeconds) <
			SAME_PLACE_SECONDS
	);
}

function startEarlier(entry: MixEntry, seconds: number, blend: number): MixEntry {
	const whenSeconds = entry.whenSeconds - seconds;
	return {
		...entry,
		whenSeconds,
		sourceOffsetSeconds: entry.sourceOffsetSeconds - seconds,
		durationSeconds: entry.durationSeconds + seconds,
		transitionGainSpans: [
			...entry.transitionGainSpans,
			{ startSeconds: whenSeconds, durationSeconds: blend, isIncoming: true, dipToSilence: false }
		]
	};
}

function endLater(entry: MixEntry, seconds: number, blend: number): MixEntry {
	return {
		...entry,
		durationSeconds: entry.durationSeconds + seconds,
		transitionGainSpans: [
			...entry.transitionGainSpans,
			{
				startSeconds: end(entry) + seconds - blend,
				durationSeconds: blend,
				isIncoming: false,
				dipToSilence: false
			}
		]
	};
}

/** The recording's room from `from` to `to`, repeated as often as it takes. */
function roomEntries(
	voice: MixEntry,
	room: { start: number; end: number },
	from: number,
	to: number
): MixEntry[] {
	const volume = voice.gainPoints.at(-1)?.value ?? 1;
	const pieces: MixEntry[] = [];
	const longest = room.end - room.start - ROOM_BLEND_SECONDS;
	for (let start = from; start < to - SAME_PLACE_SECONDS; start += longest) {
		const stop = Math.min(to, start + longest);
		const lead = pieces.length > 0 ? ROOM_BLEND_SECONDS / 2 : HALF_BLEND_SECONDS;
		const trail = stop < to - SAME_PLACE_SECONDS ? ROOM_BLEND_SECONDS / 2 : HALF_BLEND_SECONDS;
		const piece: MixEntry = {
			...voice,
			itemId: `${voice.itemId}/room-${pieces.length}`,
			ducking: undefined,
			whenSeconds: start,
			sourceOffsetSeconds: room.start + ROOM_BLEND_SECONDS / 2,
			durationSeconds: stop - start,
			gainPoints: [{ whenSeconds: start, value: volume }],
			transitionGainSpans: []
		};
		pieces.push(endLater(startEarlier(piece, lead, 2 * lead), trail, 2 * trail));
	}
	return pieces;
}

export async function joinVoiceCuts(
	entries: readonly MixEntry[],
	profileOf: (entry: MixEntry) => Promise<VoiceProfile | undefined>
): Promise<MixEntry[]> {
	const result = [...entries];
	const lanes = Map.groupBy(
		entries.map((entry, index) => ({ entry, index })).filter(({ entry }) => entry.voice),
		({ entry }) => entry.trackId
	);
	for (const lane of lanes.values()) {
		lane.sort((left, right) => left.entry.whenSeconds - right.entry.whenSeconds);
		for (let position = 0; position < lane.length; position++) {
			const { entry: left, index: leftIndex } = lane[position]!;
			const next = lane[position + 1];
			if (!next) continue;
			const { entry: right, index: rightIndex } = next;
			const gap = right.whenSeconds - end(left);
			if (gap < -SAME_PLACE_SECONDS || gap > MAX_ROOM_SECONDS) continue;
			if (!canReach(left) || !canReach(right)) continue;
			// A transition already blends these clips.
			if (left.transitionGainSpans.length > 0 || right.transitionGainSpans.length > 0) continue;
			if (right.sourceOffsetSeconds < HALF_BLEND_SECONDS) continue;
			if (gap > SAME_PLACE_SECONDS) {
				const room = (await profileOf(left))?.room;
				if (!room) continue;
				result.push(...roomEntries(left, room, end(left), right.whenSeconds));
			} else if (continues(left, right)) continue;
			result[leftIndex] = endLater(result[leftIndex]!, HALF_BLEND_SECONDS, 2 * HALF_BLEND_SECONDS);
			result[rightIndex] = startEarlier(
				result[rightIndex]!,
				HALF_BLEND_SECONDS,
				2 * HALF_BLEND_SECONDS
			);
		}
	}
	return result;
}
