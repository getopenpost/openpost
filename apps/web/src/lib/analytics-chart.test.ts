import { expect, it } from 'vitest';
import {
	accountDays,
	audienceByNetwork,
	chartRange,
	comparableAxes,
	dailyValues,
	moversOf,
	networkChart,
	networkProfiles,
	postsByDay,
	profileShares
} from './analytics-chart.ts';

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
	const [top, second] = moversOf('visibility', trends, first, last);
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

const threeDays = [first, '2026-03-29', last].map((date) => ({
	date,
	label: date,
	value: 0,
	measured: true
}));
const runs = (from: string, to: string) => `${from} to ${to}`;

it('stacks each network, adding results over a run of days and ending an audience on its last', () => {
	const accounts = new Map([
		['a', [1, 2, 4]],
		['b', [10, 20, 40]],
		['c', [100, 100, 100]]
	]);
	const platforms = new Map([
		['a', 'x'],
		['b', 'x'],
		['c', 'linkedin']
	]);
	const chart = (measure: 'visibility' | 'followers') =>
		networkChart(measure, threeDays, accounts, (id) => platforms.get(id), 2, runs, 'Other');
	expect(chart('visibility').series.map(({ platform }) => platform)).toEqual(['linkedin', 'x']);
	expect(chart('visibility').bars.map(({ label, values }) => [label, values])).toEqual([
		[`${first} to 2026-03-29`, [200, 33]],
		[last, [100, 44]]
	]);
	expect(chart('followers').bars.map(({ values }) => values)).toEqual([
		[100, 22],
		[100, 44]
	]);
});

it('groups small networks under one name without losing anyone', () => {
	const audience = (count: number) =>
		audienceByNetwork(
			['x', 'linkedin', 'threads', 'instagram', 'bluesky', 'mastodon', 'tiktok']
				.slice(0, count)
				.map((platform, index) => ({ platform, metrics: { followers: 100 - index } })),
			'Other'
		);
	expect(audience(6).map(({ platform }) => platform)).toContain('mastodon');
	expect(audience(7)).toHaveLength(6);
	expect(audience(7).at(-1)).toMatchObject({ label: 'Other', followers: 95 + 94, accounts: 2 });
	expect(audienceByNetwork([{ platform: 'x', metrics: {} }], 'Other')).toEqual([]);
});

it('keeps unmeasured numbers out of a profile instead of calling them zero', () => {
	const account = (account_id: string, platform: string, followers?: number, delta?: number) => ({
		account_id,
		platform,
		followers,
		follower_delta: delta
	});
	const [x, bluesky, linkedin] = networkProfiles(
		[
			account('x-views', 'x', 110, 10),
			account('x-likes', 'x'),
			account('sky', 'bluesky', 50, 0),
			account('page', 'linkedin', 220, 20)
		],
		new Map([
			['x-views', [600, 400]],
			['page', [500]]
		]),
		new Map([
			['x-likes', [30]],
			['sky', [5]],
			['page', [50]]
		])
	);
	// One X account reported views, the other engagement. That is not a rate.
	expect(x).toMatchObject({ visibility: 1000, engagement: 30, rate: null, growth: 0.1 });
	expect(bluesky).toMatchObject({ visibility: null, rate: null, growth: 0, followers: 50 });
	expect(linkedin).toMatchObject({ rate: 0.1, growth: 0.1 });

	expect(comparableAxes([x!, linkedin!])).toMatchObject({ missing: ['rate'], without: [x] });
	expect(comparableAxes([bluesky!, linkedin!])).toMatchObject({
		shared: ['engagement', 'growth', 'followers'],
		without: [bluesky]
	});
	expect(profileShares([x!, linkedin!], ['visibility', 'followers'])).toEqual([
		[1, 0.5],
		[0.5, 1]
	]);
});
