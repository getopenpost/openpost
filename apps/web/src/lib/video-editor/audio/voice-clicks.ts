/**
 * Finds and repairs mouth clicks: impulses under 3 ms that stand alone between words. The burst of
 * a "p", "t" or "k" has its vowel or breath close behind and is always kept, and so is anything
 * near a sound: a click left in is better than a consonant taken out.
 */

/** Samples per level reading, about 0.7 ms at 48 kHz. */
const BLOCK = 32;
const MAX_CLICK_BLOCKS = 4;
const QUIET_BEFORE_SECONDS = 0.02;
const QUIET_AFTER_SECONDS = 0.045;
/** Power over the room above 3 kHz that makes a click worth repairing. */
const LOUD = 40;
/** Power of a click over everything around it. */
const STANDS_OUT = 12;
/** Power over the room that still counts as quiet, for the hiss and for the whole sound. */
const QUIET = 120;

/** Mean squares of the sound above 3 kHz and above 150 Hz, block by block. */
export class BlockLevels {
	static readonly size = BLOCK;
	readonly hiss: number[] = [];
	readonly full: number[] = [];
	private readonly b0: number;
	private readonly a1: number;
	private readonly a2: number;
	private readonly low: number;
	private x1 = 0;
	private x2 = 0;
	private y1 = 0;
	private y2 = 0;
	private l1 = 0;

	constructor(sampleRate: number) {
		// Butterworth high-pass; its numerator is `b0 * (1, -2, 1)`.
		const k = Math.tan((Math.PI * Math.min(3000, sampleRate / 4)) / sampleRate);
		const a0 = 1 + Math.SQRT2 * k + k * k;
		this.b0 = 1 / a0;
		this.a1 = (2 * (k * k - 1)) / a0;
		this.a2 = (1 - Math.SQRT2 * k + k * k) / a0;
		this.low = Math.exp((-2 * Math.PI * 150) / sampleRate);
	}

	/** Reads the complete blocks of `first` and `second` that were not read yet. */
	read(first: Float32Array, second: Float32Array, length: number): void {
		const { b0, a1, a2, low } = this;
		let { x1, x2, y1, y2, l1 } = this;
		for (let start = this.hiss.length * BLOCK; start + BLOCK <= length; start += BLOCK) {
			let hiss = 0;
			let full = 0;
			for (let index = start; index < start + BLOCK; index++) {
				const x = (first[index]! + second[index]!) / 2;
				const y = b0 * (x - 2 * x1 + x2) - a1 * y1 - a2 * y2;
				l1 = low * (l1 + x - x1);
				x2 = x1;
				x1 = x;
				y2 = y1;
				y1 = y;
				hiss += y * y;
				full += l1 * l1;
			}
			this.hiss.push(hiss / BLOCK);
			this.full.push(full / BLOCK);
		}
		Object.assign(this, { x1, x2, y1, y2, l1 });
	}

	drop(blocks: number): void {
		this.hiss.splice(0, blocks);
		this.full.splice(0, blocks);
	}
}

/** The room between words, measured like `BlockLevels`. Zero when it was never heard. */
export interface RoomLevels {
	hiss: number;
	full: number;
}

export class ClickRepair {
	repaired = 0;
	private samples: Float32Array[];
	private length = 0;
	private readonly levels: BlockLevels;
	private readonly before: number;
	private readonly after: number;
	/** Blocks already looked at. */
	private looked: number;

	constructor(
		channelCount: number,
		sampleRate: number,
		private readonly room: RoomLevels
	) {
		this.samples = Array.from({ length: channelCount }, () => new Float32Array(0));
		this.levels = new BlockLevels(sampleRate);
		this.before = Math.ceil((QUIET_BEFORE_SECONDS * sampleRate) / BLOCK);
		this.after = Math.ceil((QUIET_AFTER_SECONDS * sampleRate) / BLOCK);
		this.looked = this.before + MAX_CLICK_BLOCKS;
	}

	/** Returns the samples no later sound can change; the rest follow with the next chunk. */
	process(channels: readonly Float32Array[], isLast: boolean): Float32Array[] {
		const added = channels[0]?.length ?? 0;
		this.samples = this.samples.map((kept, channel) => {
			const joined = new Float32Array(this.length + added);
			joined.set(kept);
			joined.set((channels[channel] ?? channels[0])!, this.length);
			return joined;
		});
		this.length += added;
		this.levels.read(this.samples[0]!, this.samples[1] ?? this.samples[0]!, this.length);
		const known = this.levels.hiss.length - this.after - MAX_CLICK_BLOCKS;
		for (; this.looked < known; this.looked++) this.look(this.looked);
		// What lies before the next block to look at must stay readable for it.
		const settled = Math.max(0, this.looked - this.before - 2 * MAX_CLICK_BLOCKS);
		const ready = isLast ? this.length : settled * BLOCK;
		const out = this.samples.map((samples) => samples.slice(0, ready));
		this.samples = this.samples.map((samples) => samples.slice(ready));
		this.length -= ready;
		this.levels.drop(settled);
		this.looked -= settled;
		return out;
	}

	private look(at: number): void {
		const { hiss, full } = this.levels;
		const peak = hiss[at]!;
		if (this.room.hiss === 0 || peak < this.room.hiss * LOUD) return;
		if (hiss[at - 1]! > peak || hiss[at + 1]! >= peak) return;
		const around = peak / STANDS_OUT;
		let first = at;
		let last = at;
		while (at - first < MAX_CLICK_BLOCKS && hiss[first - 1]! > around) first--;
		while (last - at < MAX_CLICK_BLOCKS && hiss[last + 1]! > around) last++;
		if (last - first >= MAX_CLICK_BLOCKS) return;
		const mostHiss = Math.min(around, this.room.hiss * QUIET);
		const mostFull = this.room.full * QUIET;
		// The block next to a click still holds its ringing.
		for (let block = first - this.before; block < first - 1; block++)
			if (hiss[block]! > mostHiss || full[block]! > mostFull) return;
		for (let block = last + 2; block <= last + this.after; block++)
			if (hiss[block]! > mostHiss || full[block]! > mostFull) return;
		this.repair(first, last);
	}

	/** Puts the room right before a click in its place. */
	private repair(first: number, last: number): void {
		const start = (first - 1) * BLOCK;
		const length = (last - first + 3) * BLOCK;
		for (const samples of this.samples) {
			for (let index = 0; index < length; index++) {
				const edge = Math.min(1, (index + 1) / BLOCK, (length - index) / BLOCK);
				const at = start + index;
				// Played backward, it meets the sound before it without a step.
				samples[at] = samples[at]! * (1 - edge) + samples[start - 1 - index]! * edge;
			}
		}
		this.repaired++;
	}
}
