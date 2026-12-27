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
	const invParts = 1 / parts;
	const invTwoSigmaSq = -1 / (2 * deviation * deviation);
	/** The blur over all that a sample covers. */
	const shape = (distance: number): number => {
		let sum = 0;
		for (let part = 0; part < parts; part++) {
			const away = (distance + (part + 0.5) * invParts - 0.5) * cell;
			if (Math.abs(away) <= reach) sum += Math.exp(away * away * invTwoSigmaSq);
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
	const useTent = reduces && soft;
	const invWidth = 1 / (useTent ? step : filterWidth(step));
	const taps: AxisFilter['taps'] = soft
		? step > 2.05
			? 8
			: 4
		: step > 2.05
			? 16
			: reduces
				? 8
				: 4;
	return sampled(
		mapping,
		unit,
		taps,
		useTent
			? (distance) => tent(distance * invWidth)
			: (distance) => catmullRom(distance * invWidth)
	);
}

/** Strictly non-negative bilinear/tent filter so alpha-weighted resampling never rings. */
export function tentFilter(mapping: AxisMapping, unit: number): AxisFilter {
	const step = Math.abs(mapping.step);
	const invWidth = 1 / Math.max(1, step);
	const taps: AxisFilter['taps'] = step > 2.05 ? 8 : 4;
	return sampled(mapping, unit, taps, (distance) => tent(distance * invWidth));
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
	const maxSample = size - 1;
	const halfTapsMinusOne = (taps >> 1) - 1;
	for (let index = 0; index < count; index++) {
		const position = origin + (index + 0.5) * step - 0.5;
		const first = Math.floor(position) - halfTapsMinusOne;
		const start = first < 0 ? 0 : first > last ? last : first;
		for (let tap = 0; tap < taps; tap++) values[tap] = 0;
		let sum = 0;
		for (let tap = 0; tap < taps; tap++) {
			const weight = shape(first + tap - position);
			sum += weight;
			// Outside the source its outermost sample goes on.
			const raw = first + tap;
			const sample = raw < 0 ? 0 : raw > maxSample ? maxSample : raw;
			values[sample - start]! += weight;
		}
		starts[index] = start;
		// At an edge the outermost sample also counts for those outside. When that makes it more than
		// all, it alone is as good, and more does not fit.
		let largest = 0;
		let largestVal = values[0]!;
		for (let tap = 1; tap < taps; tap++) {
			const value = values[tap]!;
			if (value > largestVal) {
				largestVal = value;
				largest = tap;
			}
		}
		if (largestVal > sum) {
			for (let tap = 0; tap < taps; tap++) values[tap] = 0;
			values[largest] = sum;
		}
		const scale = unit / sum;
		const base = index * taps;
		let rest = unit;
		for (let tap = 0; tap < taps; tap++) {
			const weight = Math.round(values[tap]! * scale);
			weights[base + tap] = weight;
			rest -= weight;
		}
		// Flat areas must keep their value.
		weights[base + largest]! += rest;
	}
	return { taps, starts, weights };
}
