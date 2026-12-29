import type { components } from '#lib/api/types.js';
import { formatCompactCount, formatCount, NO_VALUE } from '#lib/format-number.ts';
import { m } from '#lib/paraglide/messages.js';
import { formatDate } from '#lib/relative-time.ts';
import type { NetworkBar } from '#lib/analytics-chart.ts';

type Metric = components['schemas']['AccountDailyMetric'];
type Report = components['schemas']['AccountDailyReport'];

/** Provider dates are calendar days. Never shift them into the viewer's time zone. */
export function dailySeries({ days, metrics }: Pick<Report, 'days' | 'metrics'>) {
	const labels = days.map(({ date }) => formatDate(date, 'UTC'));
	return metrics.map((metric) => {
		const bars: NetworkBar[] = days.map(({ date, values }, i) => {
			const value = values[metric.key];
			return {
				from: date,
				to: date,
				label: labels[i]!,
				values:
					value == null || !Number.isFinite(value)
						? []
						: [metric.unit === 'milliseconds' ? value / 60_000 : value]
			};
		});
		return { metric, bars };
	});
}

export function dailyReading(metric: Metric, value: number | undefined, compact = false) {
	if (value == null || !Number.isFinite(value)) return NO_VALUE;
	const count = compact ? formatCompactCount(value) : formatCount(value);
	return metric.unit === 'milliseconds' ? m.common_min({ count }) : count;
}
