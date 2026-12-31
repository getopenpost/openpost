import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { TimelineItem, TimelineTrack } from '../project/types';
import { addRange, complementRanges, subtractRange, type SourceRange } from './actions/quick-trim';
import {
	normalizeRippleIntervals,
	syncLockCutsForRemovedIntervals,
	type TimeInterval
} from './actions/sync-lock-ripple';
import { splitTimelineItem } from './split-item';
import {
	getMaxStartExtension,
	getMaxTimelineDuration,
	timelineToSourceFrames
} from './utils/source-calculations';
import {
	calculateTrimSourceUpdate,
	clampToAdjacentItems,
	clampTrimAmount,
	type TrimHandle
} from './utils/trim-utils';

// The same cases on every run. OPENPOST_PBT_SEED=<n> explores others.
const settings = {
	seed: Number(process.env.OPENPOST_PBT_SEED) || 0x5eed1234,
	numRuns: 150
};
const heavier = { ...settings, numRuns: 100 };

describe('quick trim ranges', () => {
	const duration = 10;
	/** The shortest range worth keeping, in seconds. */
	const minimum = 0.05;
	const seconds = fc.oneof(
		fc.integer({ min: -100, max: 1100 }).map((hundredths) => hundredths / 100),
		fc.double({ min: -1, max: 11, noNaN: true })
	);
	const range = fc.record({ start: seconds, end: seconds });
	const ranges = fc.array(range, { maxLength: 6 });
	const longRange = range.filter(({ start, end }) => {
		const inside = (value: number) => Math.max(0, Math.min(duration, value));
		return Math.abs(inside(end) - inside(start)) >= minimum;
	});
	const covers = (kept: readonly SourceRange[], second: number) =>
		kept.some(({ start, end }) => second > start && second < end);

	function expectClean(kept: readonly SourceRange[]) {
		let cursor = -1;
		for (const { start, end } of kept) {
			expect(start).toBeGreaterThan(cursor);
			expect(end - start).toBeGreaterThanOrEqual(minimum);
			cursor = end;
		}
		if (kept.length > 0) expect(kept[0]!.start).toBeGreaterThanOrEqual(0);
		expect(cursor).toBeLessThanOrEqual(duration);
	}

	it('stay sorted, apart and inside the source, however often a range is added', async () => {
		await fc.assert(
			fc.property(ranges, longRange, (kept, added) => {
				const once = addRange(kept, added, duration);
				expectClean(once);
				expect(addRange(once, added, duration)).toEqual(once);
			}),
			settings
		);
	});

	it('lose exactly what is taken out', async () => {
		await fc.assert(
			fc.property(ranges, longRange, seconds, (source, removed, second) => {
				const overlapping = source.reduce<SourceRange[]>(
					(kept, next) => addRange(kept, next, duration),
					[]
				);
				const [start, end] = [removed.start, removed.end].toSorted((a, b) => a - b);
				for (const before of [overlapping, addRange(source, removed, duration)]) {
					const after = subtractRange(before, removed, duration);
					expectClean(after);
					expect(subtractRange(after, removed, duration)).toEqual(after);
					for (const piece of after) {
						expect(piece.end <= start! || piece.start >= end!).toBe(true);
						expect(covers(before, (piece.start + piece.end) / 2)).toBe(true);
					}
					if (covers(after, second)) expect(covers(before, second)).toBe(true);
				}
			}),
			heavier
		);
	});

	it('come back when their gaps are inverted', async () => {
		const cuts = fc.uniqueArray(fc.integer({ min: 0, max: 100 }), {
			maxLength: 10
		});
		await fc.assert(
			fc.property(cuts, (tenths) => {
				const edges = tenths.toSorted((a, b) => a - b).map((tenth) => tenth / 10);
				const kept: SourceRange[] = [];
				for (let index = 0; index + 1 < edges.length; index += 2)
					kept.push({ start: edges[index]!, end: edges[index + 1]! });
				const removed = complementRanges(kept, duration);
				expectClean(removed);
				expect(complementRanges(removed, duration)).toEqual(kept);
			}),
			settings
		);
	});

	it('joins short ranges that touch before judging their length', async () => {
		await fc.assert(
			fc.property(fc.nat(900), fc.integer({ min: 3, max: 12 }), (start, count) => {
				const edge = (index: number) => (start + 2 * index) / 100;
				const pieces = Array.from({ length: count }, (_, index) => ({
					start: edge(index),
					end: edge(index + 1)
				}));
				const [first, ...rest] = pieces;
				expect(addRange(rest.toReversed(), first!, duration)).toEqual([
					{ start: edge(0), end: edge(count) }
				]);
			}),
			settings
		);
	});

	it('keeps two touching ranges that are long enough only together', () => {
		expect(addRange([{ start: 1, end: 1.03 }], { start: 1.03, end: 1.06 }, 10)).toEqual([
			{ start: 1, end: 1.06 }
		]);
	});

	it('adds nothing when the removed range starts before a kept one', () => {
		expect(subtractRange([{ start: 5, end: 10 }], { start: 3, end: 7 }, 10)).toEqual([
			{ start: 7, end: 10 }
		]);
	});
});

const clip = (overrides: Partial<TimelineItem>): TimelineItem => ({
	id: 'clip',
	trackId: 'V1',
	from: 0,
	durationInFrames: 30,
	label: 'Clip',
	type: 'video',
	...overrides
});

describe('sync-locked ripple', () => {
	const frame = fc.oneof(
		fc.integer({ min: -20, max: 120 }),
		fc.double({ min: -20, max: 120, noNaN: true })
	);
	const intervals = fc.array(fc.record({ start: frame, end: frame }), {
		maxLength: 6
	});
	/** The whole frames intervals cover, counted one by one. */
	const framesOf = (values: readonly TimeInterval[]) => {
		const frames = new Set<number>();
		for (const { start, end } of values)
			for (let at = Math.max(0, Math.round(start)); at < Math.round(end); at++) frames.add(at);
		return frames;
	};

	it('merges intervals into sorted ones that cover the same frames', async () => {
		await fc.assert(
			fc.property(intervals, (values) => {
				const merged = normalizeRippleIntervals(values);
				let cursor = -1;
				for (const { start, end } of merged) {
					expect(start).toBeGreaterThan(cursor);
					expect(end).toBeGreaterThan(start);
					cursor = end;
				}
				expect(framesOf(merged)).toEqual(framesOf(values));
				expect(normalizeRippleIntervals(merged)).toEqual(merged);
			}),
			settings
		);
	});

	it('names every clip it will cut with the exact number of frames, in any order', async () => {
		const track = (id: string, overrides: Partial<TimelineTrack> = {}): TimelineTrack => ({
			id,
			name: id,
			kind: 'video',
			height: 48,
			locked: false,
			syncLock: true,
			visible: true,
			muted: false,
			solo: false,
			order: 0,
			...overrides
		});
		const tracks = [
			track('edited'),
			track('V1'),
			track('V2'),
			track('locked', { locked: true }),
			track('free', { syncLock: false })
		];
		const items = fc
			.array(
				fc.record({
					trackId: fc.constantFrom(...tracks.map(({ id }) => id)),
					from: fc.nat(90),
					durationInFrames: fc.integer({ min: 1, max: 40 })
				}),
				{ maxLength: 8 }
			)
			.map((entries) => entries.map((entry, index) => clip({ ...entry, id: `clip-${index}` })));
		const cases = fc.tuple(items, intervals).chain(([clips, removed]) =>
			fc.record({
				clips: fc.constant(clips),
				removed: fc.constant(removed),
				shuffledClips: fc.shuffledSubarray(clips, { minLength: clips.length }),
				shuffledRemoved: fc.shuffledSubarray(removed, {
					minLength: removed.length
				})
			})
		);
		await fc.assert(
			fc.property(cases, ({ clips, removed, shuffledClips, shuffledRemoved }) => {
				const cuts = (from: TimelineItem[], without: TimeInterval[]) =>
					new Map(
						syncLockCutsForRemovedIntervals({
							items: from,
							tracks,
							editedTrackIds: new Set(['edited']),
							intervals: without
						}).map(({ itemId, frames }) => [itemId, frames])
					);
				const gone = framesOf(removed);
				const expected = new Map<string, number>();
				for (const item of clips) {
					if (!['V1', 'V2'].includes(item.trackId)) continue;
					let frames = 0;
					for (let at = item.from; at < item.from + item.durationInFrames; at++)
						if (gone.has(at)) frames += 1;
					if (frames > 0) expected.set(item.id, frames);
				}
				expect(cuts(clips, removed)).toEqual(expected);
				expect(cuts(shuffledClips, shuffledRemoved)).toEqual(expected);
			}),
			heavier
		);
	});
});

describe('clips with a source', () => {
	const timelineFps = fc.constantFrom(24, 25, 30, 60);
	/** A clip that plays part of its file, as the editor stores it. */
	const sourced = fc
		.record({
			fps: timelineFps,
			from: fc.nat(500),
			sourceFps: fc.constantFrom(23.976, 24, 25, 29.97, 30, 60),
			speed: fc.oneof(fc.constant(1), fc.double({ min: 0.1, max: 16, noNaN: true })),
			sourceStart: fc.nat(300),
			available: fc.integer({ min: 1, max: 900 }),
			portion: fc.double({ min: 0, max: 1, noNaN: true })
		})
		.map(({ fps, from, sourceFps, speed, sourceStart, available, portion }) => {
			const sourceDuration = sourceStart + available;
			const longest = getMaxTimelineDuration(sourceDuration, sourceStart, speed, sourceFps, fps);
			const durationInFrames = Math.max(1, Math.round(longest * portion));
			const played = timelineToSourceFrames(durationInFrames, speed, fps, sourceFps);
			const item = clip({
				from,
				durationInFrames,
				sourceFps,
				speed,
				sourceStart,
				sourceDuration,
				sourceEnd: Math.min(sourceDuration, sourceStart + Math.max(1, played))
			});
			return { item, fps };
		});

	it('never plan more timeline than their file can fill', async () => {
		await fc.assert(
			fc.property(sourced, ({ item, fps }) => {
				const { sourceStart = 0, sourceDuration = 0, sourceFps, speed = 1 } = item;
				const longest = getMaxTimelineDuration(sourceDuration, sourceStart, speed, sourceFps, fps);
				const before = getMaxStartExtension(sourceStart, speed, sourceFps, fps);
				const source = (frames: number) => timelineToSourceFrames(frames, speed, fps, sourceFps);
				expect(source(longest)).toBeLessThanOrEqual(sourceDuration - sourceStart);
				expect(source(before)).toBeLessThanOrEqual(sourceStart);
			}),
			settings
		);
	});

	it('split into two halves that together play the same frames', async () => {
		await fc.assert(
			fc.property(sourced, fc.nat(1000), ({ item, fps }, position) => {
				fc.pre(item.durationInFrames > 1);
				const cut = 1 + (position % (item.durationInFrames - 1));
				const { left, right } = splitTimelineItem(item, cut, fps)!;
				const placed = ({ from, durationInFrames }: TimelineItem) => [from, durationInFrames];
				expect([placed(left), placed(right)]).toEqual([
					[item.from, cut],
					[item.from + cut, item.durationInFrames - cut]
				]);
				expect([left.sourceStart, left.sourceEnd, right.sourceEnd]).toEqual([
					item.sourceStart,
					right.sourceStart,
					item.sourceEnd
				]);
				expect([left.id, right.id].filter((id) => id === item.id)).toEqual([item.id]);
			}),
			heavier
		);
	});

	it('are not split outside their own frames', async () => {
		await fc.assert(
			fc.property(sourced, fc.nat(50), ({ item, fps }, beyond) => {
				expect(splitTimelineItem(item, -beyond, fps)).toBeNull();
				expect(splitTimelineItem(item, item.durationInFrames + beyond, fps)).toBeNull();
			}),
			settings
		);
	});

	it('trim within their file, one frame and their neighbours', async () => {
		const neighbour = fc.record({
			gap: fc.nat(40),
			length: fc.integer({ min: 1, max: 40 })
		});
		await fc.assert(
			fc.property(
				sourced,
				fc.constantFrom<TrimHandle>('start', 'end'),
				fc.integer({ min: -1500, max: 1500 }),
				fc.tuple(neighbour, neighbour),
				fc.boolean(),
				fc.boolean(),
				({ item: forward, fps }, handle, wanted, [before, after], isReversed, excluded) => {
					const item = { ...forward, isReversed };
					const end = item.from + item.durationInFrames;
					const siblings = [
						clip({
							id: 'before',
							from: item.from - before.gap - before.length,
							durationInFrames: before.length
						}),
						clip({
							id: 'after',
							from: end + after.gap,
							durationInFrames: after.length
						})
					];
					const free = clip({
						id: 'elsewhere',
						trackId: 'V2',
						from: 0,
						durationInFrames: 5000
					});
					const partner = excluded ? new Set(['before', 'after']) : undefined;

					const { clampedAmount } = clampTrimAmount(item, handle, wanted, fps);
					const amount = clampToAdjacentItems(
						item,
						handle,
						clampedAmount,
						[free, item, ...siblings],
						partner
					);
					const from = handle === 'start' ? item.from + amount : item.from;
					const trimmedEnd = handle === 'end' ? end + amount : end;
					expect(trimmedEnd - from).toBeGreaterThanOrEqual(1);
					// Never further than asked, and never the other way.
					expect(Math.abs(amount)).toBeLessThanOrEqual(Math.abs(wanted));
					expect(amount * wanted).toBeGreaterThanOrEqual(0);
					if (!excluded) {
						for (const sibling of siblings) {
							const apart =
								sibling.from + sibling.durationInFrames <= from || sibling.from >= trimmedEnd;
							expect(apart).toBe(true);
						}
					}

					const source = {
						...item,
						...calculateTrimSourceUpdate(item, handle, amount, trimmedEnd - from, fps)
					};
					expect(source.sourceStart).toBeGreaterThanOrEqual(0);
					expect(source.sourceStart).toBeLessThan(source.sourceEnd!);
					expect(source.sourceEnd).toBeLessThanOrEqual(source.sourceDuration!);
				}
			),
			settings
		);
	});

	it('does not shorten a reversed clip that already plays its whole source', () => {
		// 2 source frames at 25 fps last 1.92 timeline frames at 24 fps.
		const item = clip({
			durationInFrames: 2,
			sourceFps: 25,
			speed: 1,
			sourceStart: 0,
			sourceEnd: 2,
			sourceDuration: 2,
			isReversed: true
		});
		expect(clampTrimAmount(item, 'end', 1, 24)).toEqual({ clampedAmount: 0, maxExtend: 0 });
		expect(calculateTrimSourceUpdate(item, 'end', 0, 2, 24)).toEqual({ sourceStart: 0 });
		expect(clampTrimAmount(item, 'end', -1, 24).clampedAmount).toBe(-1);
	});
});
