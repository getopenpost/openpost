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

type PostIdentity = { publication_id?: string; external_post_id?: string };
/** One post across charts and lists. A post made outside OpenPost has no publication. */
export const postKey = ({ publication_id, external_post_id }: PostIdentity) =>
	external_post_id ? `external:${external_post_id}` : (publication_id ?? '');

/** One result: an output OpenPost sent, or a post made outside it. */
export const contentKey = (
	item: Pick<Schemas['ContentOverview'], 'rendition_id' | 'reference'>
): string => item.rendition_id || postKey(item.reference);

/** One Workspace day of a measure. A day the networks did not report stays at 0, unmeasured. */
export type DailyValue = { date: string; label: string; value: number; measured: boolean };

/** What moved a number: a post, or an account when the measure is followers. */
export type Mover = {
	key: string;
	label: string;
	platforms: string[];
	publicationId: string;
	/** Where a post made outside OpenPost opens. */
	externalUrl?: string;
	value: number;
	/** The reading this change starts from, when days without one lie between. */
	since?: string;
};

type Trends = Partial<Pick<Schemas['TrendSeries'], AnalyticsMeasure>>;

const DAY = 86_400_000;
const dayTime = (date: string) => Date.parse(`${date}T00:00:00Z`);

/**
 * Every day from the first measurement to the last, so the axis keeps true distances. Followers
 * are the net change since the reading before. A day without a reading stays at 0, unmeasured.
 */
export function dailyValues(
	measure: AnalyticsMeasure,
	trends: Trends | undefined,
	formatDate: (date: string) => string
): DailyValue[] {
	const points = trends?.[measure] ?? [];
	const known = new Map<string, number>();
	let first = Infinity;
	let last = -Infinity;
	for (const { date, value } of points) {
		const time = dayTime(date);
		if (
			!Number.isFinite(time) ||
			date.length !== 10 ||
			new Date(time).toISOString().slice(0, 10) !== date
		)
			continue;
		first = Math.min(first, time);
		last = Math.max(last, time);
		if (Number.isFinite(value)) known.set(date, value);
	}
	const days: DailyValue[] = [];
	for (let time = first; time <= last; time += DAY) {
		const date = new Date(time).toISOString().slice(0, 10);
		const value = known.get(date);
		days.push({
			date,
			label: formatDate(date),
			value: value ?? 0,
			measured: value !== undefined
		});
	}
	return days;
}

/** The accounts whose followers changed between two days, largest change first. */
export function accountMovers(
	points: Schemas['DailyBreakdownPoint'][] | null | undefined,
	from: string,
	to = from
): Mover[] {
	const movers = new Map<string, Mover>();
	for (const point of points ?? []) {
		if (point.date < from || point.date > to) continue;
		for (const item of point.items ?? []) {
			const mover = movers.get(item.key) ?? {
				key: item.key,
				label: item.label,
				platforms: [item.platform],
				publicationId: '',
				value: 0
			};
			mover.value += item.value;
			mover.since = earliest(mover.since, sinceBefore(item, from));
			movers.set(item.key, mover);
		}
	}
	return [...movers.values()]
		.filter((mover) => mover.value !== 0)
		.toSorted((left, right) => Math.abs(right.value) - Math.abs(left.value));
}

/** The posts that moved a bar. The server adds up their networks and ranks them. */
export const postMovers = (
	span: Schemas['TopPostsSpan'] | undefined,
	posts: Map<string, TimelinePost>
): Mover[] =>
	(span?.posts ?? []).map((gain) => {
		const key = postKey(gain);
		const post = posts.get(key);
		return {
			key,
			label: post?.title ?? '',
			platforms: gain.platforms,
			publicationId: gain.publication_id ?? '',
			externalUrl: post?.external_url,
			value: gain.value
		};
	});

const earliest = (left: string | undefined, right: string | undefined) =>
	left && right ? (left < right ? left : right) : (left ?? right);

/** Where a change starts, when that is earlier than the day before `from`. */
const sinceBefore = ({ since }: Schemas['DailyBreakdownItem'], from: string) =>
	since && dayTime(since) < dayTime(from) - DAY ? since : undefined;

/**
 * Whether one network was read between two days, and where its change starts when that is earlier.
 * An empty platform stands for every network not in `named`.
 */
export function networkReading(
	points: Schemas['DailyBreakdownPoint'][] | null | undefined,
	platform: string,
	named: string[],
	from: string,
	to: string
): { since?: string } | null {
	const items = (points ?? [])
		.filter(({ date }) => date >= from && date <= to)
		.flatMap((point) => point.items ?? [])
		.filter((item) => {
			const key = getPlatformKey(item.platform);
			return platform ? key === platform : !named.includes(key);
		});
	if (items.length === 0) return null;
	return {
		since: items.reduce<string | undefined>(
			(since, item) => earliest(since, sinceBefore(item, from)),
			undefined
		)
	};
}

/** Each account's own values on the chart's days. Accounts without a measurement are absent. */
export function accountDays(
	measure: AnalyticsMeasure,
	trends: Trends | undefined,
	days: DailyValue[]
): Map<string, number[]> {
	const result = new Map<string, number[]>();
	const indexOf = new Map(days.map(({ date }, index) => [date, index]));
	for (const point of trends?.[measure] ?? []) {
		const index = indexOf.get(point.date);
		if (index === undefined) continue;
		for (const item of point.items ?? []) {
			if (!item.account_id || !Number.isFinite(item.value)) continue;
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

function networkValues(
	days: DailyValue[],
	accounts: Map<string, number[]>,
	platformOf: (accountId: string) => string | undefined
) {
	const networks = new Map<string, { platform: string; total: number; values: number[] }>();
	for (const [id, values] of accounts) {
		const platform = getPlatformKey(platformOf(id) ?? '');
		if (!platform || platform === 'youtube') continue;
		const network = networks.get(platform) ?? { platform, total: 0, values: days.map(() => 0) };
		for (const [index, value] of values.entries()) {
			if (index < days.length && Number.isFinite(value)) network.values[index]! += value;
		}
		networks.set(platform, network);
	}
	// A network that lost followers is as worth naming as one that gained them.
	for (const network of networks.values())
		network.total = network.values.reduce((sum, value) => sum + Math.abs(value), 0);
	return networks;
}

/** The chart's days split between networks, joined into runs of `step` days. */
export function networkChart(
	days: DailyValue[],
	accounts: Map<string, number[]>,
	platformOf: (accountId: string) => string | undefined,
	options: {
		step: number;
		formatRange: (from: string, to: string) => string;
		otherLabel: string;
		/** Draws the days whole when nothing says which network they belong to. */
		whole: Omit<NetworkValue, 'platform'>;
	}
): NetworkChart {
	const { formatRange, otherLabel, whole } = options;
	const step = Number.isSafeInteger(options.step) && options.step > 0 ? options.step : 1;
	const networks = networkValues(days, accounts, platformOf);
	const named = networks.size
		? nameNetworks([...networks.values()], otherLabel)
		: [{ entry: { platform: '', ...whole }, members: [{ values: days.map((day) => day.value) }] }];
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
				members.reduce(
					(sum, { values }) =>
						sum + values.slice(start, end + 1).reduce((total, value) => total + value, 0),
					0
				)
			)
		});
	}
	return { series: named.map(({ entry }) => entry), bars };
}

/** Followers per network, largest first. Networks that report none are absent. */
export function audienceByNetwork(
	accounts: Pick<Schemas['AccountOverview'], 'platform' | 'metrics' | 'follower_delta'>[],
	otherLabel: string
): (NetworkValue & { followers: number; gained: number | null; accounts: number })[] {
	const networks = new Map<
		string,
		{ platform: string; total: number; gained: number | null; accounts: number }
	>();
	for (const { platform, metrics, follower_delta } of accounts) {
		const followers = metrics?.followers;
		const key = getPlatformKey(platform);
		if (key === 'youtube' || !Number.isFinite(followers) || followers! <= 0) continue;
		const network = networks.get(key) ?? { platform: key, total: 0, gained: null, accounts: 0 };
		network.total += followers!;
		if (follower_delta != null) network.gained = (network.gained ?? 0) + follower_delta;
		network.accounts += 1;
		networks.set(key, network);
	}
	return nameNetworks([...networks.values()], otherLabel).map(({ entry, members }) => ({
		...entry,
		followers: members.reduce((sum, { total }) => sum + total, 0),
		gained: members.reduce<number | null>(
			(sum, { gained }) => (gained === null ? sum : (sum ?? 0) + gained),
			null
		),
		accounts: members.reduce((sum, network) => sum + network.accounts, 0)
	}));
}

export const profileAxes = ['visibility', 'engagement', 'rate', 'gained', 'growth'] as const;
export type ProfileAxis = (typeof profileAxes)[number];
/** What one network did on every axis. A number nobody measured is null, never zero. */
export type NetworkProfile = { platform: string } & Record<ProfileAxis, number | null>;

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
				gained: null,
				growth: null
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
	const score = (network: NetworkProfile, axis: ProfileAxis) => {
		const value = network[axis] ?? 0;
		return Number.isFinite(value) && value > 0 ? value : 0;
	};
	const best = axes.map((axis) =>
		chosen.reduce((max, network) => Math.max(max, score(network, axis)), 0)
	);
	return chosen.map((network) =>
		axes.map((axis, index) => (best[index]! > 0 ? score(network, axis) / best[index]! : 0))
	);
}

/** A change as it reads: "+12", "−3" or "0". */
export const signedValue = (value: number, format: (value: number) => string) =>
	`${value > 0 ? '+' : value < 0 ? '−' : ''}${format(Math.abs(value))}`;

/** Posts by the Workspace day they were published on. */
export function postsByDay(posts: TimelinePost[], timezone: string): Map<string, TimelinePost[]> {
	const days = new Map<string, TimelinePost[]>();
	for (const post of posts) {
		const date = workspaceDateKeyFromISO(post.published_at, timezone);
		if (!date) continue;
		const group = days.get(date);
		if (group) group.push(post);
		else days.set(date, [post]);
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
