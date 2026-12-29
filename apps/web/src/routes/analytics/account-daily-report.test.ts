import { expect, it } from 'vitest';
import { dailyReading, dailySeries } from './account-daily-report.ts';

it.each([90, 365])('keeps every reported day separate over %i days', (length) => {
	const metric = {
		key: 'estimated_watch_time',
		unit: 'milliseconds',
		source: 'youtube_analytics_api'
	};
	const dates = Array.from({ length }, (_, i) =>
		new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10)
	);
	const days = dates.map((date, i) => {
		const values: Record<string, number> = {};
		if (i !== 1) values.estimated_watch_time = i * 60000;
		return { date, values };
	});
	expect(
		dailySeries({ days, metrics: [metric] })[0]!.bars.map(({ from, to, values }) => [
			from,
			to,
			values
		])
	).toEqual(dates.map((date, i) => [date, date, i === 1 ? [] : [i]]));
});

it('keeps zeroes and signed counts but excludes invalid readings from labels and plots', () => {
	const metric = { key: 'views', unit: 'count', source: 'youtube_analytics_api' };
	const values = [0, -1, 999999999, NaN, Infinity, -Infinity];
	const days = values.map((views, index) => ({ date: `2026-12-0${index + 1}`, values: { views } }));
	expect(values.map((value) => dailyReading(metric, value))).toEqual([
		'0',
		'-1',
		'999,999,999',
		'-',
		'-',
		'-'
	]);
	expect(dailySeries({ days, metrics: [metric] })[0]!.bars.map((bar) => bar.values)).toEqual([
		[0],
		[-1],
		[999999999],
		[],
		[],
		[]
	]);
});
