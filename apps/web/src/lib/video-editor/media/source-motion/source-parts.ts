/**
 * Splits a long recording where the movement changes, so each part holds one
 * activity in one place, such as one exercise. Works on a coarse grid of where
 * the picture moves, which differs between a squat and a press far more than
 * the amount of movement does.
 */
import { median, quantile, type MotionKind, type TimeRange } from './motion-statistics';

export const LOOK_COLUMNS = 16;
export const LOOK_ROWS = 9;

/** What one sample looks like, on a grid of `LOOK_COLUMNS` by `LOOK_ROWS`. */
export interface MotionLook {
	/** Share of each cell that changed since the sample before. */
	activity: Float32Array;
	/** Mean brightness of each cell, where the middle cell is 0.5. */
	picture: Float32Array;
}

export interface SourcePart extends TimeRange {
	kind: MotionKind;
	/** The part without getting into position at its start or leaving at its end. */
	settled: TimeRange;
	/** Moments inside it where movement nearly stops. */
	pauses: TimeRange[];
	/** How different each sample is from the middle of the part: 0 is the same movement, 1 none of it. */
	drift: Array<{ time: number; amount: number }>;
}

/** The middle of a piece and where it holds. Positions are sample indexes, `to` exclusive. */
export interface SettledPiece {
	from: number;
	to: number;
	/** One value per sample of the whole piece. */
	drift: number[];
}

/** Movement on each side of a moment that is compared to find a change of activity. */
const PATTERN_SECONDS = 12;
/** Shorter pieces cannot be told apart. */
const MIN_PIECE_SECONDS = 4;
const CHANGE_THRESHOLD = 0.25;
/** How much a change of place or posture counts beside a change of movement. */
const PICTURE_WEIGHT = 4;

const MIN_SETTLE_SECONDS = 14;
const SETTLED_ACTIVITY = 0.25;
const SETTLED_PICTURE = 0.012;
/** An exercise with several positions sets its own, wider limit. */
const SETTLED_MARGIN = 1.1;

/** Mean grid of any run of samples, without adding them up again. */
class RunningMean {
	private readonly sums: Float64Array[];

	constructor(grids: readonly Float32Array[]) {
		let sum = new Float64Array(LOOK_COLUMNS * LOOK_ROWS);
		this.sums = [sum];
		for (const grid of grids) {
			sum = sum.map((value, cell) => value + grid[cell]!);
			this.sums.push(sum);
		}
	}

	of(from: number, to: number): Float64Array {
		const start = Math.max(0, from);
		const end = Math.min(this.sums.length - 1, to);
		const before = this.sums[start]!;
		return this.sums[end]!.map((value, cell) => (value - before[cell]!) / Math.max(1, end - start));
	}
}

/** From 0 for movement in the same places to 1 for movement elsewhere. */
function activityDistance(left: Float64Array, right: Float64Array): number {
	let product = 0;
	let leftSquare = 0;
	let rightSquare = 0;
	for (let cell = 0; cell < left.length; cell++) {
		product += left[cell]! * right[cell]!;
		leftSquare += left[cell]! ** 2;
		rightSquare += right[cell]! ** 2;
	}
	return 1 - product / (Math.sqrt(leftSquare * rightSquare) + 1e-6);
}

function pictureDistance(left: Float64Array, right: Float64Array): number {
	let sum = 0;
	for (let cell = 0; cell < left.length; cell++) sum += Math.abs(left[cell]! - right[cell]!);
	return sum / left.length;
}

function gridMedian(grids: readonly Float64Array[]): Float64Array {
	return grids[0]!.map((_, cell) => median(grids.map((grid) => grid[cell]!)));
}

/** Finds where one activity ends and the next begins. All positions are sample indexes, ends exclusive. */
export class ActivitySplitter {
	private readonly activity: RunningMean;
	private readonly picture: RunningMean;

	constructor(
		looks: readonly MotionLook[],
		private readonly sampleSeconds: number
	) {
		this.activity = new RunningMean(looks.map((look) => look.activity));
		this.picture = new RunningMean(looks.map((look) => look.picture));
	}

	private samplesIn(seconds: number): number {
		return Math.round(seconds / this.sampleSeconds);
	}

	/** Where the activity changes inside a run of steady movement. */
	changes(from: number, to: number): number[] {
		const { activity, picture } = this;
		const reach = Math.max(3, this.samplesIn(PATTERN_SECONDS));
		const margin = Math.max(2, this.samplesIn(MIN_PIECE_SECONDS));
		const change = Array.from({ length: to - from }, (_, offset) => {
			if (offset < margin || offset >= to - from - margin) return 0;
			const at = from + offset;
			const before = Math.max(from, at - reach);
			const after = Math.min(to, at + reach);
			return (
				activityDistance(activity.of(before, at), activity.of(at, after)) +
				PICTURE_WEIGHT * pictureDistance(picture.of(before, at), picture.of(at, after))
			);
		});
		return change.flatMap((value, offset) =>
			value > CHANGE_THRESHOLD &&
			value === Math.max(...change.slice(Math.max(0, offset - reach), offset + reach + 1))
				? [from + offset]
				: []
		);
	}

	/** From the first to the last moment that looks like the middle of the piece. */
	settle(from: number, to: number): SettledPiece {
		const length = to - from;
		if (length < this.samplesIn(MIN_SETTLE_SECONDS))
			return { from, to, drift: Array.from({ length }, () => 0) };
		const edge = Math.floor(length / 5);
		const around = Array.from({ length }, (_, offset) =>
			this.activity.of(from + offset - 3, from + offset + 4)
		);
		const usualActivity = gridMedian(around.slice(edge, length - edge));
		const usualPicture = this.picture.of(from + edge, to - edge);
		const within = (distances: readonly number[], least: number): boolean[] => {
			const middle = quantile(distances.slice(edge, length - edge), 0.9);
			const limit = Math.max(least, middle * SETTLED_MARGIN);
			return distances.map((distance) => distance < limit);
		};
		const drift = around.map((look) => activityDistance(look, usualActivity));
		const sameActivity = within(drift, SETTLED_ACTIVITY);
		const samePicture = within(
			around.map((_, offset) =>
				pictureDistance(this.picture.of(from + offset - 1, from + offset + 2), usualPicture)
			),
			SETTLED_PICTURE
		);
		// A single look can be alike by chance.
		const run = Math.max(2, this.samplesIn(MIN_PIECE_SECONDS));
		const starts = Array.from({ length: length - run + 1 }, (_, start) => start).filter((start) =>
			sameActivity
				.slice(start, start + run)
				.every((same, offset) => same && samePicture[start + offset])
		);
		return starts.length === 0
			? { from, to, drift }
			: { from: from + starts[0]!, to: from + starts.at(-1)! + run, drift };
	}
}

/**
 * The clip of `seconds` where the activity is most the same, so standing ready and stopping fall
 * outside when the part has room. A part that is too short gives all it has.
 */
export function clipIn(part: SourcePart, seconds: number): TimeRange {
	const { settled } = part;
	// Too little time after settling: begin a little early rather than run into the end.
	let start = Math.max(part.start, Math.min(settled.start, settled.end - seconds));
	let least = Number.POSITIVE_INFINITY;
	for (const { time } of part.drift) {
		if (time < start || time + seconds > settled.end) continue;
		const inside = part.drift.filter((at) => at.time >= time && at.time < time + seconds);
		const drift = inside.reduce((sum, { amount }) => sum + amount, 0) / inside.length;
		if (drift < least) {
			least = drift;
			start = time;
		}
	}
	return { start, end: Math.min(part.end, start + seconds) };
}

/**
 * A part with room for several clips becomes one piece per clip, because a slow change inside it,
 * such as putting the weights down, would otherwise stay unseen.
 */
export function splitLongParts(
	parts: readonly SourcePart[],
	seconds: number
): Array<SourcePart & { continues: boolean }> {
	return parts.flatMap((part) => {
		const pieces = part.kind === 'still' ? 1 : Math.floor((part.end - part.start) / seconds);
		if (pieces < 2) return [{ ...part, continues: false }];
		const length = (part.end - part.start) / pieces;
		return Array.from({ length: pieces }, (_, index) => {
			const start = part.start + index * length;
			const end = index === pieces - 1 ? part.end : start + length;
			const settled = {
				start: Math.max(start, part.settled.start),
				end: Math.min(end, part.settled.end)
			};
			return {
				...part,
				start,
				end,
				settled: settled.start < settled.end ? settled : { start, end },
				drift: part.drift.filter(({ time }) => time >= start && time < end),
				continues: index > 0
			};
		});
	});
}

/** A blip this short, such as a change of light, does not end an empty stretch. */
const BLIP_SECONDS = 3.5;

/** Shorter stops are a breath or a change of weights, not a gap in the recording. */
export const MIN_STILL_SECONDS = 8;

/** Stretches of at least `minSeconds` where nobody moves. */
export function stillStretches(parts: readonly SourcePart[], minSeconds: number): TimeRange[] {
	const stretches: TimeRange[] = [];
	let blip = false;
	for (const { kind, start, end } of parts) {
		const last = stretches.at(-1);
		if (kind === 'still') {
			if (last && (last.end === start || blip)) last.end = end;
			else stretches.push({ start, end });
			blip = false;
		} else blip = !blip && last?.end === start && end - start <= BLIP_SECONDS;
	}
	return stretches.filter(({ start, end }) => end - start >= minSeconds);
}

/**
 * Pieces shorter than `minSeconds` that follow each other become one part, so
 * an activity that moves around the room is not lost in fragments.
 */
export function joinShortParts(parts: readonly SourcePart[], minSeconds: number): SourcePart[] {
	const joined: Array<{ part: SourcePart; short: boolean }> = [];
	for (const part of parts) {
		const last = joined.at(-1);
		const short = part.kind === 'steady' && part.end - part.start < minSeconds;
		if (last?.short && short && last.part.end === part.start) {
			last.part = {
				kind: 'steady',
				start: last.part.start,
				end: part.end,
				settled: { start: last.part.settled.start, end: part.settled.end },
				pauses: [...last.part.pauses, ...part.pauses],
				drift: [...last.part.drift, ...part.drift]
			};
		} else joined.push({ part, short });
	}
	return joined.map(({ part }) => part);
}
