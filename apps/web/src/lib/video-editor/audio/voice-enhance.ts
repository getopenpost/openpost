/**
 * Enhance voice: one switch plus Strength over a speech chain.
 *
 * - `VoiceStage` listens to the recording: it repairs mouth clicks, lowers steady room noise a
 *   little, softens the sharpest "s" sounds and evens out sentences.
 * - Tone goes into the clip's own EQ fields, so the EQ section shows it and can refine it.
 * - Loudness normalization to -14 LUFS with a -1 dBTP limiter, one level per recording.
 *
 * Clips enhanced before version 2 keep their stored compressor and noise reduction until someone
 * turns Enhance voice on again.
 */
import type { TimelineItem } from '../project/types';
import { buildTimelineEqPatchFromSettings, AUDIO_EQ_FIELD_KEYS } from './audio-eq-ui';
import type { AudioEffect } from './audio-effects';
import { LOUDNESS_TARGET_LUFS, TRUE_PEAK_CEILING_DB } from './loudness';

export const ENHANCE_VOICE_DEFAULT_STRENGTH = 0.6;
/** Rack id of the compressor Enhance voice added before version 2. */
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

/** What the mix needs to run the voice stage for a clip, if its Enhance voice has one. */
export function voiceStageSettings(
	item: Pick<TimelineItem, 'audioEnhanceVoice'>
): { strength: number } | undefined {
	const voice = item.audioEnhanceVoice;
	return voice?.version === 2 ? { strength: clampStrength(voice.strength) } : undefined;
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
		lowCutFrequencyHz: 66,
		lowCutSlopeDbPerOct: 12,
		lowMidEnabled: true,
		lowMidType: 'peaking',
		lowMidGainDb: round(-2.5 * s),
		lowMidFrequencyHz: 316,
		lowMidQ: 0.9,
		highMidEnabled: true,
		highMidType: 'peaking',
		highMidGainDb: round(3 * s),
		highMidFrequencyHz: 3000,
		highMidQ: 0.7,
		highEnabled: true,
		highType: 'high-shelf',
		highGainDb: round(2 * s),
		highFrequencyHz: 7000
	});
	const userEffects = (item.audioEffects ?? []).filter(
		(effect) => effect.id !== ENHANCE_VOICE_COMPRESSOR_ID
	);
	return {
		...eq,
		audioEffects: userEffects.length > 0 ? userEffects : undefined,
		audioNoiseReductionEnabled: undefined,
		audioNoiseReductionAmount: undefined,
		audioLoudness: {
			targetLufs: LOUDNESS_TARGET_LUFS,
			ceilingDb: TRUE_PEAK_CEILING_DB,
			// A measurement stays valid only for the chain it measured; the key says which.
			measuredLufs: item.audioLoudness?.measuredLufs,
			measuredKey: item.audioLoudness?.measuredKey
		},
		audioEnhanceVoice: { strength: round(s, 2), version: 2 }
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
