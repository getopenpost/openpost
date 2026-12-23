import { describe, expect, it } from 'vitest';
import {
	planTimes,
	planWeek,
	type PlanDraft,
	type PlanInput,
	type PlanPost,
	type PlanTime
} from './plan-week.ts';

// 5 January 2026 is a Monday.
const week = Array.from(
	{ length: 7 },
	(_, index) => `2026-01-${String(5 + index).padStart(2, '0')}`
);
const next = Array.from({ length: 7 }, (_, index) => `2026-01-${12 + index}`);
const draft = (id: string, networks = ['x'], extra: Partial<PlanDraft> = {}): PlanDraft => ({
	id,
	networks,
	series: '',
	ready: true,
	...extra
});
const time = (day: string, clock: string, extra: Partial<PlanTime> = {}): PlanTime => ({
	at: `${day}T${clock}:00Z`,
	day,
	slot: true,
	usual: 0,
	best: false,
	...extra
});
const post = (day: string, clock: string, networks = ['x'], series = ''): PlanPost => ({
	at: `${day}T${clock}:00Z`,
	day,
	networks,
	series
});
const plan = (input: Partial<PlanInput>) =>
	planWeek({
		drafts: [],
		times: week.flatMap((day) => [time(day, '09:00'), time(day, '18:00')]),
		posts: [],
		kept: new Map(),
		perWeek: 5,
		weeks: [week],
		seed: 0,
		...input
	});
const drafts = (count: number, networks?: string[]) =>
	Array.from({ length: count }, (_, index) => draft(`d${index}`, networks));
const spots = (result: ReturnType<typeof plan>) =>
	result.places.map(({ id, at }) => `${id} ${at.slice(5, 16)}`);

describe('planWeek', () => {
	it('leaves the others where they are when one moves', () => {
		const before = plan({ drafts: drafts(3), perWeek: 3 });
		const held = new Map(before.places.map(({ id, at }) => [id, at]));
		const moved = { at: `${week[1]}T10:15:00Z`, day: week[1] };
		const after = plan({ drafts: drafts(3), perWeek: 3, held, kept: new Map([['d0', moved]]) });
		expect(after.places.filter(({ id }) => id !== 'd0')).toEqual(
			before.places.filter(({ id }) => id !== 'd0')
		);
	});

	it('moves a held draft only when its place no longer works', () => {
		const held = new Map([
			['d0', `${week[2]}T09:00:00Z`],
			['d1', `${week[4]}T09:00:00Z`]
		]);
		const result = plan({
			drafts: drafts(2),
			held,
			posts: [post(week[2], '10:00')],
			perWeek: 3
		});
		const at = (id: string) => result.places.find((place) => place.id === id)?.at;
		expect(at('d1')).toBe(held.get('d1'));
		expect(at('d0')).toBeDefined();
		expect(at('d0')).not.toBe(held.get('d0'));
	});

	it('spreads posts over days before it doubles one up, and keeps the rest waiting', () => {
		const result = plan({ drafts: drafts(6), perWeek: 3 });
		expect(result.places.map(({ day }) => day)).toEqual([week[0], week[3], week[6]]);
		expect(result.waiting).toEqual(['d3', 'd4', 'd5']);
	});

	it('gives the same plan for the same input and another for another seed', () => {
		const input = { drafts: drafts(5) };
		expect(plan({ ...input, seed: 4 })).toEqual(plan({ ...input, seed: 4 }));
		expect(spots(plan({ ...input, seed: 4 }))).not.toEqual(spots(plan({ ...input, seed: 5 })));
	});

	it('counts the posts already there toward the week', () => {
		const result = plan({
			drafts: drafts(4),
			posts: [post(week[0], '09:00'), post(week[1], '09:00'), post('2026-01-04', '09:00')],
			perWeek: 3
		});
		expect(result.places).toHaveLength(1);
		expect(result.waiting).toHaveLength(3);
	});

	it.each([0, 1, 2, 3])('never puts one network twice within four hours, seed %i', (seed) => {
		const result = plan({
			drafts: [...drafts(4, ['x', 'threads']), draft('other', ['linkedin'])],
			times: ['08:00', '10:00', '11:59', '12:00'].map((clock) => time(week[0], clock)),
			posts: [post(week[0], '16:30', ['threads'])],
			perWeek: 9,
			seed
		});
		const hours = result.places
			.filter(({ id }) => id !== 'other')
			.map(({ at }) => Date.parse(at) / 3_600_000);
		expect(hours.length).toBeGreaterThan(0);
		for (let index = 1; index < hours.length; index++)
			expect(hours[index] - hours[index - 1]).toBeGreaterThanOrEqual(4);
		expect(result.places.some(({ id }) => id === 'other')).toBe(true);
	});

	it('uses posting times before hours that did well, and well-doing posting times first', () => {
		const result = plan({
			drafts: [draft('a'), draft('b'), draft('c')],
			times: [
				time(week[0], '09:00'),
				time(week[2], '09:00', { usual: 2, best: true }),
				time(week[4], '20:00', { slot: false, usual: 1.6 })
			]
		});
		expect(result.places.map(({ id, day, why }) => [id, day, why])).toEqual([
			['b', week[0], 'slot'],
			['a', week[2], 'best'],
			['c', week[4], 'good']
		]);
	});

	it('leaves chosen places alone through a shuffle and plans around them', () => {
		const kept = new Map([['d2', { at: `${week[1]}T07:15:00Z`, day: week[1] }]]);
		for (const seed of [0, 7, 8]) {
			const { places } = plan({ drafts: drafts(4), kept, seed });
			expect(places).toContainEqual({ id: 'd2', ...kept.get('d2')!, why: 'yours' });
			expect(places.filter(({ day }) => day === week[1])).toHaveLength(1);
		}
	});

	it('places drafts that can go out before those that need something, and asked ones first', () => {
		const list = [draft('broken', ['x'], { ready: false }), draft('fine'), draft('asked')];
		expect(plan({ drafts: list, perWeek: 2 }).waiting).toEqual(['broken']);
		expect(plan({ drafts: list, perWeek: 1, first: ['broken'] }).places[0].id).toBe('broken');
	});

	it('keeps posts of one series on different days', () => {
		const series = [1, 2, 3].map((part) => draft(`part${part}`, [`n${part}`], { series: 's' }));
		const result = plan({
			drafts: series,
			times: [time(week[0], '09:00'), time(week[0], '18:00'), time(week[1], '09:00')],
			posts: []
		});
		expect(new Set(result.places.map(({ day }) => day)).size).toBe(result.places.length);
		expect(result.waiting).toEqual(['part3']);
	});

	it('opens a later week only for drafts that are left', () => {
		const times = [...week, ...next].map((day) => time(day, '09:00'));
		const result = plan({ drafts: drafts(5), times, perWeek: 3, weeks: [week, next] });
		expect(result.places.filter(({ day }) => week.includes(day))).toHaveLength(3);
		expect(result.places.filter(({ day }) => next.includes(day))).toHaveLength(2);
		expect(result.waiting).toEqual([]);
	});
});

describe('planTimes', () => {
	const instant = (day: string, clock: string) => `${day}T${clock}:00Z`;
	const input = {
		days: [
			{ key: week[0], weekday: 1 },
			{ key: week[1], weekday: 2 }
		],
		slots: (day: string) => (day === week[0] ? ['08:00', '12:00'] : []),
		instant,
		earliest: Date.parse(`${week[0]}T08:00:00Z`)
	};

	it('adds hours that did well twice or more, and never the past', () => {
		const times = planTimes({
			...input,
			hours: [
				{ weekday: 1, hour: 12, posts: 3, of_usual: 1.4 },
				{ weekday: 2, hour: 19, posts: 2, of_usual: 2.1 },
				{ weekday: 2, hour: 7, posts: 1, of_usual: 20 },
				{ weekday: 2, hour: 9, posts: 5, of_usual: 0.9 }
			]
		});
		expect(times).toEqual([
			{ at: instant(week[0], '12:00'), day: week[0], slot: true, usual: 1.4, best: false },
			{ at: instant(week[1], '19:00'), day: week[1], slot: false, usual: 2.1, best: true }
		]);
	});

	it('skips a time the clock change removes', () => {
		expect(planTimes({ ...input, hours: [], instant: () => undefined })).toEqual([]);
	});
});
