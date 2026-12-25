/**
 * Speed changes too small to hear, such as correcting a recorder whose clock
 * runs a few parts per million off. Reading the sound that much faster shifts
 * pitch by at most two hundredths of a semitone, and unlike a time stretch it
 * leaves no joins.
 */
const MICRO_SPEED = 0.001;
const UNITY = 1e-9;

export function needsTimeStretch(rate: number): boolean {
	return Math.abs(rate - 1) > MICRO_SPEED;
}

export function isMicroSpeed(rate: number): boolean {
	return Math.abs(rate - 1) > UNITY && !needsTimeStretch(rate);
}

/** Input samples used on each side of an output sample. */
const REACH = 12;
const PHASES = 512;

/** Hann-windowed sinc weights for every phase between two input samples, plus one to blend with. */
let weights: Float32Array | null = null;
function sincWeights(): Float32Array {
	if (weights) return weights;
	weights = new Float32Array((PHASES + 1) * REACH * 2);
	for (let phase = 0; phase <= PHASES; phase++)
		for (let tap = 0; tap < REACH * 2; tap++) {
			const distance = tap - REACH + 1 - phase / PHASES;
			const sinc = distance === 0 ? 1 : Math.sin(Math.PI * distance) / (Math.PI * distance);
			weights[phase * REACH * 2 + tap] = sinc * Math.cos((Math.PI * distance) / (REACH * 2)) ** 2;
		}
	return weights;
}

/** Plays one channel `rate` times as fast, chunk by chunk, with no drift over long clips. */
export class MicroSpeed {
	private readonly table = sincWeights();
	private pending = new Float32Array(REACH - 1);
	/** Input position of `pending[0]`. The silence before the first sample is negative. */
	private origin = 1 - REACH;
	private emitted = 0;

	constructor(private readonly rate: number) {}

	process(chunk: Float32Array, isLast: boolean): Float32Array {
		const { table, rate } = this;
		const tail = isLast ? REACH : 0;
		const input = new Float32Array(this.pending.length + chunk.length + tail);
		input.set(this.pending);
		input.set(chunk, this.pending.length);
		// The last input position whose right-hand neighbours are all here.
		const limit = this.origin + input.length - REACH;
		const output = new Float32Array(Math.max(0, Math.ceil(limit / rate - this.emitted - 1e-9)));
		for (let index = 0; index < output.length; index++) {
			const position = (this.emitted + index) * rate;
			const whole = Math.floor(position);
			const phase = (position - whole) * PHASES;
			const step = Math.floor(phase);
			const blend = phase - step;
			const row = step * REACH * 2;
			const from = whole - REACH + 1 - this.origin;
			let sum = 0;
			for (let tap = 0; tap < REACH * 2; tap++) {
				const low = table[row + tap]!;
				sum += (input[from + tap] ?? 0) * (low + (table[row + REACH * 2 + tap]! - low) * blend);
			}
			output[index] = sum;
		}
		this.emitted += output.length;
		const keep = Math.max(0, Math.floor(this.emitted * rate) - REACH + 1 - this.origin);
		this.pending = input.slice(keep);
		this.origin += keep;
		return output;
	}
}
