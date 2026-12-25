/**
 * Places many recordings on one clock. Pairs are matched until everything that
 * can be connected is, so two files that never overlap still line up through a
 * third. Recording times only decide which pair is tried first and which of
 * several equal answers is preferred. They never count as proof.
 */
import type { SoundFeatures } from './features';
import { invert, matchFeatures, refineMatch, type PairMatch, type SoundReader } from './match-pair';
import type { SyncedSource, SyncMediaResult } from './types';

export interface Recording {
	mediaId: string;
	/** Null when the file has no sound to listen to. */
	features: SoundFeatures | null;
	read: SoundReader;
	/** ISO time the recording started, when the file says so. */
	recordedAt?: string;
}

export interface MatchedSource extends SyncedSource {
	/** Other offsets that fit just as well, for files that stay unsure. */
	candidates?: number[];
}

export interface MatchedGroup {
	referenceMediaId: string;
	sources: MatchedSource[];
}

export interface MatchedRecordings extends SyncMediaResult {
	sources: MatchedSource[];
	/** Files that match each other but nothing in the main set, each set on its own clock. */
	otherGroups: MatchedGroup[];
}

interface Edge {
	/** Index of the recording whose clock is used. */
	a: number;
	b: number;
	match: PairMatch;
}

interface Place {
	offset: number;
	drift: number;
	confidence: number;
	status: SyncedSource['status'];
	candidates?: number[];
}

const secondsOf = (recording: Recording) =>
	recording.features ? recording.features.frames * recording.features.hopSeconds : 0;

function startOf(recording: Recording): number | null {
	const time = recording.recordedAt ? Date.parse(recording.recordedAt) / 1000 : Number.NaN;
	return Number.isFinite(time) ? time : null;
}

/** Pairs most likely to share sound come first: recorded together, then the most sound. */
function orderedPairs(recordings: Recording[]): Array<[number, number]> {
	const pairs: Array<{ pair: [number, number]; together: number; seconds: number }> = [];
	for (const [a, left] of recordings.entries())
		for (let b = a + 1; b < recordings.length; b++) {
			const right = recordings[b]!;
			if (!left.features || !right.features) continue;
			const leftStart = startOf(left);
			const rightStart = startOf(right);
			const seconds = Math.min(secondsOf(left), secondsOf(right));
			const together =
				leftStart === null || rightStart === null
					? 0
					: Math.min(leftStart + secondsOf(left), rightStart + secondsOf(right)) -
						Math.max(leftStart, rightStart);
			pairs.push({ pair: [a, b], together: Math.max(0, together), seconds });
		}
	return pairs
		.sort((left, right) => right.together - left.together || right.seconds - left.seconds)
		.map(({ pair }) => pair);
}

/** Picks the answer closest to the recording times when the sound alone allows several. */
function preferRecordedTime(match: PairMatch, a: Recording, b: Recording): PairMatch {
	const aStart = startOf(a);
	const bStart = startOf(b);
	if (
		match.status !== 'unsure' ||
		match.candidates.length < 2 ||
		aStart === null ||
		bStart === null
	)
		return match;
	const expected = bStart - aStart;
	const candidates = match.candidates.toSorted(
		(left, right) => Math.abs(left - expected) - Math.abs(right - expected)
	);
	return { ...match, offsetSeconds: candidates[0]!, candidates };
}

function connected(edges: Edge[], count: number): number[] {
	const group = Array.from({ length: count }, (_, index) => index);
	for (const { a, b } of edges) {
		const from = group[b]!;
		const to = group[a]!;
		if (from !== to)
			for (const [index, value] of group.entries()) if (value === from) group[index] = to;
	}
	return group;
}

/** Walks the matches out from `reference`, chaining clocks along the way. */
function placeFrom(reference: number, edges: Edge[]): Map<number, Place> {
	const places = new Map<number, Place>([
		[reference, { offset: 0, drift: 0, confidence: 1, status: 'matched' }]
	]);
	const queue = [reference];
	for (let current = queue.shift(); current !== undefined; current = queue.shift()) {
		const place = places.get(current)!;
		for (const edge of edges) {
			if (edge.a !== current && edge.b !== current) continue;
			const next = edge.a === current ? edge.b : edge.a;
			if (places.has(next)) continue;
			const match = edge.a === current ? edge.match : invert(edge.match);
			const scale = 1 + place.drift;
			const sure = place.status === 'matched' && match.status === 'matched';
			places.set(next, {
				offset: place.offset + match.offsetSeconds * scale,
				drift: scale * (1 + match.drift) - 1,
				confidence: Math.min(place.confidence, match.confidence),
				status: sure ? 'matched' : 'unsure',
				candidates:
					match.status === 'unsure'
						? match.candidates.map((offset) => place.offset + offset * scale)
						: undefined
			});
			queue.push(next);
		}
	}
	return places;
}

function longest(indexes: number[], recordings: Recording[]): number {
	return indexes.reduce((best, index) =>
		secondsOf(recordings[index]!) > secondsOf(recordings[best]!) ? index : best
	);
}

function toSource(mediaId: string, place: Place | undefined): MatchedSource {
	if (!place) return { mediaId, offsetSeconds: 0, driftPpm: 0, confidence: 0, status: 'unmatched' };
	const source: MatchedSource = {
		mediaId,
		offsetSeconds: place.offset,
		driftPpm: place.drift * 1e6,
		confidence: place.confidence,
		status: place.status
	};
	if (place.candidates) source.candidates = place.candidates;
	return source;
}

export async function matchRecordings(
	recordings: Recording[],
	onProgress: (value: number) => void = () => undefined
): Promise<MatchedRecordings> {
	const matched: Edge[] = [];
	const unsure: Edge[] = [];
	const pairs = orderedPairs(recordings);
	for (const [index, [a, b]] of pairs.entries()) {
		const groups = connected(matched, recordings.length);
		if (groups[a] !== groups[b]) {
			const left = recordings[a]!;
			const right = recordings[b]!;
			const found = matchFeatures(left.features!, right.features!, (value) =>
				onProgress((index + value * 0.9) / pairs.length)
			);
			if (found.status !== 'unmatched') {
				const match = await refineMatch(
					preferRecordedTime(found, left, right),
					{ seconds: secondsOf(left), read: left.read },
					{ seconds: secondsOf(right), read: right.read }
				);
				(match.status === 'matched' ? matched : unsure).push({ a, b, match });
			}
		}
		onProgress((index + 1) / pairs.length);
	}

	const groups = connected(matched, recordings.length);
	const sets = [...new Set(groups)]
		.map((group) => recordings.flatMap((_, index) => (groups[index] === group ? [index] : [])))
		.sort(
			(left, right) =>
				right.length - left.length ||
				secondsOf(recordings[longest(right, recordings)]!) -
					secondsOf(recordings[longest(left, recordings)]!)
		);
	const main = sets[0] ?? [];
	const reference = longest(main, recordings);
	// Unsure pairs only reach files that nothing else connects, the most convincing first.
	const places = placeFrom(reference, [
		...matched,
		...unsure.toSorted((left, right) => right.match.confidence - left.match.confidence)
	]);
	const otherGroups = sets
		.slice(1)
		.filter((set) => set.length > 1 && !set.some((index) => places.has(index)))
		.map((set) => {
			const own = longest(set, recordings);
			const inside = placeFrom(own, matched);
			return {
				referenceMediaId: recordings[own]!.mediaId,
				sources: set.map((index) => toSource(recordings[index]!.mediaId, inside.get(index)))
			};
		});
	return {
		referenceMediaId: recordings[reference]!.mediaId,
		sources: recordings.map((recording, index) => toSource(recording.mediaId, places.get(index))),
		otherGroups
	};
}
