import type { components } from '#lib/api/types.js';
import { workspaceDateKeyFromISO } from '#lib/components/compose/schedule-timezone.ts';

type Schemas = components['schemas'];
export type AnalyticsMeasure = 'visibility' | 'engagement' | 'followers';

/** Each measure keeps one theme chart colour on its tab, chart and network lines. */
export const measureColor: Record<AnalyticsMeasure, string> = {
	visibility: 'var(--chart-1)',
	engagement: 'var(--chart-2)',
	followers: 'var(--chart-3)'
};
export type TimelinePost = Schemas['TimelinePost'];

/** One Workspace day of a measure. A day the networks did not report stays at 0, unmeasured. */
export type DailyValue = { date: string; label: string; value: number; measured: boolean };

/** What moved a number: a post, or an account when the measure is followers. */
export type Mover = {
	key: string;
	label: string;
	platforms: string[];
	publicationId: string;
	value: number;
};

type Trends = Partial<Pick<Schemas['TrendSeries'], AnalyticsMeasure>>;
type FollowerPoint = Schemas['SeriesPoint'];

const DAY = 86_400_000;
const dayTime = (date: string) => Date.parse(`${date}T00:00:00Z`);

/** Every day from the first measurement to the last, so the axis keeps true distances. */
export function dailyValues(
	measure: AnalyticsMeasure,
	trends: Trends | undefined,
	followers: FollowerPoint[] | null | undefined,
	formatDate: (date: string) => string
): DailyValue[] {
	const points = (measure === 'followers' ? followers : trends?.[measure]) ?? [];
	const first = points[0];
	const last = points.at(-1);
	if (!first || !last) return [];
	const known = new Map(points.map(({ date, value }) => [date, value]));
	const days: DailyValue[] = [];
	let carried = first.value;
	for (let time = dayTime(first.date); time <= dayTime(last.date); time += DAY) {
		const date = new Date(time).toISOString().slice(0, 10);
		const value = known.get(date);
		// An audience does not vanish on a day without a reading; gained views do not appear.
		if (measure === 'followers') carried = value ?? carried;
		days.push({
			date,
			label: formatDate(date),
			value: value ?? (measure === 'followers' ? carried : 0),
			measured: value !== undefined
		});
	}
	return days;
}

/** The posts or accounts that raised a measure, largest first, on one day or over the whole range. */
export function moversOf(
	measure: AnalyticsMeasure,
	trends: Trends | undefined,
	date: string | null
): Mover[] {
	const movers = new Map<string, Mover>();
	for (const point of trends?.[measure] ?? []) {
		if (date && point.date !== date) continue;
		for (const item of point.items ?? []) {
			const key = (measure === 'followers' ? item.account_id : item.publication_id) || item.key;
			const mover = movers.get(key) ?? {
				key,
				label: item.label,
				platforms: [],
				publicationId: measure === 'followers' ? '' : (item.publication_id ?? ''),
				value: 0
			};
			mover.value += item.value;
			if (!mover.platforms.includes(item.platform)) mover.platforms.push(item.platform);
			movers.set(key, mover);
		}
	}
	return [...movers.values()]
		.filter((mover) => mover.value > 0)
		.toSorted((left, right) => right.value - left.value);
}

/** Each account's own values on the chart's days. Accounts without a measurement are absent. */
export function accountDays(
	measure: AnalyticsMeasure,
	trends: Trends | undefined,
	accounts: Pick<Schemas['AccountOverview'], 'id' | 'follower_series'>[],
	days: DailyValue[]
): Map<string, number[]> {
	const result = new Map<string, number[]>();
	const indexOf = new Map(days.map(({ date }, index) => [date, index]));
	if (measure === 'followers') {
		for (const { id, follower_series } of accounts) {
			if (!follower_series?.length) continue;
			const known = new Map(follower_series.map(({ date, value }) => [date, value]));
			let carried = follower_series[0]!.value;
			result.set(
				id,
				days.map(({ date }) => (carried = known.get(date) ?? carried))
			);
		}
		return result;
	}
	for (const point of trends?.[measure] ?? []) {
		const index = indexOf.get(point.date);
		if (index === undefined) continue;
		for (const item of point.items ?? []) {
			if (!item.account_id) continue;
			const values = result.get(item.account_id) ?? days.map(() => 0);
			values[index]! += item.value;
			result.set(item.account_id, values);
		}
	}
	return result;
}

/** Posts by the Workspace day they were published on. */
export function postsByDay(posts: TimelinePost[], timezone: string): Map<string, TimelinePost[]> {
	const days = new Map<string, TimelinePost[]>();
	for (const post of posts) {
		const date = workspaceDateKeyFromISO(post.published_at, timezone);
		if (date) days.set(date, [...(days.get(date) ?? []), post]);
	}
	return days;
}

/** Custom dates are inclusive. Presets end at the overview snapshot, in Workspace time. */
export function chartRange(
	overview: Pick<Schemas['Overview'], 'range_start' | 'generated_at'>,
	from: string,
	to: string,
	timezone: string
) {
	if (from && to) return { from, to };
	const start = workspaceDateKeyFromISO(overview.range_start ?? '', timezone);
	const end = workspaceDateKeyFromISO(overview.generated_at, timezone);
	return start && end ? { from: start, to: end } : null;
}
