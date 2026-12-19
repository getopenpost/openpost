import type { components } from '#lib/api/types.js';
import { networkColor, OTHER_NETWORK_COLOR } from '#lib/network-colors.ts';
import { getPlatformKey, getPlatformName } from '#lib/utils.ts';
import { workspaceDateKeyFromISO } from '#lib/components/compose/schedule-timezone.ts';

type DailyPoint = components['schemas']['DailyBreakdownPoint'];
type FollowerPoint = components['schemas']['SeriesPoint'];
type Account = Pick<components['schemas']['AccountOverview'], 'platform' | 'follower_series'>;
export type ChartMetric = 'followers' | 'engagement' | 'visibility';

type Row = { label: string; values: number[] };
type Series = { label: string; color: string; value: (row: Row) => number };
export type PerformanceChart = {
	metric: ChartMetric;
	rows: Row[];
	series: [Series, ...Series[]];
};

const namedLimit = 4;

/** The live chart and its image only need network names and measured values. */
export function performanceChart(
	metric: ChartMetric,
	points: DailyPoint[],
	followers: FollowerPoint[],
	accounts: Account[],
	formatDate: (date: string) => string,
	otherLabel: string
): PerformanceChart | null {
	if (metric === 'followers') {
		// The server combines the selected accounts with carry-forward, excluding YouTube.
		const names = [
			...new Set(
				accounts
					.filter((account) => account.follower_series?.length)
					.map((account) => getPlatformKey(account.platform))
					.filter((key) => key && key !== 'youtube')
			)
		];
		if (followers.length < 2 || !names.length) return null;
		const labels = names.slice(0, namedLimit).map(getPlatformName);
		if (names.length > namedLimit) labels.push(otherLabel);
		return {
			metric,
			rows: followers.map(({ date, value }) => ({
				label: formatDate(date),
				values: [value]
			})),
			series: [
				{
					label: labels.join(' · '),
					color: 'green',
					value: (row) => row.values[0]
				}
			]
		};
	}

	const totals = new Map<string, number>();
	const days = points.map(({ date, items }) => {
		const values = new Map<string, number>();
		for (const item of items ?? []) {
			const key = getPlatformKey(item.platform);
			if (!key || key === 'youtube' || !Number.isFinite(item.value) || item.value <= 0) continue;
			values.set(key, (values.get(key) ?? 0) + item.value);
			totals.set(key, (totals.get(key) ?? 0) + item.value);
		}
		return { date, values };
	});
	const ranked = [...totals].sort((a, b) => b[1] - a[1]).map(([key]) => key);
	const named = ranked.slice(0, namedLimit);
	const series = named.map(
		(key, index): Series => ({
			label: getPlatformName(key),
			color: networkColor(key),
			value: (row) => row.values[index]
		})
	);
	if (ranked.length > namedLimit) {
		series.push({
			label: otherLabel,
			color: OTHER_NETWORK_COLOR,
			value: (row) => row.values[namedLimit]
		});
	}
	const [first, ...rest] = series;
	if (!first) return null;
	const rows = days.map(({ date, values }) => {
		const row = series.map(() => 0);
		for (const [key, count] of values) {
			const index = named.indexOf(key);
			row[index < 0 ? namedLimit : index] += count;
		}
		return { label: formatDate(date), values: row };
	});
	return { metric, rows, series: [first, ...rest] };
}

/** Custom dates are inclusive. Presets end at the overview snapshot, in Workspace time. */
export function chartRange(
	overview: Pick<components['schemas']['Overview'], 'range_start' | 'generated_at'>,
	from: string,
	to: string,
	timezone: string
) {
	if (from && to) return { from, to };
	const start = workspaceDateKeyFromISO(overview.range_start ?? '', timezone);
	const end = workspaceDateKeyFromISO(overview.generated_at, timezone);
	return start && end ? { from: start, to: end } : null;
}
