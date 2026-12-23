/**
 * Tells when something moves in one source: still, steady movement, or changes
 * across most of the picture. Runs inside `source-motion.worker.ts`; it keeps
 * one small grey frame and a few numbers per sample, whatever the length.
 */
import { median, quantile, type MotionKind, type TimeRange } from './motion-statistics';
import {
	ActivitySplitter,
	LOOK_COLUMNS,
	LOOK_ROWS,
	type MotionLook,
	type SourcePart
} from './source-parts';

interface PictureChange {
	/** Percent of pixels that changed. */
	motion: number;
	/** The same for the calmer half of the picture, where only noise or the camera shows. */
	background: number;
}

/** The change between two neighbouring samples. */
export interface MotionStep extends TimeRange, PictureChange, MotionLook {}

export interface SourceMotionAnalysis {
	range: TimeRange;
	/** Median time between compared frames. */
	sampleSeconds: number;
	/** The whole range in order, split where the kind of movement changes. */
	parts: SourcePart[];
}

/** Samples further apart than this miss short events. */
export const SPARSE_SAMPLE_SECONDS = 4;

/** A pixel whose grey level moves more than this has changed. */
export const CHANGED_GREY = 18;
/** Darker pixels say little about how much brighter the camera made the picture. */
const DARK_GREY = 24;
const MIDDLE_GREY = 0.5;
/** Brightness factors are counted in steps of 1/64. */
const EXPOSURE_STEPS = 64;
const TILES_X = 4;
const TILES_Y = 3;

/** An empty room under a fixed camera stays below 0.3; a quiet talking head starts near 0.5. */
const STILL_PERCENT = 0.4;
const NOISE_MARGIN = 1.5;
/** Footage noisier than this is a moving camera. */
const MAX_NOISE_PERCENT = 8;
const LARGE_OVER_STEADY = 2.5;
const MIN_LARGE_PERCENT = 12;
const MAX_LARGE_PERCENT = 25;
/** A lone large sample counts only from here, as in a hard cut. */
const MIN_CUT_PERCENT = 25;

const MIN_RUN_SECONDS = 3;
const MIN_PAUSE_SECONDS = 2;
const PAUSE_BELOW_TYPICAL = 0.4;
/** Keyframes are rarely spaced at whole seconds. */
const TIME_TOLERANCE = 0.1;

/**
 * Noise changes pixels all over the picture and by a similar amount every time.
 * People do neither, so a range of constant exercise keeps a floor of zero.
 */
function noiseFloor(steps: readonly MotionStep[]): number {
	const motion = steps.map((step) => step.motion);
	if (quantile(motion, 0.2) > quantile(motion, 0.05) * 1.35) return 0;
	const everywhere = quantile(
		steps.map((step) => step.background),
		0.1
	);
	return Math.min(quantile(motion, 0.1), everywhere * 2, MAX_NOISE_PERCENT);
}

/** Runs of equal values as step indexes, `to` exclusive. */
function runsOf<Value>(
	values: readonly Value[]
): Array<{ value: Value; from: number; to: number }> {
	const runs: Array<{ value: Value; from: number; to: number }> = [];
	for (const [index, value] of values.entries()) {
		const last = runs.at(-1);
		if (last?.value === value) last.to = index + 1;
		else runs.push({ value, from: index, to: index + 1 });
	}
	return runs;
}

function classify(
	steps: readonly MotionStep[],
	sampleSeconds: number,
	stillBelow: number,
	largeFrom: number
): MotionKind[] {
	const isShort = ({ from, to }: { from: number; to: number }) =>
		steps[to - 1]!.end - steps[from]!.start < MIN_RUN_SECONDS - TIME_TOLERANCE;
	const joinGaps = (flags: boolean[]) => {
		const runs = runsOf(flags);
		for (const run of runs.slice(1, -1))
			if (!run.value && isShort(run)) flags.fill(true, run.from, run.to);
	};

	const large = steps.map((step) => step.motion >= largeFrom);
	for (const { value, from, to } of runsOf(large))
		if (value && to - from === 1 && steps[from]!.motion < MIN_CUT_PERCENT) large[from] = false;
	joinGaps(large);

	// A median of three hides single blips, but only where samples are close enough to spare one.
	const smooth = sampleSeconds <= MIN_RUN_SECONDS / 2;
	const steady = steps.map((step, index) => {
		const before = steps[index - 1] ?? steps[index + 1];
		const after = steps[index + 1] ?? before;
		const motion =
			smooth && before && after ? median([before.motion, step.motion, after.motion]) : step.motion;
		return motion > stillBelow;
	});
	joinGaps(steady);

	const kinds = steps.map((_, index): MotionKind => {
		if (large[index]) return 'large';
		return steady[index] ? 'steady' : 'still';
	});
	const absorbShort = (kind: MotionKind, into: MotionKind) => {
		for (const run of runsOf(kinds))
			if (
				run.value === kind &&
				isShort(run) &&
				(kinds[run.from - 1] === into || kinds[run.to] === into)
			)
				kinds.fill(into, run.from, run.to);
	};
	absorbShort('steady', 'still');
	absorbShort('still', 'steady');
	return kinds;
}

/** Moments inside steady movement that are much calmer than the rest of it. */
function pausesIn(steps: readonly MotionStep[], floor: number): TimeRange[] {
	const typical = median(steps.map((step) => step.motion));
	const calmBelow = floor + (typical - floor) * PAUSE_BELOW_TYPICAL;
	return runsOf(steps.map((step) => step.motion < calmBelow)).flatMap(({ value, from, to }) => {
		const pause = { start: steps[from]!.start, end: steps[to - 1]!.end };
		// At the edges the part itself already says where movement stops.
		return value &&
			from > 0 &&
			to < steps.length &&
			pause.end - pause.start >= MIN_PAUSE_SECONDS - TIME_TOLERANCE
			? [pause]
			: [];
	});
}

/** `steps` follow each other without gaps and cover `range`. */
export function describeMotion(
	steps: readonly MotionStep[],
	range: TimeRange
): SourceMotionAnalysis {
	const sampleSeconds = median(steps.map((step) => step.end - step.start));
	const floor = noiseFloor(steps);
	const stillBelow = STILL_PERCENT + NOISE_MARGIN * floor;
	const moving = steps.flatMap(({ motion }) => (motion > stillBelow ? [motion - floor] : []));
	const largeFrom =
		floor +
		Math.min(MAX_LARGE_PERCENT, Math.max(MIN_LARGE_PERCENT, median(moving) * LARGE_OVER_STEADY));
	const activities = new ActivitySplitter(steps, sampleSeconds);
	const part = (kind: MotionKind, from: number, to: number): SourcePart => {
		const piece = kind === 'steady' ? activities.settle(from, to) : { from, to, drift: [] };
		return {
			kind,
			start: steps[from]!.start,
			end: steps[to - 1]!.end,
			settled: { start: steps[piece.from]!.start, end: steps[piece.to - 1]!.end },
			pauses: kind === 'steady' ? pausesIn(steps.slice(from, to), floor) : [],
			drift: piece.drift.map((amount, offset) => ({ time: steps[from + offset]!.start, amount }))
		};
	};
	const parts = runsOf(classify(steps, sampleSeconds, stillBelow, largeFrom)).flatMap((run) => {
		const cuts = run.value === 'steady' ? activities.changes(run.from, run.to) : [];
		return [run.from, ...cuts].map((from, index) => part(run.value, from, cuts[index] ?? run.to));
	});
	return { range, sampleSeconds, parts };
}

/**
 * How much brighter the camera made the whole picture, as a factor. Someone moving changes a
 * part of the picture; a camera that adjusts its exposure changes most of it alike.
 */
export function exposureChange(previous: Uint8Array, current: Uint8Array): number {
	const counts = new Uint32Array(EXPOSURE_STEPS * 4);
	let total = 0;
	for (let pixel = 0; pixel < current.length; pixel++) {
		const before = previous[pixel]!;
		// White stays white, so a blown-out window hides the change.
		if (before < DARK_GREY || current[pixel] === 255) continue;
		const factor = Math.round((current[pixel]! / before) * EXPOSURE_STEPS);
		counts[Math.min(counts.length - 1, factor)]!++;
		total++;
	}
	let seen = 0;
	const middle = counts.findIndex((count) => (seen += count) > total / 2);
	return middle < 0 ? 1 : middle / EXPOSURE_STEPS;
}

/** Grey levels of RGBA pixels, written into `grey`. */
export function greyLevels(rgba: Uint8ClampedArray, grey: Uint8Array): Uint8Array {
	for (let pixel = 0, at = 0; pixel < grey.length; pixel++, at += 4)
		grey[pixel] = (rgba[at]! * 77 + rgba[at + 1]! * 150 + rgba[at + 2]! * 29) >> 8;
	return grey;
}

/** Compares each RGBA frame with the one before it. */
export class MotionMeter {
	private readonly steps: MotionStep[] = [];
	private previous: Uint8Array;
	private current: Uint8Array;
	private lastTime: number | null = null;

	constructor(
		private readonly width: number,
		private readonly height: number,
		private readonly range: TimeRange
	) {
		this.previous = new Uint8Array(width * height);
		this.current = new Uint8Array(width * height);
	}

	/** Times ascend from the start of the range. */
	push(time: number, rgba: Uint8ClampedArray): void {
		const { previous, current } = this;
		greyLevels(rgba, current);
		if (this.lastTime !== null) {
			const exposure = exposureChange(previous, current);
			for (let pixel = 0; pixel < previous.length; pixel++)
				previous[pixel] = Math.min(255, previous[pixel]! * exposure);
			this.steps.push({
				start: this.steps.length === 0 ? this.range.start : this.lastTime,
				end: time,
				...this.compare(),
				...this.look()
			});
		}
		this.lastTime = time;
		this.previous = current;
		this.current = previous;
	}

	private compare(): PictureChange {
		const { width, height, previous, current } = this;
		const changed = new Uint32Array(TILES_X * TILES_Y);
		const pixels = new Uint32Array(TILES_X * TILES_Y);
		for (let y = 0; y < height; y++)
			for (let x = 0; x < width; x++) {
				const tile =
					Math.floor((y * TILES_Y) / height) * TILES_X + Math.floor((x * TILES_X) / width);
				const pixel = y * width + x;
				pixels[tile]!++;
				if (Math.abs(current[pixel]! - previous[pixel]!) > CHANGED_GREY) changed[tile]!++;
			}
		const calm = Array.from(changed, (count, tile) => count / pixels[tile]!)
			.sort((left, right) => left - right)
			.slice(0, changed.length / 2);
		return {
			motion: (changed.reduce((sum, count) => sum + count, 0) / current.length) * 100,
			background: (calm.reduce((sum, share) => sum + share, 0) / calm.length) * 100
		};
	}

	private look(): MotionLook {
		const { width, height, previous, current } = this;
		const cells = LOOK_COLUMNS * LOOK_ROWS;
		const activity = new Float32Array(cells);
		const picture = new Float32Array(cells);
		const pixels = new Uint32Array(cells);
		for (let y = 0; y < height; y++)
			for (let x = 0; x < width; x++) {
				const cell =
					Math.floor((y * LOOK_ROWS) / height) * LOOK_COLUMNS +
					Math.floor((x * LOOK_COLUMNS) / width);
				const pixel = y * width + x;
				pixels[cell]!++;
				picture[cell]! += current[pixel]! / 255;
				if (Math.abs(current[pixel]! - previous[pixel]!) > CHANGED_GREY) activity[cell]!++;
			}
		for (let cell = 0; cell < cells; cell++) {
			const count = Math.max(1, pixels[cell]!);
			activity[cell]! /= count;
			picture[cell]! /= count;
		}
		// Relative to the middle cell, so a brighter exposure does not look like another place.
		const middle = Math.max(0.05, median([...picture]));
		for (let cell = 0; cell < cells; cell++) picture[cell]! *= MIDDLE_GREY / middle;
		return { activity, picture };
	}

	finish(): SourceMotionAnalysis {
		const last = this.steps.at(-1);
		if (!last) throw new Error('The range has too few video frames to compare');
		// The picture after the last sample is taken to go on the same way.
		last.end = Math.max(last.end, this.range.end);
		return describeMotion(this.steps, this.range);
	}
}
