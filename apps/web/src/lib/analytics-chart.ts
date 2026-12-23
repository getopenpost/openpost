import type { DitherColor } from '@openpost/dither/engine';
import type { components } from '#lib/api/types.js';
import { workspaceDateKeyFromISO } from '#lib/components/compose/schedule-timezone.ts';
import { networkColor, OTHER_NETWORK_COLOR } from '#lib/network-colors.ts';
import { getPlatformKey, getPlatformName } from '#lib/utils.ts';

type Schemas = components['schemas'];
export type AnalyticsMeasure = 'visibility' | 'engagement' | 'followers';

/** Each measure keeps one theme chart colour on its tab, chart and network lines. */
export const measureColor = {
	visibility: 'var(--chart-1)',
	engagement: 'var(--chart-2)',
	followers: 'var(--chart-3)'
} satisfies Record<AnalyticsMeasure, string>;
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

/** The posts or accounts that raised a measure between two days, largest first. */
export function moversOf(
	measure: AnalyticsMeasure,
	trends: Trends | undefined,
	from: string,
	to = from
): Mover[] {
	const movers = new Map<string, Mover>();
	for (const point of trends?.[measure] ?? []) {
		if (point.date < from || point.date > to) continue;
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

/** Networks drawn by name before the rest share one grey. */
const namedNetworks = 5;

export type NetworkValue = { platform: string; label: string; color: DitherColor };

/** The largest networks by name, then one entry for the rest. */
function nameNetworks<T extends { platform: string; total: number }>(
	networks: T[],
	otherLabel: string
): { entry: NetworkValue; members: T[] }[] {
	const ranked = networks.toSorted((left, right) => right.total - left.total);
	// A grey entry standing for a single network would only hide its name.
	const limit = ranked.length === namedNetworks + 1 ? ranked.length : namedNetworks;
	const named = ranked.slice(0, limit).map((network) => ({
		entry: {
			platform: network.platform,
			label: getPlatformName(network.platform),
			color: networkColor(network.platform)
		},
		members: [network]
	}));
	const rest = ranked.slice(limit);
	return rest.length
		? [
				...named,
				{ entry: { platform: '', label: otherLabel, color: OTHER_NETWORK_COLOR }, members: rest }
			]
		: named;
}

/** One bar of the network chart: a day, or a run of days when there are too many to draw. */
export type NetworkBar = { from: string; to: string; label: string; values: number[] };
export type NetworkChart = { series: NetworkValue[]; bars: NetworkBar[] };

/** The chart's days split between networks, joined into runs of `step` days. */
export function networkChart(
	measure: AnalyticsMeasure,
	days: DailyValue[],
	accounts: Map<string, number[]>,
	platformOf: (accountId: string) => string | undefined,
	step: number,
	formatRange: (from: string, to: string) => string,
	otherLabel: string
): NetworkChart {
	const networks = new Map<string, { platform: string; total: number; values: number[] }>();
	for (const [id, values] of accounts) {
		const platform = getPlatformKey(platformOf(id) ?? '');
		if (!platform || platform === 'youtube') continue;
		const network = networks.get(platform) ?? { platform, total: 0, values: days.map(() => 0) };
		for (const [index, value] of values.entries()) network.values[index]! += value;
		networks.set(platform, network);
	}
	for (const network of networks.values())
		network.total =
			measure === 'followers'
				? (network.values.at(-1) ?? 0)
				: network.values.reduce((sum, value) => sum + value, 0);
	const named = nameNetworks([...networks.values()], otherLabel);
	const bars: NetworkBar[] = [];
	for (let start = 0; start < days.length; start += step) {
		const end = Math.min(days.length, start + step) - 1;
		const from = days[start]!;
		const to = days[end]!;
		bars.push({
			from: from.date,
			to: to.date,
			label: start === end ? from.label : formatRange(from.date, to.date),
			values: named.map(({ members }) =>
				members.reduce((sum, { values }) => {
					// An audience is a level, so a run of days ends on its last one.
					if (measure === 'followers') return sum + values[end]!;
					return sum + values.slice(start, end + 1).reduce((total, value) => total + value, 0);
				}, 0)
			)
		});
	}
	return { series: named.map(({ entry }) => entry), bars };
}

/** Followers per network, largest first. Networks that report none are absent. */
export function audienceByNetwork(
	accounts: Pick<Schemas['AccountOverview'], 'platform' | 'metrics'>[],
	otherLabel: string
): (NetworkValue & { followers: number; accounts: number })[] {
	const networks = new Map<string, { platform: string; total: number; accounts: number }>();
	for (const { platform, metrics } of accounts) {
		const followers = metrics?.followers;
		const key = getPlatformKey(platform);
		if (key === 'youtube' || !Number.isFinite(followers) || followers! <= 0) continue;
		const network = networks.get(key) ?? { platform: key, total: 0, accounts: 0 };
		network.total += followers!;
		network.accounts += 1;
		networks.set(key, network);
	}
	return nameNetworks([...networks.values()], otherLabel).map(({ entry, members }) => ({
		...entry,
		followers: members.reduce((sum, { total }) => sum + total, 0),
		accounts: members.reduce((sum, network) => sum + network.accounts, 0)
	}));
}

export const profileAxes = ['visibility', 'engagement', 'rate', 'growth', 'followers'] as const;
export type ProfileAxis = (typeof profileAxes)[number];
/** What one network did on every axis. A number nobody measured is null, never zero. */
export type NetworkProfile = { platform: string; gained: number | null } & Record<
	ProfileAxis,
	number | null
>;

export function networkProfiles(
	performance: Pick<
		Schemas['AccountPerformance'],
		'account_id' | 'platform' | 'followers' | 'follower_delta'
	>[],
	visibility: Map<string, number[]>,
	engagement: Map<string, number[]>
): NetworkProfile[] {
	const add = (total: number | null, value: number | undefined | null) =>
		value == null ? total : (total ?? 0) + value;
	const totalOf = (values: number[] | undefined) => values?.reduce((sum, value) => sum + value, 0);
	const networks = new Map<
		string,
		{ profile: NetworkProfile; views: number; actions: number; before: number; gained: number }
	>();
	for (const item of performance) {
		const platform = getPlatformKey(item.platform);
		if (platform === 'youtube') continue;
		const network = networks.get(platform) ?? {
			profile: {
				platform,
				visibility: null,
				engagement: null,
				rate: null,
				growth: null,
				followers: null,
				gained: null
			},
			views: 0,
			actions: 0,
			before: 0,
			gained: 0
		};
		const { profile } = network;
		const views = totalOf(visibility.get(item.account_id));
		const actions = totalOf(engagement.get(item.account_id));
		profile.visibility = add(profile.visibility, views);
		profile.engagement = add(profile.engagement, actions);
		profile.followers = add(profile.followers, item.followers);
		profile.gained = add(profile.gained, item.follower_delta);
		// Rates only pair numbers one account measured together, so two accounts cannot make one up.
		if (views !== undefined && actions !== undefined) {
			network.views += views;
			network.actions += actions;
		}
		if (item.followers != null && item.follower_delta != null) {
			network.before += item.followers - item.follower_delta;
			network.gained += item.follower_delta;
		}
		if (network.views > 0) profile.rate = network.actions / network.views;
		if (network.before > 0) profile.growth = network.gained / network.before;
		networks.set(platform, network);
	}
	return [...networks.values()].map(({ profile }) => profile);
}

/** The axes every chosen network measured, and the ones left out of the comparison. */
export function comparableAxes(chosen: NetworkProfile[]) {
	const shared = profileAxes.filter((axis) => chosen.every((network) => network[axis] !== null));
	const missing = profileAxes.filter((axis) => !shared.includes(axis));
	return {
		shared,
		missing,
		without: chosen.filter((network) => missing.some((axis) => network[axis] === null))
	};
}

/** Each network's share of the best chosen network on each axis, from 0 to 1. */
export function profileShares(chosen: NetworkProfile[], axes: readonly ProfileAxis[]) {
	const best = axes.map((axis) => Math.max(0, ...chosen.map((network) => network[axis] ?? 0)));
	return chosen.map((network) =>
		axes.map((axis, index) =>
			best[index]! > 0 ? Math.max(0, network[axis] ?? 0) / best[index]! : 0
		)
	);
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
