import { expect, it } from 'vitest';
import {
	accountDays,
	accountMovers,
	audienceByNetwork,
	chartRange,
	comparableAxes,
	dailyValues,
	networkChart,
	networkProfiles,
	networkReading,
	postKey,
	postMovers,
	postsByDay,
	profileShares
} from './analytics-chart.ts';

const first = '2026-03-28';
const last = '2026-03-30';
const item = (account: string, platform: string, value: number) => ({
	key: account,
	label: account,
	account_id: account,
	platform,
	value
});
const trends = {
	visibility: [
		{ date: first, value: 60, items: [item('a', 'x', 45), item('b', 'linkedin', 15)] },
		{ date: last, value: 27, items: [item('a', 'x', 27)] }
	]
};

it('keeps a day between measurements on the axis without calling it a measured zero', () => {
	expect(dailyValues('visibility', trends, String)).toEqual([
		{ date: first, label: first, value: 60, measured: true },
		{ date: '2026-03-29', label: '2026-03-29', value: 0, measured: false },
		{ date: last, label: last, value: 27, measured: true }
	]);
});

const change = (account_id: string, platform: string, value: number, since?: string) => ({
	key: account_id,
	label: account_id,
	account_id,
	platform,
	value,
	since
});
// Nobody read the 29th. Bluesky was last read long before the 30th, X on the 28th.
const followerTrends = {
	followers: [
		{ date: first, value: 3, items: [change('a', 'x', 5), change('b', 'threads', -2)] },
		{
			date: last,
			value: 11,
			items: [change('a', 'x', 12, first), change('c', 'bluesky', -1, '2026-03-20')]
		}
	]
};

it('keeps a day without a follower reading empty and says what the next change covers', () => {
	const days = dailyValues('followers', followerTrends, String);
	expect(days.map(({ value, measured }) => [value, measured])).toEqual([
		[3, true],
		[0, false],
		[11, true]
	]);
	expect(dailyValues('followers', undefined, String)).toEqual([]);

	const reading = (platform: string, from: string, to: string) =>
		networkReading(followerTrends.followers, platform, ['x', 'threads'], from, to);
	expect(reading('x', '2026-03-29', '2026-03-29')).toBeNull();
	expect(reading('x', last, last)).toEqual({ since: first });
	expect(reading('threads', last, last)).toBeNull();
	// The named networks leave Bluesky to the rest.
	expect(reading('', last, last)).toEqual({ since: '2026-03-20' });
	// A run of days that holds the whole gap has nothing to add.
	expect(reading('x', first, last)).toEqual({ since: undefined });
});

it('names the accounts that lost followers beside the ones that gained them', () => {
	expect(
		accountMovers(followerTrends.followers, first).map(({ key, value }) => [key, value])
	).toEqual([
		['a', 5],
		['b', -2]
	]);
	expect(accountMovers(followerTrends.followers, last)[0]).toMatchObject({
		key: 'a',
		since: first
	});
});

it('names a post behind a bar by its title, and links one that has none', () => {
	const launch = {
		publication_id: 'launch',
		title: 'Launch week',
		published_at: '2026-03-27T09:00:00Z',
		platforms: ['x', 'linkedin']
	};
	const span = {
		from: first,
		to: last,
		gained: 87,
		posts: [
			{ publication_id: 'launch', platforms: ['x', 'linkedin'], value: 52 },
			{ publication_id: 'gone', platforms: ['x'], value: 35 }
		]
	};
	expect(postMovers(span, new Map([['launch', launch]]))).toEqual([
		{
			key: 'launch',
			label: 'Launch week',
			platforms: ['x', 'linkedin'],
			publicationId: 'launch',
			value: 52
		},
		{ key: 'gone', label: '', platforms: ['x'], publicationId: 'gone', value: 35 }
	]);
	expect(postMovers(undefined, new Map())).toEqual([]);
});

it('names a post made outside OpenPost and opens it on its network', () => {
	const outside = {
		external_post_id: 'reel',
		external_url: 'https://www.threads.net/@harbour/post/reel',
		title: 'Harbour at dawn',
		published_at: `${first}T08:00:00Z`,
		platforms: ['threads']
	};
	const span = {
		from: first,
		to: last,
		gained: 9,
		posts: [{ external_post_id: 'reel', platforms: ['threads'], value: 9 }]
	};
	expect(postMovers(span, new Map([[postKey(outside), outside]]))).toMatchObject([
		{ label: 'Harbour at dawn', publicationId: '', externalUrl: outside.external_url, value: 9 }
	]);
});

it('splits the same total between accounts and leaves unmeasured accounts out', () => {
	const days = dailyValues('visibility', trends, String);
	const accounts = accountDays('visibility', trends, days);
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

it('stacks each network and adds its results over a run of days, losses included', () => {
	const accounts = new Map([
		['a', [1, 2, 4]],
		['b', [10, 20, 40]],
		['c', [-100, 100, 100]]
	]);
	const platforms = new Map([
		['a', 'x'],
		['b', 'x'],
		['c', 'linkedin']
	]);
	const chart = (values: Map<string, number[]>) =>
		networkChart(
			threeDays.map((day, index) => ({ ...day, value: index + 1 })),
			values,
			(id) => platforms.get(id),
			{ step: 2, formatRange: runs, otherLabel: 'Other', whole: { label: 'Views', color: 'ink' } }
		);
	expect(chart(accounts).series.map(({ platform }) => platform)).toEqual(['linkedin', 'x']);
	expect(chart(accounts).bars.map(({ label, values }) => [label, values])).toEqual([
		[`${first} to 2026-03-29`, [0, 33]],
		[last, [100, 44]]
	]);
	// Results that name no account still draw, as one series under the measure's own name.
	const whole = chart(new Map());
	expect(whole.series).toEqual([{ platform: '', label: 'Views', color: 'ink' }]);
	expect(whole.bars.map(({ values }) => values)).toEqual([[3], [3]]);
});

it('groups small networks under one name without losing anyone', () => {
	const audience = (count: number) =>
		audienceByNetwork(
			['x', 'linkedin', 'threads', 'instagram', 'bluesky', 'mastodon', 'tiktok']
				.slice(0, count)
				.map((platform, index) => ({
					platform,
					metrics: { followers: 100 - index },
					follower_delta: index
				})),
			'Other'
		);
	expect(audience(6).map(({ platform }) => platform)).toContain('mastodon');
	expect(audience(7)).toHaveLength(6);
	expect(audience(7).at(-1)).toMatchObject({
		label: 'Other',
		followers: 95 + 94,
		gained: 5 + 6,
		accounts: 2
	});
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
	expect(bluesky).toMatchObject({ visibility: null, rate: null, growth: 0, gained: 0 });
	expect(linkedin).toMatchObject({ rate: 0.1, growth: 0.1 });

	expect(comparableAxes([x!, linkedin!])).toMatchObject({ missing: ['rate'], without: [x] });
	expect(comparableAxes([bluesky!, linkedin!])).toMatchObject({
		shared: ['engagement', 'gained', 'growth'],
		without: [bluesky]
	});
	expect(profileShares([x!, linkedin!], ['visibility', 'gained'])).toEqual([
		[1, 0.5],
		[0.5, 1]
	]);
});

it('ignores malformed readings while preserving the full range of out-of-order days', () => {
	const points = {
		visibility: [
			trends.visibility[1],
			{ date: '2026-03-29', value: Infinity, items: [item('a', 'x', NaN)] },
			trends.visibility[0]
		]
	};
	const days = dailyValues('visibility', points, String);
	expect(days.map(({ value, measured }) => [value, measured])).toEqual([
		[60, true],
		[0, false],
		[27, true]
	]);
	expect(accountDays('visibility', points, days).get('a')).toEqual([45, 0, 27]);
});

it('falls back to individual days for an invalid bucket size and skips nonfinite samples', () => {
	const result = networkChart(threeDays, new Map([['a', [1, NaN, -2]]]), () => 'x', {
		step: 0,
		formatRange: runs,
		otherLabel: 'Other',
		whole: { label: 'Views', color: 'ink' }
	});
	expect(result.bars.map(({ values }) => values)).toEqual([[1], [0], [-2]]);
});

it('scales large profile lists without spreading arguments or poisoning valid values', () => {
	const profile = {
		platform: 'x',
		visibility: 10,
		engagement: null,
		rate: null,
		gained: null,
		growth: null
	};
	const profiles = Array.from({ length: 140000 }, () => profile);
	profiles[0] = { ...profile, visibility: Infinity };
	expect(profileShares(profiles, ['visibility']).slice(0, 2)).toEqual([[0], [1]]);
});
