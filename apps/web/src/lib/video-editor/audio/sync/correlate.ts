/** Compares two feature streams: everywhere at once with an FFT, or closely around one offset. */
import { Fft } from '../source-analysis/spectrum';
import { BANDS, type SoundFeatures } from './features';

const FFT_FRAMES = 8192;
const SEGMENT_FRAMES = 1024;
/** Enough parts to cover any overlap of two recordings, however long they are. */
export const MAX_SEGMENTS = 90;
/** Segments searched per pass over the longer recording. Bounds memory at about 45 MB. */
const SEGMENTS_PER_PASS = 32;
const PEAKS_PER_SEGMENT = 5;
/** A segment may hang over an end of the other recording, but not by more than this leaves. */
const MIN_OVERLAP_FRAMES = 200;
const PEAK_DISTANCE_FRAMES = 12;
/** Two bands share one complex transform, as its real and imaginary part. */
const PAIRS = BANDS / 2;

/** Place in `a` where a part of `b` starting at `frame` sounds the same. */
export interface SegmentPeak {
	segment: number;
	/** Middle of the segment in `b`, in frames. */
	frame: number;
	/** Frames to add to a time in `b` to get the time in `a`. */
	lag: number;
	score: number;
}

/** Running total of energy, so the energy of any range is one subtraction. */
function energyTotals({ frames, values }: SoundFeatures): Float64Array {
	const totals = new Float64Array(frames + 1);
	for (let frame = 0; frame < frames; frame++) {
		let energy = 0;
		const end = (frame + 1) * BANDS;
		for (let index = end - BANDS; index < end; index++) energy += values[index]! ** 2;
		totals[frame + 1] = totals[frame]! + energy;
	}
	return totals;
}

function segmentStarts(frames: number, length: number, most: number): number[] {
	const last = frames - length;
	const count = Math.min(most, Math.ceil(frames / length));
	if (count <= 1 || last <= 0) return [0];
	return Array.from({ length: count }, (_, index) => Math.round((last * index) / (count - 1)));
}

/** Transforms `length` frames from `start` into `real` and `imag`, one block per band pair. */
function transformBands(
	fft: Fft,
	features: SoundFeatures,
	start: number,
	length: number,
	store: (pair: number, real: Float64Array, imag: Float64Array) => void
): void {
	const real = new Float64Array(fft.size);
	const imag = new Float64Array(fft.size);
	const from = Math.max(0, -start);
	const to = Math.min(length, features.frames - start);
	for (let pair = 0; pair < PAIRS; pair++) {
		real.fill(0);
		imag.fill(0);
		for (let frame = from; frame < to; frame++) {
			const index = (start + frame) * BANDS + pair * 2;
			real[frame] = features.values[index]!;
			imag[frame] = features.values[index + 1]!;
		}
		fft.transform(real, imag);
		store(pair, real, imag);
	}
}

/** The best few places in `a` for up to `segments` parts of `b` taken from its start to its end. */
export function findSegmentPeaks(
	a: SoundFeatures,
	b: SoundFeatures,
	segments: number,
	onProgress: (value: number) => void = () => undefined
): SegmentPeak[] {
	const length = Math.min(SEGMENT_FRAMES, b.frames);
	const minimum = Math.min(MIN_OVERLAP_FRAMES, length, a.frames);
	if (minimum <= 0) return [];
	const fft = new Fft(FFT_FRAMES);
	const starts = segmentStarts(b.frames, length, segments);
	const energyA = energyTotals(a);
	const energyB = energyTotals(b);
	const step = FFT_FRAMES - length + 1;
	const firstLag = minimum - length;
	const lastLag = a.frames - minimum;
	const blocks = Math.ceil((lastLag - firstLag + 1) / step);
	const passes = Math.ceil(starts.length / SEGMENTS_PER_PASS);
	const spectra = new Float32Array(
		PAIRS * FFT_FRAMES * 2 * Math.min(starts.length, SEGMENTS_PER_PASS)
	);
	const blockReal = new Float32Array(PAIRS * FFT_FRAMES);
	const blockImag = new Float32Array(PAIRS * FFT_FRAMES);
	const sumReal = new Float64Array(FFT_FRAMES);
	const sumImag = new Float64Array(FFT_FRAMES);
	const peaks: SegmentPeak[] = [];
	for (let pass = 0; pass < passes; pass++) {
		const group = starts.slice(pass * SEGMENTS_PER_PASS, (pass + 1) * SEGMENTS_PER_PASS);
		const found = group.map((): SegmentPeak[] => []);
		for (const [slot, start] of group.entries())
			transformBands(fft, b, start, length, (pair, real, imag) => {
				const offset = (slot * PAIRS + pair) * FFT_FRAMES * 2;
				spectra.set(real, offset);
				spectra.set(imag, offset + FFT_FRAMES);
			});
		for (let block = 0; block < blocks; block++) {
			const base = firstLag + block * step;
			transformBands(fft, a, base, FFT_FRAMES, (pair, real, imag) => {
				blockReal.set(real, pair * FFT_FRAMES);
				blockImag.set(imag, pair * FFT_FRAMES);
			});
			for (const [slot, start] of group.entries()) {
				sumReal.fill(0);
				sumImag.fill(0);
				for (let pair = 0; pair < PAIRS; pair++) {
					const at = pair * FFT_FRAMES;
					const other = (slot * PAIRS + pair) * FFT_FRAMES * 2;
					for (let bin = 0; bin < FFT_FRAMES; bin++) {
						const ar = blockReal[at + bin]!;
						const ai = blockImag[at + bin]!;
						const br = spectra[other + bin]!;
						const bi = spectra[other + FFT_FRAMES + bin]!;
						sumReal[bin] = sumReal[bin]! + ar * br + ai * bi;
						sumImag[bin] = sumImag[bin]! + ai * br - ar * bi;
					}
				}
				// Swapped arguments run the transform backwards.
				fft.transform(sumImag, sumReal);
				const count = Math.min(step, lastLag - base + 1);
				for (let index = 0; index < count; index++) {
					const lag = base + index;
					const from = Math.max(0, -lag);
					const to = Math.min(length, a.frames - lag);
					const energy =
						(energyA[lag + to]! - energyA[lag + from]!) *
						(energyB[start + to]! - energyB[start + from]!);
					if (energy <= 0) continue;
					// A short overhang matches by luck more easily, so it counts for less.
					const score =
						(sumReal[index]! / FFT_FRAMES / Math.sqrt(energy)) * Math.sqrt((to - from) / length);
					keepPeak(found[slot]!, {
						segment: pass * SEGMENTS_PER_PASS + slot,
						frame: start + length / 2,
						lag: lag - start,
						score
					});
				}
			}
			onProgress((pass * blocks + block + 1) / (passes * blocks));
		}
		peaks.push(...found.flat());
	}
	return peaks;
}

function keepPeak(peaks: SegmentPeak[], peak: SegmentPeak): void {
	if (peak.score <= 0.05) return;
	if (peaks.length === PEAKS_PER_SEGMENT && peak.score <= peaks.at(-1)!.score) return;
	const near = peaks.findIndex((other) => Math.abs(other.lag - peak.lag) < PEAK_DISTANCE_FRAMES);
	if (near >= 0) {
		if (peaks[near]!.score >= peak.score) return;
		peaks.splice(near, 1);
	}
	const at = peaks.findIndex((other) => other.score < peak.score);
	peaks.splice(at < 0 ? peaks.length : at, 0, peak);
	if (peaks.length > PEAKS_PER_SEGMENT) peaks.pop();
}

/** Likeness of `length` frames, from -1 to 1. Null when either side is silent there. */
export function similarity(
	a: SoundFeatures,
	aStart: number,
	b: SoundFeatures,
	bStart: number,
	length: number
): number | null {
	const from = Math.max(0, -aStart, -bStart);
	const to = Math.min(length, a.frames - aStart, b.frames - bStart);
	let product = 0;
	let energyA = 0;
	let energyB = 0;
	const shift = (bStart - aStart) * BANDS;
	const end = (aStart + to) * BANDS;
	const { values } = a;
	const { values: other } = b;
	for (let index = (aStart + from) * BANDS; index < end; index++) {
		const left = values[index]!;
		const right = other[index + shift]!;
		product += left * right;
		energyA += left * left;
		energyB += right * right;
	}
	return energyA > 0 && energyB > 0 ? product / Math.sqrt(energyA * energyB) : null;
}

/** The best lag within `radius` of `lag`, to a fraction of a frame. */
export function searchNear(
	a: SoundFeatures,
	b: SoundFeatures,
	window: { start: number; length: number },
	lag: number,
	radius: number
): { lag: number; score: number } | null {
	const scores: number[] = [];
	for (let shift = -radius; shift <= radius; shift++)
		scores.push(
			similarity(a, window.start + lag + shift, b, window.start, window.length) ??
				Number.NEGATIVE_INFINITY
		);
	const best = scores.indexOf(Math.max(...scores));
	const score = scores[best]!;
	if (!Number.isFinite(score)) return null;
	const before = scores[best - 1];
	const after = scores[best + 1];
	let part = 0;
	if (before !== undefined && after !== undefined && Number.isFinite(before + after)) {
		const bend = before - 2 * score + after;
		if (bend < 0) part = (before - after) / (2 * bend);
	}
	return { lag: lag + best - radius + part, score };
}
