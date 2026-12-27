import { expect, it } from 'vitest';
import { dailySeries } from './account-daily-report.ts';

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
