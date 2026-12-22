/**
 * Finds the beeps of an interval timer in a recording with music, voices or
 * outdoor noise, without knowing the timer's pitch.
 *
 * A beep fills one narrow band, starts and stops abruptly and stands far above
 * the usual level of that band. Musical notes can do the same once in a while,
 * so only the sound that dominates by repeating with the same pitch, length
 * and level is reported: precision before recall.
 */
import { PowerSpectrum } from './spectrum';

export interface Beep {
	timeSeconds: number;
	frequencyHz: number;
	durationSeconds: number;
}

/** A short burst in one band. Most are notes, clicks or speech. */
interface Burst extends Beep {
	levelDb: number;
	/** Level above the band's usual level before the burst. */
	contrastDb: number;
	/** Level above the bands on both sides. */
	prominenceDb: number;
	/** Share of the burst, without its edges, that stays at one level. */
	steadiness: number;
	/** Whether the burst stays near its loudest level. A beep holds, then echoes; a plucked note fades at once. */
	holds: boolean;
}

interface OpenBurst {
	firstFrame: number;
	lastFrame: number;
	baseDb: number;
	levels: number[];
	sideDb: number;
	power: number;
	weightedBins: number;
}

const FRAME_SIZE = 512;
const HOPS_PER_SECOND = 50;
const MIN_FREQUENCY_HZ = 500;
const MAX_FREQUENCY_HZ = 5000;
/** Bands are 7 bins wide (about 220 Hz at 16 kHz) and overlap, so a buzzing beep fits in one. */
const BAND_RADIUS = 3;
const BAND_STEP = 2;
const SIDE_NEAR = 10;
const SIDE_FAR = 22;
const OPEN_CONTRAST_DB = 12;
const MAX_SECONDS = 1.5;
const MIN_SECONDS = 0.1;
/** The usual level of a band follows its median at this speed. */
const BASE_STEP_DB = 0.15;

const MIN_CONTRAST_DB = 16;
const MIN_PROMINENCE_DB = 6;
const SAME_FREQUENCY = 0.045;
const SAME_DURATION = 0.4;
const SAME_CONTRAST_DB = 14;
const MAX_SEEDS = 400;
const MIN_REPEATS = 3;
/**
 * A timer either towers over its band, or is a pure tone: the same pitch every
 * time, held at one level. Notes that repeat in music are neither.
 */
const TOWERING_CONTRAST_DB = 30;
const PURE_PITCH_SPREAD = 0.004;
const PURE_STEADINESS = 0.8;
const STEADY_DB = 2.5;
const MIN_BODY_FRAMES = 4;
const PURE_LEVEL_SPREAD_DB = 1.5;
const PURE_LEVEL_RANGE_DB = 5;
const MAX_DURATION_SPREAD = 0.15;
const HOLD_DB = 6;
const HOLD_SECONDS = 0.16;
const HOLD_SHARE = 0.7;

function decibels(power: number): number {
	return 10 * Math.log10(power + 1e-12);
}

function median(values: readonly number[]): number {
	const sorted = [...values].sort((left, right) => left - right);
	return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

/** Streams mono audio through the band detector. Memory grows only with the bursts found. */
export class BeepDetector {
	private readonly spectrum = new PowerSpectrum(FRAME_SIZE);
	private readonly hop: number;
	private readonly centers: number[] = [];
	private readonly base: Float64Array;
	private readonly open: Array<OpenBurst | null>;
	private readonly sums = new Float64Array(FRAME_SIZE / 2 + 2);
	private readonly bursts: Burst[] = [];
	private pending = new Float32Array(0);
	private frame = 0;

	constructor(private readonly sampleRate: number) {
		this.hop = Math.round(sampleRate / HOPS_PER_SECOND);
		const bin = (hertz: number) => Math.round((hertz * FRAME_SIZE) / sampleRate);
		const last = Math.min(bin(MAX_FREQUENCY_HZ), FRAME_SIZE / 2 - SIDE_FAR);
		for (let center = bin(MIN_FREQUENCY_HZ); center <= last; center += BAND_STEP)
			this.centers.push(center);
		this.base = new Float64Array(this.centers.length).fill(Number.NaN);
		this.open = Array.from({ length: this.centers.length }, () => null);
	}

	push(samples: Float32Array): void {
		const joined = new Float32Array(this.pending.length + samples.length);
		joined.set(this.pending);
		joined.set(samples, this.pending.length);
		let offset = 0;
		for (; offset + FRAME_SIZE <= joined.length; offset += this.hop) this.analyze(joined, offset);
		this.pending = joined.slice(offset);
	}

	/** The dominant repeating beep, in time order; empty when no sound clearly dominates. */
	finish(): Beep[] {
		for (let band = 0; band < this.open.length; band++) this.close(band);
		const tone = dominantTone(loudestBands(this.bursts));
		return tone ? beepsOf(tone, this.bursts) : [];
	}

	private analyze(samples: Float32Array, offset: number): void {
		const power = this.spectrum.measure(samples, offset);
		const { sums, frame } = this;
		for (let bin = 0; bin < power.length; bin++) sums[bin + 1] = sums[bin]! + power[bin]!;
		const maxFrames = MAX_SECONDS * HOPS_PER_SECOND;
		for (let band = 0; band < this.centers.length; band++) {
			const center = this.centers[band]!;
			const level = decibels(sums[center + BAND_RADIUS + 1]! - sums[center - BAND_RADIUS]!);
			if (Number.isNaN(this.base[band]!)) this.base[band] = level;
			let burst = this.open[band] ?? null;
			if (level - (burst?.baseDb ?? this.base[band]!) > OPEN_CONTRAST_DB) {
				burst ??= {
					firstFrame: frame,
					lastFrame: frame,
					baseDb: this.base[band]!,
					levels: [],
					sideDb: 0,
					power: 0,
					weightedBins: 0
				};
				this.open[band] = burst;
				burst.lastFrame = frame;
				burst.levels.push(level);
				const lowStart = Math.max(0, center - SIDE_FAR);
				const lowEnd = Math.max(0, center - SIDE_NEAR + 1);
				const side =
					sums[lowEnd]! - sums[lowStart]! + sums[center + SIDE_FAR]! - sums[center + SIDE_NEAR]!;
				burst.sideDb += decibels(
					(side / (lowEnd - lowStart + SIDE_FAR - SIDE_NEAR)) * (2 * BAND_RADIUS + 1)
				);
				for (let bin = center - BAND_RADIUS; bin <= center + BAND_RADIUS; bin++) {
					burst.power += power[bin]!;
					burst.weightedBins += power[bin]! * bin;
				}
				if (burst.levels.length > maxFrames) {
					// Not a beep: the band simply became louder.
					this.open[band] = null;
					this.base[band] = level;
				}
			} else if (burst && frame - burst.lastFrame > 1) this.close(band);
			if (!this.open[band])
				this.base[band]! += level > this.base[band]! ? BASE_STEP_DB : -BASE_STEP_DB;
		}
		this.frame++;
	}

	private close(band: number): void {
		const burst = this.open[band];
		this.open[band] = null;
		if (!burst || burst.levels.length < MIN_SECONDS * HOPS_PER_SECOND) return;
		const level = median(burst.levels);
		const contrast = level - burst.baseDb;
		const prominence = level - burst.sideDb / burst.levels.length;
		if (contrast < MIN_CONTRAST_DB) return;
		const body = burst.levels.slice(2, -2);
		const steady = body.filter((value) => Math.abs(value - level) <= STEADY_DB).length;
		const loud = [...burst.levels].sort((left, right) => right - left)[
			Math.floor(burst.levels.length * 0.2)
		]!;
		const held = burst.levels.filter((value) => value >= loud - HOLD_DB).length;
		this.bursts.push({
			timeSeconds: (burst.firstFrame * this.hop + FRAME_SIZE / 2) / this.sampleRate,
			durationSeconds: burst.levels.length / HOPS_PER_SECOND,
			frequencyHz: ((burst.weightedBins / burst.power) * this.sampleRate) / FRAME_SIZE,
			levelDb: level,
			contrastDb: contrast,
			prominenceDb: prominence,
			steadiness: body.length >= MIN_BODY_FRAMES ? steady / body.length : 0,
			holds: held >= HOLD_SECONDS * HOPS_PER_SECOND || held >= burst.levels.length * HOLD_SHARE
		});
	}
}

/** One sound opens a burst in every band it touches; the loudest band describes it. */
function loudestBands(bursts: readonly Burst[]): Burst[] {
	const kept: Burst[] = [];
	const bySecond = new Map<number, Burst[]>();
	const near = (burst: Burst) => {
		const second = Math.floor(burst.timeSeconds);
		return [second - 2, second - 1, second, second + 1, second + 2].flatMap(
			(key) => bySecond.get(key) ?? []
		);
	};
	for (const burst of [...bursts].sort((left, right) => right.levelDb - left.levelDb)) {
		const covered = near(burst).some(
			(louder) =>
				Math.abs(louder.frequencyHz - burst.frequencyHz) < 400 &&
				burst.timeSeconds < louder.timeSeconds + louder.durationSeconds &&
				louder.timeSeconds < burst.timeSeconds + burst.durationSeconds
		);
		if (covered) continue;
		kept.push(burst);
		const second = Math.floor(burst.timeSeconds);
		bySecond.set(second, [...(bySecond.get(second) ?? []), burst]);
	}
	return kept.sort((left, right) => left.timeSeconds - right.timeSeconds);
}

function sameSound(burst: Burst, reference: Burst): boolean {
	return (
		Math.abs(burst.frequencyHz - reference.frequencyHz) < reference.frequencyHz * SAME_FREQUENCY &&
		Math.abs(burst.durationSeconds - reference.durationSeconds) <
			reference.durationSeconds * SAME_DURATION + 0.02 &&
		Math.abs(burst.contrastDb - reference.contrastDb) < SAME_CONTRAST_DB
	);
}

/** Half of the values lie within this distance of `center`. */
function spread(values: readonly number[], center: number): number {
	return median(values.map((value) => Math.abs(value - center)));
}

interface Tone {
	frequencyHz: number;
	frequencySpread: number;
	durationSeconds: number;
	contrastDb: number;
	/** Set for a pure tone, whose beeps all have one level. */
	levelDb: number | null;
	weight: number;
}

/** Describes bursts that sound alike, or null when they do not behave like a timer. */
function timerTone(members: readonly Burst[]): Tone | null {
	if (members.length < MIN_REPEATS) return null;
	const frequencyHz = median(members.map((burst) => burst.frequencyHz));
	const durationSeconds = median(members.map((burst) => burst.durationSeconds));
	const contrastDb = median(members.map((burst) => burst.contrastDb));
	const frequencySpread =
		spread(
			members.map((burst) => burst.frequencyHz),
			frequencyHz
		) / frequencyHz;
	const durationSpread =
		spread(
			members.map((burst) => burst.durationSeconds),
			durationSeconds
		) / durationSeconds;
	const levels = members.map((burst) => burst.levelDb);
	const pure =
		frequencySpread <= PURE_PITCH_SPREAD &&
		spread(levels, median(levels)) <= PURE_LEVEL_SPREAD_DB &&
		median(members.map((burst) => burst.steadiness)) >= PURE_STEADINESS;
	if (
		median(members.map((burst) => burst.prominenceDb)) < MIN_PROMINENCE_DB ||
		durationSpread > MAX_DURATION_SPREAD ||
		members.filter((burst) => burst.holds).length < members.length / 2 ||
		!(pure || contrastDb >= TOWERING_CONTRAST_DB)
	)
		return null;
	return {
		frequencyHz,
		frequencySpread,
		durationSeconds,
		contrastDb,
		levelDb: contrastDb < TOWERING_CONTRAST_DB ? median(levels) : null,
		weight: members.length * (contrastDb - OPEN_CONTRAST_DB) ** 2
	};
}

function dominantTone(bursts: readonly Burst[]): Tone | null {
	// The clearest bursts seed the groups: a timer worth reporting is among them.
	const seeds = [...bursts]
		.sort((left, right) => right.contrastDb - left.contrastDb)
		.slice(0, MAX_SEEDS);
	let best: Tone | null = null;
	for (const seed of seeds) {
		const tone = timerTone(bursts.filter((burst) => sameSound(burst, seed)));
		if (tone && tone.weight > (best?.weight ?? 0)) best = tone;
	}
	return best;
}

/** Every burst of the tone, one per beep: a beep shows in several overlapping bands. */
function beepsOf(tone: Tone, bursts: readonly Burst[]): Beep[] {
	const tolerance = tone.frequencyHz * Math.max(0.01, 7 * tone.frequencySpread);
	const matching = bursts
		.filter(
			(burst) =>
				Math.abs(burst.frequencyHz - tone.frequencyHz) <= tolerance &&
				Math.abs(burst.durationSeconds - tone.durationSeconds) <=
					tone.durationSeconds * SAME_DURATION + 0.02 &&
				burst.contrastDb > tone.contrastDb - SAME_CONTRAST_DB &&
				(tone.levelDb === null ||
					(burst.steadiness >= PURE_STEADINESS &&
						Math.abs(burst.levelDb - tone.levelDb) <= PURE_LEVEL_RANGE_DB))
		)
		.sort((left, right) => left.timeSeconds - right.timeSeconds);
	const beeps: Burst[] = [];
	for (const burst of matching) {
		const previous = beeps.at(-1);
		if (previous && burst.timeSeconds < previous.timeSeconds + previous.durationSeconds) {
			// The loudest band has the sharpest start.
			if (burst.levelDb > previous.levelDb) beeps[beeps.length - 1] = burst;
		} else beeps.push(burst);
	}
	return beeps.map(({ timeSeconds, durationSeconds }) => ({
		timeSeconds,
		durationSeconds,
		frequencyHz: tone.frequencyHz
	}));
}
