/**
 * Detects dead-time stretches in screen recordings where nothing happens on screen
 * and nobody talks, so they can be sped up cleanly with ripple.
 */

import type { PointerTrack } from '../project/types.ts';
import { LEVEL_STEP_SECONDS } from '../multicam/auto-switch.ts';
import type { FrameActivitySample } from './screen-activity.ts';

export interface DeadTimeInterval {
	/** Source seconds where the dead stretch starts. */
	start: number;
	/** Source seconds where the dead stretch ends. */
	end: number;
	/** Duration in source seconds (`end - start`). */
	duration: number;
}

export interface DeadTimeOptions {
	/** Shortest dead stretch to speed up, in seconds (default 2). */
	minDeadSeconds?: number;
	/** Calm margin kept around real activity before/after speeding up (default 0.3). */
	paddingSeconds?: number;
	/** Absolute floor in dB below which audio is always considered silent (default -45). */
	speechFloorDb?: number;
}

const DEFAULT_MIN_DEAD_SECONDS = 2;
const DEFAULT_PADDING_SECONDS = 0.3;
const DEFAULT_SPEECH_FLOOR_DB = -45;
const SPEECH_DYNAMIC_RANGE_DB = 22;
const POINTER_MOVE_THRESHOLD = 0.0025;

function percentile(values: readonly number[], share: number): number {
	const sorted = values.toSorted((a, b) => a - b);
	return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? -120;
}

/** Formats a playback speed like `4×` or `2.5×` for a compact corner badge. */
export function formatSpeedSign(rate: number): string {
	const rounded = Math.round(rate * 10) / 10;
	const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
	return `${text}×`;
}

/**
 * Finds stretches inside `[clipStart, clipEnd]` where both the picture is still
 * (no UI changes, pointer motion, or typing) and audio is quiet (nobody talking).
 */
export function findDeadTimeIntervals(input: {
	clipStart: number;
	clipEnd: number;
	visualActivity: readonly FrameActivitySample[];
	audioLevels?: ReadonlyArray<number | null>;
	pointerTrack?: PointerTrack;
	options?: DeadTimeOptions;
}): DeadTimeInterval[] {
	const { clipStart, clipEnd, visualActivity, audioLevels, pointerTrack, options = {} } = input;
	const span = clipEnd - clipStart;
	if (!Number.isFinite(span) || span <= 0.5) return [];

	const minDeadSeconds = Math.max(0.5, options.minDeadSeconds ?? DEFAULT_MIN_DEAD_SECONDS);
	const paddingSeconds = Math.max(0, options.paddingSeconds ?? DEFAULT_PADDING_SECONDS);
	const speechFloorDb = options.speechFloorDb ?? DEFAULT_SPEECH_FLOOR_DB;

	const steps = Math.max(1, Math.ceil(span / LEVEL_STEP_SECONDS));
	const active = new Uint8Array(steps);

	const markTime = (time: number) => {
		const idx = Math.floor((time - clipStart) / LEVEL_STEP_SECONDS);
		if (idx >= 0 && idx < steps) active[idx] = 1;
	};

	// 1. Visual activity from frame analysis.
	for (let i = 0; i < visualActivity.length; i++) {
		const sample = visualActivity[i]!;
		if (sample.active && sample.time >= clipStart && sample.time <= clipEnd) {
			markTime(sample.time);
		}
	}

	// 2. Audio speech activity (relative to loud speech, clamped above room-tone floor).
	if (audioLevels && audioLevels.length > 0) {
		const finite = audioLevels.filter((v): v is number => v !== null && Number.isFinite(v));
		if (finite.length > 0) {
			const loud = percentile(finite, 0.95);
			const threshold = Math.max(speechFloorDb, loud - SPEECH_DYNAMIC_RANGE_DB);
			const limit = Math.min(steps, audioLevels.length);
			for (let i = 0; i < limit; i++) {
				const level = audioLevels[i];
				if (level !== null && level !== undefined && level >= threshold) {
					active[i] = 1;
				}
			}
		}
	}

	// 3. Recorded pointer motion and clicks (if a pointer track exists).
	if (pointerTrack) {
		let prev = pointerTrack.samples[0];
		for (let i = 1; i < pointerTrack.samples.length; i++) {
			const cur = pointerTrack.samples[i]!;
			if (cur.time >= clipStart && cur.time <= clipEnd && prev) {
				if (Math.hypot(cur.x - prev.x, cur.y - prev.y) >= POINTER_MOVE_THRESHOLD) {
					markTime(cur.time);
				}
			}
			prev = cur;
		}
		for (let i = 0; i < pointerTrack.buttons.length; i++) {
			const btn = pointerTrack.buttons[i]!;
			if (btn.down && btn.time >= clipStart && btn.time <= clipEnd) {
				markTime(btn.time);
			}
		}
	}

	// Extract contiguous inactive runs and keep padding around real activity.
	const intervals: DeadTimeInterval[] = [];
	let runStartStep = -1;

	const flushRun = (endStep: number) => {
		if (runStartStep < 0) return;
		const rawStart = clipStart + runStartStep * LEVEL_STEP_SECONDS;
		const rawEnd = Math.min(clipEnd, clipStart + endStep * LEVEL_STEP_SECONDS);
		const touchesStart = runStartStep === 0;
		const touchesEnd = endStep >= steps;
		const start = touchesStart ? rawStart : rawStart + paddingSeconds;
		const end = touchesEnd ? rawEnd : rawEnd - paddingSeconds;
		const duration = end - start;
		if (duration >= minDeadSeconds - 1e-6) {
			intervals.push({
				start: Math.round(start * 1000) / 1000,
				end: Math.round(end * 1000) / 1000,
				duration: Math.round(duration * 1000) / 1000
			});
		}
		runStartStep = -1;
	};

	for (let step = 0; step < steps; step++) {
		if (active[step] === 0) {
			if (runStartStep < 0) runStartStep = step;
		} else {
			flushRun(step);
		}
	}
	flushRun(steps);

	return intervals;
}
