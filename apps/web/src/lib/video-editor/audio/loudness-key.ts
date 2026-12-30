/**
 * Fingerprint of everything that changes a clip's processed audio before
 * loudness normalization: source range, timing, pitch, EQ (clip, track and
 * bus), the effect rack and noise reduction. A stored loudness measurement
 * is valid only while its key matches.
 */
import type { TimelineItem } from '../project/types';
import { getAudioEqSettings, resolveAudioEqSettings } from './audio-eq';
import { normalizeAudioEffects } from './audio-effects';
import { resolveNoiseReductionSettings } from './audio-noise-reduction';
import { getAudioPitchShiftSemitones } from './audio-pitch';
import type { AudioEqSettings } from './types';
import { voiceStageSettings } from './voice-enhance';

function fnv1a(text: string): string {
	let hash = 0x811c9dc5;
	for (let index = 0; index < text.length; index++) {
		hash ^= text.charCodeAt(index);
		hash = Math.imul(hash, 0x01000193);
	}
	return (hash >>> 0).toString(16).padStart(8, '0');
}

function eqKey(settings: AudioEqSettings | null | undefined) {
	return settings && settings.enabled !== false ? resolveAudioEqSettings(settings) : null;
}

/** Clips with the same key are pieces of one recording that go through the same processing. */
export function itemRecordingKey(item: TimelineItem): string {
	let key = recordingKeys.get(item);
	if (key === undefined) {
		key = recordingKeyOf(item);
		recordingKeys.set(item, key);
	}
	return key;
}

/** Timeline items are immutable, so a clip keeps its key until an edit replaces it. */
const recordingKeys = new WeakMap<TimelineItem, string>();

function recordingKeyOf(item: TimelineItem): string {
	const voice = voiceStageSettings(item);
	return fnv1a(
		JSON.stringify([
			item.mediaId,
			item.audioStreamIndex ?? null,
			getAudioPitchShiftSemitones(item),
			eqKey(getAudioEqSettings(item)),
			normalizeAudioEffects(item.audioEffects),
			resolveNoiseReductionSettings(item),
			...(voice ? [voice] : [])
		])
	);
}

export function itemLoudnessKey(
	item: TimelineItem,
	trackEq?: AudioEqSettings | null,
	busEq?: AudioEqSettings | null
): string {
	// An enhanced voice has one level for the whole recording, whatever part a clip plays.
	if (voiceStageSettings(item))
		return fnv1a(
			JSON.stringify([
				itemRecordingKey(item),
				eqKey(trackEq),
				eqKey(busEq),
				item.audioLoudness?.targetLufs,
				item.audioLoudness?.ceilingDb
			])
		);
	return fnv1a(
		JSON.stringify([
			item.mediaId,
			item.sourceStart ?? 0,
			item.sourceEnd ?? null,
			item.durationInFrames,
			item.speed ?? 1,
			item.speedRamp ?? null,
			item.isReversed === true,
			getAudioPitchShiftSemitones(item),
			eqKey(getAudioEqSettings(item)),
			eqKey(trackEq),
			eqKey(busEq),
			normalizeAudioEffects(item.audioEffects),
			resolveNoiseReductionSettings(item)
		])
	);
}
