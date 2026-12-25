/** Weights for resampling one axis of a plane. */

/** Which source samples each output sample is made of. */
export interface AxisFilter {
	taps: 4 | 8 | 16;
	/** First source sample of each output sample. */
	starts: Int32Array;
	/** `taps` for each output sample. They add up to `unit`. */
	weights: Int16Array;
}

export interface AxisMapping {
	/** Samples the source has. */
	size: number;
	/** Position in the source of the outer edge of output sample 0. */
	origin: number;
	/** Source samples for each output sample. Negative mirrors. At most 2 either way. */
	step: number;
	/** Output samples. */
	count: number;
}

/** Sharp without visible halos. Interpolates: a step of 1 gives the source back. */
function catmullRom(distance: number): number {
	const x = Math.abs(distance);
	if (x < 1) return (1.5 * x - 2.5) * x * x + 1;
	if (x < 2) return ((-0.5 * x + 2.5) * x - 4) * x + 2;
	return 0;
}

/** Reducing by less than this skips so little that the plain filter is as good, and half the work. */
const PLAIN_STEP = 1.25;

/** How much wider than an interpolating filter. Continuous, so nothing jumps while zooming. */
function filterWidth(step: number): number {
	if (step <= PLAIN_STEP) return 1;
	if (step <= 2) return 1 + (step - PLAIN_STEP) / (2 - PLAIN_STEP);
	return step;
}

const tent = (distance: number): number => Math.max(0, 1 - Math.abs(distance));

/** A Gaussian blur, in pixels of the source. */
export interface Blur {
	deviation: number;
	/** Nothing further away counts. */
	reach: number;
}

/** How often the source can be halved first. The rest of the blur then takes 8 or 16 samples. */
export function blurHalvings({ deviation, reach }: Blur): number {
	let halvings = 0;
	while (reach / 2 ** halvings > 3.5) halvings++;
	// Too few samples would show as blocks.
	return halvings > 0 && deviation / 2 ** halvings < 1 ? halvings - 1 : halvings;
}

/**
 * Filters for one axis that also blur. `cell` is how many source pixels each sample covers.
 */
export function blurFilter(
	mapping: AxisMapping,
	unit: number,
	{ deviation, reach }: Blur,
	cell: number
): AxisFilter {
	const parts = Math.ceil(cell * 2);
	/** The blur over all that a sample covers. */
	const shape = (distance: number): number => {
		let sum = 0;
		for (let part = 0; part < parts; part++) {
			const away = (distance + (part + 0.5) / parts - 0.5) * cell;
			if (Math.abs(away) <= reach) sum += Math.exp(-(away * away) / (2 * deviation * deviation));
		}
		return sum;
	};
	return sampled(mapping, unit, reach / cell > 3.5 ? 16 : 8, shape);
}

/**
 * Filters for one axis. Reducing widens the filter, so no source sample is skipped. `soft` keeps
 * narrower tent filters for colour, expanding to eight taps for anisotropic shrinks above 2x.
 */
export function axisFilter(mapping: AxisMapping, unit: number, soft: boolean): AxisFilter {
	const step = Math.abs(mapping.step);
	const reduces = step > PLAIN_STEP;
	const shape = reduces && soft ? tent : catmullRom;
	const width = reduces && soft ? step : filterWidth(step);
	const taps: AxisFilter['taps'] = soft
		? step > 2.05
			? 8
			: 4
		: step > 2.05
			? 16
			: reduces
				? 8
				: 4;
	return sampled(mapping, unit, taps, (distance) => shape(distance / width));
}

function sampled(
	{ size, origin, step, count }: AxisMapping,
	unit: number,
	taps: AxisFilter['taps'],
	shape: (distance: number) => number
): AxisFilter {
	const starts = new Int32Array(count);
	const weights = new Int16Array(count * taps);
	const values = new Float64Array(taps);
	const last = Math.max(0, size - taps);
	for (let index = 0; index < count; index++) {
		const position = origin + (index + 0.5) * step - 0.5;
		const first = Math.floor(position) - taps / 2 + 1;
		const start = Math.min(Math.max(first, 0), last);
		values.fill(0);
		let sum = 0;
		for (let tap = 0; tap < taps; tap++) {
			const weight = shape(first + tap - position);
			sum += weight;
			// Outside the source its outermost sample goes on.
			const sample = Math.min(Math.max(first + tap, 0), size - 1);
			values[sample - start]! += weight;
		}
		starts[index] = start;
		// At an edge the outermost sample also counts for those outside. When that makes it more than
		// all, it alone is as good, and more does not fit.
		if (values.some((value) => value > sum)) {
			const outermost = values.indexOf(Math.max(...values));
			values.fill(0);
			values[outermost] = sum;
		}
		let rest = unit;
		let largest = 0;
		for (let tap = 0; tap < taps; tap++) {
			const weight = Math.round((values[tap]! / sum) * unit);
			weights[index * taps + tap] = weight;
			rest -= weight;
			if (values[tap]! > values[largest]!) largest = tap;
		}
		// Flat areas must keep their value.
		weights[index * taps + largest]! += rest;
	}
	return { taps, starts, weights };
}
