import { expect, it } from 'vitest';
import { chartRange, performanceChart } from './analytics-chart.ts';

const first = '2026-03-28';
const last = '2026-03-30';
const followers = [
	{ date: first, value: 104 },
	{ date: last, value: 99 }
];
const account = { platform: 'linkedin', follower_series: followers };
const youtube = { platform: 'youtube', follower_series: followers };
const item = (platform: string, value: number) => ({
	platform,
	value,
	key: 'secret-id',
	label: 'private post',
	account_id: 'secret-id'
});

it('shares only comparable daily values, grouping aliases and the remaining networks like the live chart', () => {
	const chart = performanceChart(
		'engagement',
		[
			{
				date: first,
				value: 2000,
				items: [
					item('YouTube', 1000),
					item('', 500),
					item('x', 6),
					item('twitter', 5),
					item('linkedin', 8),
					item('instagram', 7),
					item('bluesky', 6),
					item('threads', 2),
					item('mastodon:private.example', 1)
				]
			},
			{ date: last, value: 2, items: [item('mastodon', 2)] }
		],
		followers,
		[account, youtube],
		String,
		'Other networks'
	);
	expect(chart?.series.map(({ label }) => label)).toEqual([
		'X',
		'LinkedIn',
		'Instagram',
		'Bluesky',
		'Other networks'
	]);
	expect(chart?.rows.map((row) => chart.series.map((s) => s.value(row)))).toEqual([
		[11, 8, 7, 6, 3],
		[0, 0, 0, 0, 2]
	]);
	expect(JSON.stringify(chart)).not.toMatch(/secret|private|youtube/i);
});

it('uses the scoped follower history including decreases, without YouTube or individual account labels', () => {
	const chart = performanceChart(
		'followers',
		[],
		followers,
		[account, youtube],
		String,
		'Other accounts'
	);
	expect(chart?.series.map(({ label }) => label)).toEqual(['LinkedIn']);
	expect(chart?.rows.map((row) => chart.series[0].value(row))).toEqual([104, 99]);
});

it('offers no image for empty, YouTube-only or insufficient daily data', () => {
	expect(performanceChart('visibility', [], followers, [account], String, '')).toBeNull();
	expect(
		performanceChart(
			'visibility',
			[
				{
					date: first,
					value: 200,
					items: [item('youtube', 200), item('x', 0)]
				}
			],
			[],
			[],
			String,
			''
		)
	).toBeNull();
	expect(performanceChart('followers', [], followers.slice(1), [account], String, '')).toBeNull();
	expect(performanceChart('followers', [], followers, [youtube], String, '')).toBeNull();
});

it('keeps inclusive custom dates and labels presets with Workspace days across DST', () => {
	const snapshot = {
		range_start: '2026-03-27T23:30:00Z',
		generated_at: '2026-03-29T22:30:00Z'
	};
	expect(chartRange(snapshot, '', '', 'Europe/Paris')).toEqual({
		from: first,
		to: last
	});
	expect(chartRange(snapshot, first, first, 'America/Los_Angeles')).toEqual({
		from: first,
		to: first
	});
});
