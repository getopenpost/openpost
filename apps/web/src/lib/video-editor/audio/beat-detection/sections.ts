/**
 * Splits a music track into musical energy sections: quiet, build and loud.
 * Runs in one streaming pass over mono samples using the existing BS.1770 LoudnessMeter.
 */
import { LoudnessMeter } from '../loudness';
import type { MusicSection, MusicSectionKind } from './types';

const WINDOW_SECONDS = 1;
const STEPS_PER_WINDOW = 10; // 10 * 100 ms = 1.0 s
const MIN_SECTION_SECONDS = 2;
const SILENCE_FLOOR_LUFS = -55;
const BUILD_SLOPE_LU_PER_SEC = 1.1;
const BUILD_NET_RISE_LU = 3.0;

function median(values: readonly number[]): number {
	if (values.length === 0) return -70;
	const sorted = [...values].sort((left, right) => left - right);
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
}

function smoothLevels(levels: readonly number[]): number[] {
	return levels.map((_value, index) => {
		const start = Math.max(0, index - 1);
		const end = Math.min(levels.length, index + 2);
		let sum = 0;
		for (let i = start; i < end; i++) sum += levels[i]!;
		return sum / (end - start);
	});
}

function round(value: number, digits = 1): number {
	const scale = 10 ** digits;
	return Math.round(value * scale) / scale;
}

/** Classify a mono track into contiguous quiet, build and loud sections. */
export function detectMusicSections(
	samples: Float32Array,
	sampleRate: number,
	duration: number
): MusicSection[] {
	if (samples.length === 0 || duration <= 0 || sampleRate <= 0) return [];
	const meter = new LoudnessMeter(sampleRate, 1, { truePeak: false });
	meter.push([samples]);
	const raw = meter
		.levels(STEPS_PER_WINDOW)
		.map((value) => (Number.isFinite(value) ? Math.max(-90, value) : -90));
	if (raw.length === 0) return [];
	const smoothed = smoothLevels(raw);

	const active = smoothed.filter((level) => level > SILENCE_FLOOR_LUFS);
	if (active.length === 0) {
		return [
			{
				kind: 'quiet',
				startSeconds: 0,
				endSeconds: round(duration, 2),
				loudnessLufs: round(median(raw), 1)
			}
		];
	}

	const sortedActive = [...active].sort((a, b) => a - b);
	const med = median(sortedActive);
	const p25 = sortedActive[Math.floor(sortedActive.length * 0.25)] ?? med;
	const p75 = sortedActive[Math.floor(sortedActive.length * 0.75)] ?? med;
	const spread = p75 - p25;

	// Adaptive thresholds so both dynamic orchestral tracks and compressed pop tracks separate cleanly.
	const quietThreshold = Math.max(SILENCE_FLOOR_LUFS, med - Math.max(4.5, spread * 0.6));
	const loudThreshold = med + Math.max(1.2, spread * 0.25);

	const labels: MusicSectionKind[] = smoothed.map((level) => {
		if (level <= quietThreshold) return 'quiet';
		if (level >= loudThreshold) return 'loud';
		return spread < 3 ? 'loud' : 'quiet';
	});

	// Mark rising ramps (build sections) where energy climbs steadily over 2+ seconds.
	for (let start = 0; start < smoothed.length - 1; start++) {
		let end = start;
		while (
			end + 1 < smoothed.length &&
			smoothed[end + 1]! >= smoothed[end]! + BUILD_SLOPE_LU_PER_SEC * 0.5 &&
			smoothed[end + 1]! > SILENCE_FLOOR_LUFS
		) {
			end++;
		}
		const span = end - start;
		const rise = smoothed[end]! - smoothed[start]!;
		if (span >= MIN_SECTION_SECONDS && rise >= BUILD_NET_RISE_LU) {
			for (let i = start; i <= end; i++) labels[i] = 'build';
			start = end;
		}
	}

	// Also mark intermediate valleys that sit strictly between quiet and loud and rise overall.
	for (let i = 1; i < labels.length - 1; i++) {
		if (smoothed[i]! > quietThreshold && smoothed[i]! < loudThreshold) {
			const slope = smoothed[Math.min(smoothed.length - 1, i + 1)]! - smoothed[Math.max(0, i - 1)]!;
			if (slope >= BUILD_SLOPE_LU_PER_SEC) labels[i] = 'build';
			else labels[i] = smoothed[i]! >= med ? 'loud' : 'quiet';
		}
	}

	// Merge adjacent runs of the same kind, then absorb 1-second blips into neighbours.
	type Run = { kind: MusicSectionKind; from: number; to: number };
	const collectRuns = (items: readonly MusicSectionKind[]): Run[] => {
		const runs: Run[] = [];
		for (let i = 0; i < items.length; i++) {
			const kind = items[i]!;
			const last = runs.at(-1);
			if (last?.kind === kind) last.to = i + 1;
			else runs.push({ kind, from: i, to: i + 1 });
		}
		return runs;
	};

	const cleaned = [...labels];
	for (const run of collectRuns(cleaned)) {
		if (run.to - run.from < MIN_SECTION_SECONDS && cleaned.length >= MIN_SECTION_SECONDS) {
			const replacement = cleaned[run.from - 1] ?? cleaned[run.to];
			if (replacement) cleaned.fill(replacement, run.from, run.to);
		}
	}

	const finalRuns = collectRuns(cleaned);
	return finalRuns.map((run, index) => {
		const startSeconds = round(run.from * WINDOW_SECONDS, 2);
		const endSeconds =
			index === finalRuns.length - 1
				? round(duration, 2)
				: round(Math.min(duration, run.to * WINDOW_SECONDS), 2);
		const slice = raw.slice(run.from, run.to);
		return {
			kind: run.kind,
			startSeconds,
			endSeconds,
			loudnessLufs: round(median(slice), 1)
		};
	});
}
