import type { GainPoint, MixEntry } from '../../../media/mix-types';
import {
	transitionGainAtProgress,
	type TransitionGainSpan
} from '../../../audio/transition-crossfade';
import type { TimelineAudioWindow } from './cut-check-planner';

export const CUT_SPEECH_SAMPLE_RATE = 16_000;
const RATE_EPSILON = 1e-4;

export interface CutAudioSlice {
	mediaId: string;
	audioStreamIndex?: number;
	/** Source seconds to decode `[sourceStart, sourceEnd)`. */
	sourceStart: number;
	sourceEnd: number;
	/** Target sample offset inside the window's 16 kHz mono buffer. */
	targetSampleOffset: number;
	/** Exact number of 16 kHz samples to contribute to the window. */
	targetSampleCount: number;
	/** Window-relative timeline seconds at `targetSampleOffset` (for gain/transition lookup). */
	timelineStartSeconds: number;
	gainPoints: GainPoint[];
	transitionGainSpans: TransitionGainSpan[];
}

export interface FastCutWindowPlan {
	window: TimelineAudioWindow;
	totalSamples: number;
	slices: CutAudioSlice[];
}

/** Whether a MixEntry can be extracted directly at 16 kHz mono without time-stretch/reverse/tone. */
export function isFastCutEntry(entry: MixEntry): boolean {
	if (entry.tone) return false;
	if (entry.reversed) return false;
	if (entry.ducking) return false;
	if (Math.abs(entry.playbackRate - 1) > RATE_EPSILON) return false;
	if (Math.abs(entry.pitchShiftSemitones) > RATE_EPSILON) return false;
	if ((entry.playbackRateCurve?.length ?? 0) > 0) return false;
	return true;
}

interface CutWindowExtraction {
	fast: FastCutWindowPlan[];
	fallback: TimelineAudioWindow[];
}

/**
 * Partition requested timeline audio windows into fast-path direct 16 kHz plans vs fallback windows
 * that require the full `mixAudioWindows` chain (e.g., reversed, sped-up, or ducked clips).
 */
export function planCutWindowExtraction(
	windows: readonly TimelineAudioWindow[],
	entries: readonly MixEntry[]
): CutWindowExtraction {
	const fast: FastCutWindowPlan[] = [];
	const fallback: TimelineAudioWindow[] = [];

	for (const window of windows) {
		const overlapping = entries.filter(
			(entry) =>
				entry.whenSeconds + entry.durationSeconds > window.start && entry.whenSeconds < window.end
		);
		if (overlapping.some((entry) => !isFastCutEntry(entry))) {
			fallback.push(window);
			continue;
		}
		const totalSamples = Math.max(
			0,
			Math.round((window.end - window.start) * CUT_SPEECH_SAMPLE_RATE)
		);
		const slices: CutAudioSlice[] = [];
		for (const entry of overlapping) {
			const sliceStart = Math.max(window.start, entry.whenSeconds);
			const sliceEnd = Math.min(window.end, entry.whenSeconds + entry.durationSeconds);
			const duration = sliceEnd - sliceStart;
			if (duration <= 0) continue;

			const trimStart = sliceStart - entry.whenSeconds;
			const targetSampleOffset = Math.max(
				0,
				Math.round((sliceStart - window.start) * CUT_SPEECH_SAMPLE_RATE)
			);
			const targetSampleEnd = Math.min(
				totalSamples,
				Math.round((sliceEnd - window.start) * CUT_SPEECH_SAMPLE_RATE)
			);
			const targetSampleCount = targetSampleEnd - targetSampleOffset;
			if (targetSampleCount <= 0) continue;

			slices.push({
				mediaId: entry.mediaId,
				audioStreamIndex: entry.audioStreamIndex,
				sourceStart: Math.max(0, entry.sourceOffsetSeconds + trimStart),
				sourceEnd: Math.max(0, entry.sourceOffsetSeconds + trimStart + duration),
				targetSampleOffset,
				targetSampleCount,
				timelineStartSeconds: sliceStart,
				gainPoints: entry.gainPoints,
				transitionGainSpans: entry.transitionGainSpans
			});
		}
		fast.push({ window, totalSamples, slices });
	}

	return { fast, fallback };
}

function gainAtTime(
	seconds: number,
	gainPoints: readonly GainPoint[],
	transitionGainSpans: readonly TransitionGainSpan[]
): number {
	let gain = 1;
	if (gainPoints.length > 0) {
		if (seconds <= gainPoints[0]!.whenSeconds) {
			gain = Math.max(0, gainPoints[0]!.value);
		} else if (seconds >= gainPoints[gainPoints.length - 1]!.whenSeconds) {
			gain = Math.max(0, gainPoints[gainPoints.length - 1]!.value);
		} else {
			let idx = 0;
			while (idx + 1 < gainPoints.length && gainPoints[idx + 1]!.whenSeconds <= seconds) {
				idx += 1;
			}
			const left = gainPoints[idx]!;
			const right = gainPoints[idx + 1]!;
			const span = right.whenSeconds - left.whenSeconds;
			gain =
				span <= 0
					? Math.max(0, right.value)
					: Math.max(
							0,
							left.value + ((right.value - left.value) * (seconds - left.whenSeconds)) / span
						);
		}
	}
	for (const span of transitionGainSpans) {
		if (span.durationSeconds <= 0) continue;
		const end = span.startSeconds + span.durationSeconds;
		if (seconds < span.startSeconds || seconds >= end) continue;
		let progress = (seconds - span.startSeconds) / span.durationSeconds;
		const pts = span.progressPoints;
		if (pts?.length) {
			let p = 0;
			while (p + 1 < pts.length && pts[p + 1]!.whenSeconds <= seconds) p += 1;
			const left = pts[p]!;
			const right = pts[p + 1];
			progress =
				!right || right.whenSeconds <= left.whenSeconds
					? left.progress
					: left.progress +
						((seconds - left.whenSeconds) / (right.whenSeconds - left.whenSeconds)) *
							(right.progress - left.progress);
		}
		gain *= transitionGainAtProgress(progress, span.isIncoming, span.dipToSilence);
		if (gain === 0) return 0;
	}
	return gain;
}

function constantGainForSlice(slice: CutAudioSlice): number | null {
	const endSeconds = slice.timelineStartSeconds + slice.targetSampleCount / CUT_SPEECH_SAMPLE_RATE;
	for (const span of slice.transitionGainSpans) {
		if (
			span.durationSeconds > 0 &&
			span.startSeconds + span.durationSeconds > slice.timelineStartSeconds &&
			span.startSeconds < endSeconds
		) {
			return null;
		}
	}
	if (slice.gainPoints.length === 0) return 1;
	const firstVal = Math.max(0, slice.gainPoints[0]!.value);
	for (let i = 1; i < slice.gainPoints.length; i += 1) {
		if (Math.abs(Math.max(0, slice.gainPoints[i]!.value) - firstVal) > 1e-6) return null;
	}
	return firstVal;
}

/** Add one 16 kHz mono slice into the window mix buffer with gain/transition automation. */
export function mixSliceIntoWindow(
	mix: Float32Array,
	mono16k: Float32Array,
	slice: CutAudioSlice
): void {
	const count = Math.min(
		slice.targetSampleCount,
		mono16k.length,
		mix.length - slice.targetSampleOffset
	);
	if (count <= 0) return;
	const dst = slice.targetSampleOffset;
	const steady = constantGainForSlice(slice);
	if (steady !== null) {
		if (steady === 0) return;
		if (steady === 1) {
			for (let i = 0; i < count; i += 1) mix[dst + i]! += mono16k[i]!;
		} else {
			for (let i = 0; i < count; i += 1) mix[dst + i]! += mono16k[i]! * steady;
		}
		return;
	}
	const sortedPoints = [...slice.gainPoints].sort((a, b) => a.whenSeconds - b.whenSeconds);
	for (let i = 0; i < count; i += 1) {
		const t = slice.timelineStartSeconds + i / CUT_SPEECH_SAMPLE_RATE;
		mix[dst + i]! += mono16k[i]! * gainAtTime(t, sortedPoints, slice.transitionGainSpans);
	}
}

/** Soft-clip mixed output samples above unity to match `bounded-audio-mixer.ts`. */
export function softClipMix(mix: Float32Array): void {
	for (let i = 0; i < mix.length; i += 1) {
		const v = mix[i]!;
		if (v > 1 || v < -1) mix[i] = Math.tanh(v);
	}
}
