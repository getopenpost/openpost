import { expect, it } from 'vitest';
import { accountDays, chartRange, dailyValues, moversOf, postsByDay } from './analytics-chart.ts';

const first = '2026-03-28';
const last = '2026-03-30';
const item = (publication: string, account: string, platform: string, value: number) => ({
	key: `${publication}-${account}`,
	label: publication,
	publication_id: publication,
	account_id: account,
	platform,
	value
});
const trends = {
	visibility: [
		{
			date: first,
			value: 60,
			items: [
				item('launch', 'a', 'x', 40),
				item('launch', 'b', 'linkedin', 15),
				item('tip', 'a', 'x', 5)
			]
		},
		{ date: last, value: 27, items: [item('tip', 'a', 'x', 30), item('launch', 'a', 'x', -3)] }
	]
};

it('keeps a day between measurements on the axis without calling it a measured zero', () => {
	expect(dailyValues('visibility', trends, [], String)).toEqual([
		{ date: first, label: first, value: 60, measured: true },
		{ date: '2026-03-29', label: '2026-03-29', value: 0, measured: false },
		{ date: last, label: last, value: 27, measured: true }
	]);
});

it('carries the audience over a day without a reading', () => {
	const followers = [
		{ date: first, value: 104 },
		{ date: last, value: 99 }
	];
	expect(dailyValues('followers', trends, followers, String).map((day) => day.value)).toEqual([
		104, 104, 99
	]);
	expect(dailyValues('followers', undefined, null, String)).toEqual([]);
});

it('names the post behind a day and behind the whole range, adding its networks together', () => {
	expect(moversOf('visibility', trends, last).map(({ key, value }) => [key, value])).toEqual([
		['tip', 30]
	]);
	const [top, second] = moversOf('visibility', trends, null);
	expect(top).toMatchObject({ key: 'launch', value: 52, platforms: ['x', 'linkedin'] });
	expect(second).toMatchObject({ key: 'tip', value: 35 });
});

it('splits the same total between accounts and leaves unmeasured accounts out', () => {
	const days = dailyValues('visibility', trends, [], String);
	const accounts = accountDays('visibility', trends, [], days);
	expect([...accounts]).toEqual([
		['a', [45, 0, 27]],
		['b', [15, 0, 0]]
	]);
});

it('marks a post on its Workspace day', () => {
	const post = {
		publication_id: 'late',
		title: 'Late',
		published_at: '2026-03-28T23:30:00Z',
		platforms: ['x']
	};
	expect([...postsByDay([post], 'Europe/Paris').keys()]).toEqual(['2026-03-29']);
});

it('keeps inclusive custom dates and labels presets with Workspace days across DST', () => {
	const snapshot = {
		range_start: '2026-03-27T23:30:00Z',
		generated_at: '2026-03-29T22:30:00Z'
	};
	expect(chartRange(snapshot, '', '', 'Europe/Paris')).toEqual({ from: first, to: last });
	expect(chartRange(snapshot, first, first, 'America/Los_Angeles')).toEqual({
		from: first,
		to: first
	});
});
