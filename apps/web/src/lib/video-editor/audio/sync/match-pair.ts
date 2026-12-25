/**
 * Decides whether two recordings heard the same thing, and when. Parts spread
 * over the shorter one vote for an offset, the best offsets are then checked
 * window by window along the whole overlap. A match needs windows that agree
 * and a clear lead over every other offset, so repeating music ends up unsure
 * instead of confidently wrong.
 */
import {
	findSegmentPeaks,
	MAX_SEGMENTS,
	searchNear,
	similarity,
	type SegmentPeak
} from './correlate';
import { FINE_HOP_SECONDS, measureFeatures, type SoundFeatures } from './features';

/** Maps `b` onto `a`: time in a = offsetSeconds + time in b * (1 + drift). */
export interface PairMatch {
	status: 'matched' | 'unsure' | 'unmatched';
	offsetSeconds: number;
	drift: number;
	confidence: number;
	/** Every offset that fits, best first. More than one means the sound repeats. */
	candidates: number[];
}

/** Reads mono sound from a recording's own clock. Parts outside the recording are silent. */
export type SoundReader = (
	startSeconds: number,
	durationSeconds: number
) => Promise<{ samples: Float32Array; sampleRate: number }>;

interface Line {
	offset: number;
	drift: number;
}
interface Point {
	time: number;
	offset: number;
}

/** Recorders' clocks differ by less than this. */
const MAX_DRIFT = 300e-6;
const AGREE_SECONDS = 0.04;
/** Offsets closer than this are the same answer, not rivals. */
const SAME_SECONDS = 0.25;
const MAX_CANDIDATES = 8;
/** A first look at a few parts settles most pairs. Anything less than obvious gets the full search. */
const QUICK_SEGMENTS = 24;
const QUICK_STRENGTH = 4;
const QUICK_LEAD = 0.5;
const QUICK_AGREEMENT = 0.8;
const VERIFY_WINDOWS = 12;
const VERIFY_SECONDS = 20;
const VERIFY_MIN_SECONDS = 2.5;
const MATCH_SCORE = 0.25;
const MATCH_LEAD = 0.25;
const MATCH_AGREEMENT = 0.6;
const UNSURE_SCORE = 0.2;
/**
 * Likeness times the square root of the seconds compared. The best chance
 * offset of unrelated recordings reaches about 1.1 whatever their length.
 */
const MATCH_STRENGTH = 1.6;
const UNSURE_STRENGTH = 1.3;
const REFINE_WINDOWS = 8;
const REFINE_SECONDS = 8;
const REFINE_RADIUS_SECONDS = 0.06;
/** Shorter overlaps cannot tell clock drift from measuring noise. */
const DRIFT_SPAN_SECONDS = 60;

function median(values: number[]): number {
	const sorted = values.toSorted((left, right) => left - right);
	const middle = sorted.length >> 1;
	return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/** A straight line through most of the points, ignoring windows that went astray. */
export function fitLine(points: Point[]): Line {
	const times = points.map((point) => point.time);
	const span = Math.max(...times) - Math.min(...times);
	const slopes: number[] = [];
	if (points.length >= 3 && span >= DRIFT_SPAN_SECONDS)
		for (const [index, left] of points.entries())
			for (const right of points.slice(index + 1))
				if (right.time - left.time > span / 4)
					slopes.push((right.offset - left.offset) / (right.time - left.time));
	const drift = slopes.length ? median(slopes) : 0;
	const bounded = Math.abs(drift) <= MAX_DRIFT ? drift : 0;
	return {
		offset: median(points.map((point) => point.offset - bounded * point.time)),
		drift: bounded
	};
}

const at = (line: Line, time: number) => line.offset + line.drift * time;

/** Groups peaks from different segments that tell the same story, best supported first. */
function candidateLines(peaks: SegmentPeak[], hop: number): Line[] {
	const seeds = peaks.toSorted((left, right) => right.score - left.score);
	const clusters = seeds.map((seed) => {
		const members = new Map<number, SegmentPeak>();
		for (const peak of peaks) {
			const apart = Math.abs(peak.lag - seed.lag) * hop;
			if (apart > AGREE_SECONDS + MAX_DRIFT * Math.abs(peak.frame - seed.frame) * hop) continue;
			const known = members.get(peak.segment);
			if (!known || known.score < peak.score) members.set(peak.segment, peak);
		}
		const list = [...members.values()];
		return { seed, list, weight: list.reduce((sum, peak) => sum + peak.score ** 2, 0) };
	});
	clusters.sort((left, right) => right.weight - left.weight);
	const kept: typeof clusters = [];
	for (const cluster of clusters) {
		if (kept.length === MAX_CANDIDATES) break;
		const same = kept.some(
			({ seed }) =>
				Math.abs(seed.lag - cluster.seed.lag) * hop <=
				SAME_SECONDS + MAX_DRIFT * Math.abs(seed.frame - cluster.seed.frame) * hop
		);
		if (!same) kept.push(cluster);
	}
	return kept.map(({ list }) =>
		fitLine(list.map((peak) => ({ time: peak.frame * hop, offset: peak.lag * hop })))
	);
}

/** The part of `b` that `a` also covers, in b's own time. */
function overlap(a: number, b: number, line: Line) {
	return {
		start: Math.max(0, -line.offset / (1 + line.drift)),
		end: Math.min(b, (a - line.offset) / (1 + line.drift))
	};
}

function windowsIn(range: { start: number; end: number }, count: number, length: number) {
	const last = range.end - range.start - length;
	return Array.from(
		{ length: count },
		(_, index) => range.start + (count > 1 ? (last * index) / (count - 1) : last / 2)
	);
}

interface Verdict {
	line: Line;
	score: number;
	agreement: number;
	windows: number;
	/** Score weighed by how much sound supports it, see `MATCH_STRENGTH`. */
	strength: number;
	/** The same on a scale where minutes of extra sound stop counting. */
	evidence: number;
}

function verify(a: SoundFeatures, b: SoundFeatures, guess: Line): Verdict | null {
	const hop = a.hopSeconds;
	const range = overlap(a.frames * hop, b.frames * hop, guess);
	const shared = range.end - range.start;
	if (shared < VERIFY_MIN_SECONDS) return null;
	const count = Math.min(VERIFY_WINDOWS, Math.max(1, Math.floor(shared / VERIFY_MIN_SECONDS)));
	const seconds = Math.min(VERIFY_SECONDS, shared / count);
	const length = Math.floor(seconds / hop);
	const found = windowsIn(range, count, seconds).flatMap((start) => {
		const time = start + seconds / 2;
		const window = { start: Math.round(start / hop), length };
		const best = searchNear(a, b, window, Math.round(at(guess, time) / hop), 15);
		return best ? [{ time, window, offset: best.lag * hop }] : [];
	});
	if (found.length === 0) return null;
	const line = fitLine(found);
	const agreeing = found.filter(
		(point) => Math.abs(point.offset - at(line, point.time)) <= AGREE_SECONDS
	);
	const scores = found.map(({ time, window }) => {
		const lag = Math.round(at(line, time) / hop);
		return Math.max(
			...[-1, 0, 1].map(
				(shift) => similarity(a, window.start + lag + shift, b, window.start, window.length) ?? 0
			)
		);
	});
	const score = scores.reduce((sum, value) => sum + value, 0) / scores.length;
	const heard = found.length * seconds;
	return {
		line,
		score,
		agreement: agreeing.length / found.length,
		windows: found.length,
		strength: score * Math.sqrt(heard),
		evidence: score * Math.sqrt(heard / (heard + 10))
	};
}

/** Checked offsets, best supported first. `a` is the longer recording. */
function verdictsFor(
	a: SoundFeatures,
	b: SoundFeatures,
	segments: number,
	onProgress: (value: number) => void
) {
	return candidateLines(findSegmentPeaks(a, b, segments, onProgress), a.hopSeconds)
		.flatMap((line) => verify(a, b, line) ?? [])
		.sort((left, right) => right.evidence - left.evidence);
}

/** Offsets that are not just another reading of the best one, and how far ahead of them it is. */
function rivalsOf(best: Verdict, verdicts: Verdict[]) {
	const rivals = verdicts.filter(
		({ line }) => Math.abs(line.offset - best.line.offset) > SAME_SECONDS
	);
	return { rivals, lead: 1 - Math.max(0, rivals[0]?.evidence ?? 0) / best.evidence };
}

function isObvious(verdicts: Verdict[]): boolean {
	const [best] = verdicts;
	return (
		best !== undefined &&
		best.score >= MATCH_SCORE &&
		best.strength >= QUICK_STRENGTH &&
		best.agreement >= QUICK_AGREEMENT &&
		rivalsOf(best, verdicts).lead >= QUICK_LEAD
	);
}

/** Compares two feature streams from the same `hopSeconds`. */
export function matchFeatures(
	a: SoundFeatures,
	b: SoundFeatures,
	onProgress: (value: number) => void = () => undefined
): PairMatch {
	if (b.frames > a.frames) return invert(matchFeatures(b, a, onProgress));
	const share = QUICK_SEGMENTS / (QUICK_SEGMENTS + MAX_SEGMENTS);
	let verdicts = verdictsFor(a, b, QUICK_SEGMENTS, (value) => onProgress(value * share));
	if (!isObvious(verdicts))
		verdicts = verdictsFor(a, b, MAX_SEGMENTS, (value) => onProgress(share + value * (1 - share)));
	const best = verdicts[0];
	if (!best || best.score < UNSURE_SCORE || best.strength < UNSURE_STRENGTH)
		return { status: 'unmatched', offsetSeconds: 0, drift: 0, confidence: 0, candidates: [] };
	const { rivals, lead } = rivalsOf(best, verdicts);
	const matched =
		best.score >= MATCH_SCORE &&
		best.strength >= MATCH_STRENGTH &&
		lead >= MATCH_LEAD &&
		best.windows >= 2 &&
		best.agreement >= MATCH_AGREEMENT;
	const certainty =
		Math.min(1, best.score / 0.5) * Math.min(1, lead / 0.6) * Math.min(1, best.agreement / 0.9);
	return {
		status: matched ? 'matched' : 'unsure',
		offsetSeconds: best.line.offset,
		drift: best.line.drift,
		confidence: matched ? 0.5 + certainty / 2 : Math.min(0.49, certainty / 2),
		candidates: [
			best.line.offset,
			...rivals
				.filter(({ evidence }) => evidence > best.evidence * (1 - MATCH_LEAD))
				.map(({ line }) => line.offset)
		]
	};
}

/** The same match seen from the other recording. */
export function invert(match: PairMatch): PairMatch {
	const scale = 1 / (1 + match.drift);
	return {
		...match,
		offsetSeconds: -match.offsetSeconds * scale,
		drift: scale - 1,
		candidates: match.candidates.map((offset) => -offset * scale)
	};
}

/** Listens again at five times the detail to place a match within about a millisecond. */
export async function refineMatch(
	match: PairMatch,
	a: { seconds: number; read: SoundReader },
	b: { seconds: number; read: SoundReader }
): Promise<PairMatch> {
	const guess = { offset: match.offsetSeconds, drift: match.drift };
	const range = overlap(a.seconds, b.seconds, guess);
	const shared = range.end - range.start;
	const count = Math.min(REFINE_WINDOWS, Math.max(1, Math.floor(shared / REFINE_SECONDS)));
	const seconds = Math.min(REFINE_SECONDS, shared);
	const margin = REFINE_RADIUS_SECONDS;
	const radius = Math.round(margin / FINE_HOP_SECONDS);
	const points: Point[] = [];
	for (const start of windowsIn(range, count, seconds)) {
		const time = start + seconds / 2;
		// Whole milliseconds keep both reads on exact, comparable positions.
		const bStart = Math.round(start * 1000) / 1000;
		const aStart = Math.round((bStart + at(guess, time)) * 1000) / 1000;
		const [heardA, heardB] = await Promise.all([a.read(aStart, seconds), b.read(bStart, seconds)]);
		const fineA = measureFeatures(heardA.samples, heardA.sampleRate, FINE_HOP_SECONDS);
		const fineB = measureFeatures(heardB.samples, heardB.sampleRate, FINE_HOP_SECONDS);
		const length = Math.min(fineA.frames, fineB.frames) - radius * 2;
		if (length <= 0) continue;
		const best = searchNear(fineA, fineB, { start: radius, length }, 0, radius);
		if (!best || best.score < MATCH_SCORE / 2) continue;
		points.push({ time, offset: aStart - bStart + best.lag * FINE_HOP_SECONDS });
	}
	if (points.length === 0) return match;
	const rough = fitLine(points);
	const close = points.filter((point) => Math.abs(point.offset - at(rough, point.time)) <= 0.01);
	const line = close.length >= 2 ? leastSquares(close, rough) : rough;
	return {
		...match,
		offsetSeconds: line.offset,
		drift: line.drift,
		candidates: [line.offset, ...match.candidates.slice(1)]
	};
}

/** Averages out what is left of the measuring noise once stray windows are gone. */
function leastSquares(points: Point[], rough: Line): Line {
	const time = points.reduce((sum, point) => sum + point.time, 0) / points.length;
	const offset = points.reduce((sum, point) => sum + point.offset, 0) / points.length;
	if (rough.drift === 0) return { offset, drift: 0 };
	let product = 0;
	let square = 0;
	for (const point of points) {
		product += (point.time - time) * (point.offset - offset);
		square += (point.time - time) ** 2;
	}
	const drift = square > 0 ? product / square : 0;
	return { offset: offset - drift * time, drift };
}
