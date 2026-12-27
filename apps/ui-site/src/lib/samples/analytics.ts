import type { SampleRequest, Samples } from './api.ts';
import { publications, results, resultsOf, sum, type PostResult } from './posts.ts';
import {
	accounts,
	at,
	chance,
	dayKey,
	daysSince,
	iso,
	logo,
	minutesAgo,
	now,
	postID,
	timezone,
	type SampleAccount,
	type Schemas
} from './world.ts';

type Content = Schemas['ContentOverview'];
type Measure = 'visibility' | 'engagement';

const syncedAt = minutesAgo(18);
/** Reading began this many days ago, so longer ranges start there. */
const historyDays = 120;

const dayAgo = (days: number) => dayKey(at(-days, '12:00'));

interface Period {
	/** Days before today, counting back. `newest` is 0 for a range that ends today. */
	oldest: number;
	newest: number;
	accounts: SampleAccount[];
}

function periodOf(query: URLSearchParams): Period {
	const picked = [query.get('account_id'), ...query.getAll('account_ids')]
		.flatMap((value) => value?.split(',') ?? [])
		.filter(Boolean);
	const from = query.get('from')?.slice(0, 10);
	const to = query.get('to')?.slice(0, 10);
	const days = Number(query.get('days') ?? 30) || historyDays;
	const oldest = from ? daysSince(from) : days - 1;
	return {
		oldest: Math.min(historyDays - 1, Math.max(0, oldest)),
		newest: to ? Math.max(0, daysSince(to)) : 0,
		accounts: picked.length ? accounts.filter(({ id }) => picked.includes(id)) : accounts
	};
}

const daysOf = ({ oldest, newest }: Period) =>
	Array.from({ length: Math.max(0, oldest - newest + 1) }, (_, index) => oldest - index);

/** What a post brought on the day `ago` days before today. */
function gainedOn(result: PostResult, measure: Measure, ago: number): number {
	const values = measure === 'visibility' ? result.views : result.reactions;
	return values?.[values.length - 1 - ago] ?? 0;
}

/** Views and reactions on posts older than the ones listed here. */
function background(account: SampleAccount, measure: Measure, ago: number): number {
	const usual = measure === 'visibility' ? account.views : account.reactions;
	if (usual === null) return 0;
	const weekday = new Date(at(-ago, '12:00')).getDay();
	const rhythm = [1.3, 0.9, 0.75, 0.9, 1, 1.1, 1.35][weekday];
	return Math.round(
		usual * (0.12 + 0.0022 * ago) * rhythm * (0.6 + 0.8 * chance(`${account.id}:${measure}:${ago}`))
	);
}

function accountGain(account: SampleAccount, measure: Measure, ago: number): number {
	return results
		.filter((result) => result.account === account)
		.reduce(
			(total, result) => total + gainedOn(result, measure, ago),
			background(account, measure, ago)
		);
}

function followerGain(account: SampleAccount, ago: number): number {
	const attention = accountGain(account, 'engagement', ago) / Math.max(1, account.reactions);
	const mood = chance(`${account.id}:followers:${ago}`) - 0.32;
	return Math.round(
		(account.weekly / 7) * (1.12 - 0.004 * ago) * (0.55 + 1.5 * mood + 0.35 * attention)
	);
}

type Reading = (account: SampleAccount, ago: number) => number;

function trend(period: Period, reported: SampleAccount[], read: Reading) {
	return daysOf(period).map((ago): Schemas['DailyBreakdownPoint'] => {
		const items = reported.map((account) => ({
			key: account.id,
			account_id: account.id,
			label: account.username,
			platform: account.platform,
			value: read(account, ago)
		}));
		return { date: dayAgo(ago), value: sum(items.map(({ value }) => value)), items };
	});
}

const total = (period: Period, account: SampleAccount, read: Reading) =>
	sum(daysOf(period).map((ago) => read(account, ago)));

const count = {
	unit: 'count',
	aggregation: 'lifetime_total'
} as const;

const usualOf = (account: SampleAccount, measure: Measure) => {
	const values = results
		.filter((result) => result.account === account && result.reactions.length > 2)
		.map((result) => sum((measure === 'visibility' ? result.views : result.reactions) ?? []))
		.toSorted((left, right) => left - right);
	return { posts: values.length, value: values[Math.floor(values.length / 2)] ?? 0 };
};

function content(result: PostResult): Content {
	const { spec, account, renditionID } = result;
	const engagement = sum(result.reactions);
	const comments = Math.round(engagement * 0.11);
	const reposts = Math.round(engagement * 0.07);
	const views = result.views && sum(result.views);
	const metrics = {
		likes: engagement - comments - reposts,
		comments,
		reposts,
		...(views !== null && { views })
	};
	return {
		reference: { type: 'openpost', publication_id: postID(spec.id), rendition_id: renditionID },
		publication_id: postID(spec.id),
		rendition_id: renditionID,
		account_id: account.id,
		platform: account.platform,
		username: account.username,
		title: spec.title,
		excerpt: spec.body,
		content_profile: spec.pictures ? 'image_post' : 'short_text',
		external_url: `${account.address}/${spec.id}`,
		published_at: spec.when,
		status: 'ok',
		stale: false,
		metric_availability: 'available',
		collected_at: syncedAt,
		last_synced_at: syncedAt,
		engagement,
		metrics,
		metric_metadata: Object.fromEntries(Object.keys(metrics).map((key) => [key, count])),
		measurements: Object.fromEntries(
			Object.entries(metrics).map(([key, value]) => [
				key,
				{ availability: 'available' as const, collected_at: syncedAt, metadata: count, value }
			])
		),
		...(views !== null && {
			visibility: { basis: 'post_displays' as const, metric: 'views' as const, value: views }
		})
	};
}

const inPeriod = (period: Period) =>
	results.filter(({ spec, account }) => {
		const ago = daysSince(dayKey(spec.when));
		return ago <= period.oldest && ago >= period.newest && period.accounts.includes(account);
	});

const ranked = (items: Content[], measure: Measure) =>
	items.toSorted((left, right) =>
		measure === 'engagement'
			? right.engagement - left.engagement
			: (right.visibility?.value ?? -1) - (left.visibility?.value ?? -1)
	);

function timeline(found: PostResult[]): Schemas['TimelinePost'][] {
	return [...Map.groupBy(found, ({ spec }) => spec)]
		.map(([spec, items]) => ({
			publication_id: postID(spec.id),
			title: spec.title,
			published_at: spec.when,
			platforms: items.map(({ account }) => account.platform),
			...(spec.pictures && { media_id: spec.pictures[0].id, media_type: 'image' as const })
		}))
		.toSorted((left, right) => left.published_at.localeCompare(right.published_at));
}

/** Weekday, hour, posts and how they did beside the usual one. */
const goodHours: [number, number, number, number][] = [
	[0, 11, 3, 1.5],
	[0, 18, 4, 2.2],
	[1, 9, 5, 0.8],
	[1, 18, 2, 1.1],
	[2, 10, 4, 0.6],
	[2, 12, 2, 0.7],
	[2, 18, 3, 1],
	[3, 9, 3, 0.9],
	[3, 12, 4, 1.3],
	[3, 18, 5, 1.6],
	[4, 9, 4, 1.1],
	[4, 13, 2, 0.7],
	[4, 18, 6, 2.1],
	[5, 10, 3, 0.8],
	[5, 12, 3, 1.4],
	[5, 17, 4, 1.7],
	[6, 11, 5, 2.4],
	[6, 14, 2, 1.2],
	[6, 19, 3, 1.5]
];
const postingTimes: Schemas['PostingTimes'] = {
	required: 10,
	posts: sum(goodHours.map(([, , posts]) => posts)),
	times: goodHours.map(([weekday, hour, posts, of_usual]) => ({
		weekday,
		hour,
		posts,
		of_usual,
		typical: Math.round(1180 * of_usual)
	})),
	days: [...Map.groupBy(goodHours, ([weekday]) => weekday)]
		.map(([weekday, hours]) => {
			const posts = sum(hours.map(([, , posted]) => posted));
			const weight = hours.reduce((all, [, , posted, ratio]) => all + posted * ratio, 0);
			return { weekday, posts, of_usual: Math.round((weight / posts) * 10) / 10 };
		})
		.toSorted((left, right) => right.of_usual - left.of_usual)
};

function overview({ query }: SampleRequest): Schemas['Overview'] {
	const period = periodOf(query);
	const length = period.oldest - period.newest + 1;
	const before = { ...period, oldest: period.oldest + length, newest: period.oldest + 1 };
	const comparable = before.oldest < historyDays;
	const seen = period.accounts.filter(({ views }) => views !== null);
	const views: Reading = (account, ago) => accountGain(account, 'visibility', ago);
	const reactions: Reading = (account, ago) => accountGain(account, 'engagement', ago);
	const totals = (within: Period, reported: SampleAccount[], read: Reading) =>
		sum(reported.map((account) => total(within, account, read)));
	const compared = (reported: SampleAccount[], read: Reading) => ({
		value: totals(period, reported, read),
		...(comparable && { previous: totals(before, reported, read) })
	});

	const measure: Measure = query.get('sort') === 'engagement' ? 'engagement' : 'visibility';
	const found = inPeriod(period);
	const items = ranked(found.map(content), measure);
	const limit = Number(query.get('limit')) || 50;
	const start = Number(query.get('cursor')) || 0;
	const followers = sum(period.accounts.map((account) => account.followers));
	const gained = compared(period.accounts, followerGain);
	const viewTotal = compared(seen, views);
	const reactionTotal = compared(period.accounts, reactions);
	const visibility = trend(period, seen, views);
	const publishedBy = (account: SampleAccount) =>
		found.filter((result) => result.account === account).length;
	const none = { value: 0, measured: 0 };
	const series = (account: SampleAccount) => {
		let value = account.followers;
		return daysOf(period)
			.toReversed()
			.map((ago) => {
				const point = { date: dayAgo(ago), value };
				value -= followerGain(account, ago);
				return point;
			})
			.toReversed();
	};
	const allSeries = period.accounts.map(series);

	return {
		account_growth_scope: 'account_wide',
		generated_at: iso(now),
		last_synced_at: syncedAt,
		range_days: Number(query.get('days') ?? 30),
		range_start: at(-period.oldest, '00:00'),
		range_end: period.newest ? at(-period.newest, '23:59') : iso(now),
		accounts: accounts.map((account) => ({
			id: account.id,
			platform: account.platform,
			username: account.username,
			avatar_url: logo,
			account_supported: true,
			content_supported: true,
			status: 'ok',
			stale: false,
			last_synced_at: syncedAt,
			next_sync_at: iso(+now + 42 * 60_000),
			missing_account_scopes: [],
			missing_content_scopes: [],
			metrics: { followers: account.followers },
			metric_metadata: { followers: { unit: 'count', aggregation: 'current_snapshot' } },
			follower_delta: total(period, account, followerGain),
			follower_series: series(account)
		})),
		performance: period.accounts.map((account) => ({
			account_id: account.id,
			platform: account.platform,
			username: account.username,
			avatar_url: logo,
			status: 'ok',
			followers: account.followers,
			follower_delta: total(period, account, followerGain),
			published: publishedBy(account),
			publication_count: publishedBy(account),
			engagement: { value: total(period, account, reactions), measured: publishedBy(account) },
			visibility:
				account.views === null
					? none
					: { value: total(period, account, views), measured: publishedBy(account) }
		})),
		summary: {
			published: timeline(found).length,
			follower_scope: 'account_wide',
			followers: { value: followers, delta: gained.value, measured: period.accounts.length },
			engagement: { value: reactionTotal.value, measured: found.length },
			visibility: { value: viewTotal.value, measured: seen.length },
			views: { value: viewTotal.value, measured: seen.length },
			impressions: none,
			reach: none
		},
		period_totals: { followers: gained, engagement: reactionTotal, visibility: viewTotal },
		trends: {
			visibility,
			views: visibility,
			engagement: trend(period, period.accounts, reactions),
			followers: trend(period, period.accounts, followerGain)
		},
		follower_series: daysOf(period).map((ago, index) => ({
			date: dayAgo(ago),
			value: sum(allSeries.map((points) => points[index].value))
		})),
		visibility_breakdown: seen.map((account) => ({
			platform: account.platform,
			basis: 'post_displays',
			metric: 'views',
			measured: publishedBy(account),
			value: total(period, account, views)
		})),
		posting_times: postingTimes,
		posts: timeline(found),
		highlights: items.slice(0, 5).map((item) => ({
			...item,
			usual: usualOf(
				accounts.find(({ id }) => id === item.account_id)!,
				measure
			)
		})),
		content: items.slice(start, start + limit),
		content_total: items.length,
		content_metric_keys: ['views', 'likes', 'comments', 'reposts'],
		...(start + limit < items.length && { content_next_cursor: String(start + limit) }),
		publications: [],
		publication_total: timeline(found).length,
		insights: [],
		takeaways: items
			.filter(({ platform }) => platform === 'threads')
			.slice(0, 1)
			.map((item) => ({
				kind: 'repurpose_post',
				reason: 'above_usual_engagement',
				account_id: item.account_id,
				platform: item.platform,
				username: item.username,
				title: item.title,
				excerpt: item.excerpt,
				reference: item.reference,
				value: item.engagement,
				baseline: 58,
				comparison_sample: 12,
				measured_count: 1
			}))
	};
}

function topPosts({ query }: SampleRequest): Schemas['TopPosts'] {
	const period = periodOf(query);
	const measure: Measure = query.get('measure') === 'engagement' ? 'engagement' : 'visibility';
	const step = Math.max(1, Number(query.get('step')) || 1);
	const among = results.filter(({ account }) => period.accounts.includes(account));
	const days = daysOf(period);
	const span = (within: number[]): Schemas['TopPostsSpan'] => {
		const posts = [...Map.groupBy(among, ({ spec }) => spec)]
			.map(([spec, items]) => ({
				publication_id: postID(spec.id),
				platforms: items.map(({ account }) => account.platform),
				value: sum(items.flatMap((result) => within.map((ago) => gainedOn(result, measure, ago))))
			}))
			.filter(({ value }) => value > 0)
			.toSorted((left, right) => right.value - left.value);
		return {
			from: dayAgo(within[0]),
			to: dayAgo(within.at(-1)!),
			gained: sum(posts.map(({ value }) => value)),
			posts: posts.slice(0, 3)
		};
	};
	const spans: Schemas['TopPostsSpan'][] = [];
	for (let start = 0; start < days.length; start += step)
		spans.push(span(days.slice(start, start + step)));
	const best = days
		.map((ago) => span([ago]))
		.reduce((top, day) => (day.gained > top.gained ? day : top));
	return { best_day: best, spans, posts: timeline(among) };
}

function lastWeek(): Schemas['Week'] {
	const period: Period = { oldest: 6, newest: 0, accounts };
	const daily = (measure: Measure) =>
		daysOf(period).map((ago) => sum(accounts.map((item) => accountGain(item, measure, ago))));
	const sent = daysOf(period).map(
		(ago) =>
			[...publications.values()].filter(
				({ actual_run_at }) => actual_run_at && dayKey(actual_run_at) === dayAgo(ago)
			).length
	);
	const best = ranked(inPeriod(period).map(content), 'visibility')[0];
	return {
		days: 7,
		start: dayAgo(6),
		end: dayAgo(0),
		latest: dayAgo(0),
		earliest: dayAgo(historyDays),
		timezone,
		seen: { daily: daily('visibility'), value: sum(daily('visibility')) },
		sent: { daily: sent, value: sum(sent), previous: 4 },
		answered: { daily: [3, 1, 4, 2, 0, 5, 2], value: 17, previous: 12 },
		best: {
			kind: 'views',
			publication_id: best.publication_id ?? '',
			rendition_id: best.rendition_id ?? '',
			platform: best.platform,
			title: best.title,
			published_at: best.published_at,
			gained: best.visibility?.value ?? 0,
			total: best.visibility?.value ?? 0
		},
		growth: {
			gained: sum(accounts.map((item) => total(period, item, followerGain))),
			networks: accounts.map((item) => ({
				platform: item.platform,
				followers: item.followers,
				gained: total(period, item, followerGain)
			}))
		},
		streak: { weeks: 11, longest: 14, recent: [3, 2, 4, 3, 3, 5, 4, 6] }
	};
}

const externalChoices = new Map<string, Schemas['ExternalAnalyticsState']>();
function externalChoice(id: string): Schemas['ExternalAnalyticsState'] {
	const supported = accounts.some((a) => a.id === id);
	return (
		externalChoices.get(id) ?? {
			account_id: id,
			supported,
			enabled: false,
			automatic: false,
			history_days: 0,
			status: 'off',
			tracked: 0,
			measured: 0,
			links: []
		}
	);
}

export const analyticsSamples: Samples = {
	'/analytics/external/{account_id}': {
		get: ({ params }) => externalChoice(params.account_id),
		put: async ({ params, json }) => {
			const { enabled, automatic, history_days } =
				await json<Schemas['ConfigureExternalAnalyticsInputBody']>();
			const choice = {
				...externalChoice(params.account_id),
				enabled,
				automatic,
				history_days,
				status: enabled ? 'complete' : 'off'
			};
			externalChoices.set(params.account_id, choice);
			return choice;
		}
	},
	'/analytics/external/{account_id}/track': {
		post: async ({ params, json }) => {
			const { url } = await json<Schemas['TrackExternalPostInputBody']>();
			const current = externalChoice(params.account_id);
			const choice = {
				...current,
				enabled: true,
				status: 'complete',
				links: [{ url, status: 'not_found' }, ...current.links.filter((link) => link.url !== url)]
			};
			externalChoices.set(params.account_id, choice);
			return choice;
		}
	},
	'/analytics': { get: overview },
	'/analytics/top-posts': { get: topPosts },
	'/analytics/week': { get: lastWeek },
	'/analytics/posts/{publication_id}': {
		get: ({ params }) => ({ items: resultsOf(params.publication_id).map(content) })
	},
	'/workspaces/{workspace_id}/links/report': {
		get: {
			breakdowns: [],
			clicks: 0,
			daily: [],
			days: 30,
			has_attributable_links: false,
			links: [],
			network: [],
			partial: false,
			placements: [],
			updated_at: iso(now)
		}
	},
	'/analytics/refresh': { post: { message: 'Queued', queued: accounts.length } }
};

/** Views on one day over every account, for the pages that show the week. */
export const viewsOn = (ago: number) =>
	sum(accounts.map((account) => accountGain(account, 'visibility', ago)));
