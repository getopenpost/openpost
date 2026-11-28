/**
 * Enhance voice: one switch plus Strength over a fixed, editable speech
 * chain. Turning it on writes concrete settings into the clip's existing
 * EQ, effect rack, noise reduction and loudness fields, so the detailed
 * sections show (and can refine) exactly what it did, and preview and export
 * need no extra processing path.
 *
 * Chain at strength s (0 to 1):
 * - EQ: 80 Hz low cut, less mud around 300 Hz, presence around 2.4 kHz,
 *   a little air (Dialog lift and De-mud scaled by s).
 * - A gentle compressor at the head of the rack (about -18 dB, 3:1 at 0.6).
 * - Noise reduction (20 + 40 s).
 * - Loudness normalization to -14 LUFS integrated with a -1 dBTP limiter.
 */
import type { TimelineItem } from '../project/types';
import { buildTimelineEqPatchFromSettings, AUDIO_EQ_FIELD_KEYS } from './audio-eq-ui';
import {
	COMPRESSOR_RATIO_MAX,
	COMPRESSOR_THRESHOLD_MIN,
	createDefaultAudioEffect,
	type AudioEffect,
	type CompressorEffect
} from './audio-effects';
import { LOUDNESS_TARGET_LUFS, TRUE_PEAK_CEILING_DB } from './loudness';

export const ENHANCE_VOICE_DEFAULT_STRENGTH = 0.6;
/** Rack id of the compressor Enhance voice owns. */
const ENHANCE_VOICE_COMPRESSOR_ID = 'enhance-voice-compressor';

function clampStrength(strength: number): number {
	return Number.isFinite(strength)
		? Math.max(0, Math.min(1, strength))
		: ENHANCE_VOICE_DEFAULT_STRENGTH;
}

function round(value: number, digits = 1): number {
	const scale = 10 ** digits;
	return Math.round(value * scale) / scale;
}

function enhanceVoiceCompressor(strength: number): CompressorEffect {
	const s = clampStrength(strength);
	return {
		...createDefaultAudioEffect('compressor', ENHANCE_VOICE_COMPRESSOR_ID),
		thresholdDb: Math.max(COMPRESSOR_THRESHOLD_MIN, round(-10 - 13 * s)),
		ratio: Math.min(COMPRESSOR_RATIO_MAX, round(1.2 + 3 * s, 2)),
		attackMs: 10,
		releaseMs: 120,
		kneeDb: 6,
		makeupGainDb: 0,
		mix: 1
	};
}

/** Clip fields for the chain at `strength`; keeps the user's own rack effects after it. */
export function enhanceVoicePatch(
	item: Pick<TimelineItem, 'audioEffects' | 'audioLoudness'>,
	strength: number
): Partial<TimelineItem> {
	const s = clampStrength(strength);
	const eq = buildTimelineEqPatchFromSettings({
		enabled: true,
		lowCutEnabled: true,
		lowCutFrequencyHz: 80,
		lowCutSlopeDbPerOct: 12,
		lowEnabled: true,
		lowType: 'low-shelf',
		lowGainDb: round(-2 * s),
		lowFrequencyHz: 120,
		lowMidEnabled: true,
		lowMidType: 'peaking',
		lowMidGainDb: round(-(1 + 4 * s)),
		lowMidFrequencyHz: 300,
		lowMidQ: 1.2,
		highMidEnabled: true,
		highMidType: 'peaking',
		highMidGainDb: round(1 + 4 * s),
		highMidFrequencyHz: 2400,
		highMidQ: 1.1,
		highEnabled: true,
		highType: 'high-shelf',
		highGainDb: round(0.5 + 2 * s),
		highFrequencyHz: 7000
	});
	const userEffects = (item.audioEffects ?? []).filter(
		(effect) => effect.id !== ENHANCE_VOICE_COMPRESSOR_ID
	);
	return {
		...eq,
		audioEffects: [enhanceVoiceCompressor(s), ...userEffects],
		audioNoiseReductionEnabled: true,
		audioNoiseReductionAmount: Math.round(20 + 40 * s),
		audioLoudness: {
			targetLufs: LOUDNESS_TARGET_LUFS,
			ceilingDb: TRUE_PEAK_CEILING_DB,
			// A measurement stays valid only for the chain it measured; the key says which.
			measuredLufs: item.audioLoudness?.measuredLufs,
			measuredKey: item.audioLoudness?.measuredKey
		},
		audioEnhanceVoice: { strength: round(s, 2) }
	};
}

/** Clip fields that remove the chain and keep the user's own rack effects. */
export function removeEnhanceVoicePatch(
	item: Pick<TimelineItem, 'audioEffects'>
): Partial<TimelineItem> {
	const patch: Partial<TimelineItem> = {};
	for (const key of AUDIO_EQ_FIELD_KEYS) Object.assign(patch, { [key]: undefined });
	const userEffects: AudioEffect[] = (item.audioEffects ?? []).filter(
		(effect) => effect.id !== ENHANCE_VOICE_COMPRESSOR_ID
	);
	return {
		...patch,
		audioEffects: userEffects.length > 0 ? userEffects : undefined,
		audioNoiseReductionEnabled: undefined,
		audioNoiseReductionAmount: undefined,
		audioLoudness: undefined,
		audioEnhanceVoice: undefined
	};
}
