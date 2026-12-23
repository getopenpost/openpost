/**
 * Plans drafts onto free times. Pure: the same input always gives the same plan, and another
 * `seed` gives another arrangement under the same rules.
 */

const HOUR = 3_600_000;
/** Two posts for one network never go out closer together than this. */
export const NETWORK_GAP = 4 * HOUR;
/** Posts for different networks still keep some air between them. */
const POST_GAP = HOUR / 2;
/** From here an hour of the week did better than the account's usual result. */
export const DID_WELL = 1.25;

export interface PlanDraft {
	id: string;
	networks: readonly string[];
	/** Posts of one series go out on different days. Empty for a post on its own. */
	series: string;
	/** Can be scheduled as it is. Drafts that need something are placed last. */
	ready: boolean;
}

export interface PlanTime {
	at: string;
	/** Workspace-local day, as YYYY-MM-DD. */
	day: string;
	/** One of the workspace's posting times, which always come first. */
	slot: boolean;
	/** What posts of this hour of the week got against their usual. 0 when unknown. */
	usual: number;
	/** No hour of the week did better. */
	best: boolean;
}

export interface PlanPost {
	at: string;
	day: string;
	networks: readonly string[];
	series: string;
}

export interface PlanInput {
	/** In the order they should get a place. */
	drafts: readonly PlanDraft[];
	/** Free times the person allows: no past, no day they left out. */
	times: readonly PlanTime[];
	/** What already holds a time, inside the planned days and around them. */
	posts: readonly PlanPost[];
	/** Places the person chose, by draft. They stay whatever else changes. */
	kept: ReadonlyMap<string, { at: string; day: string }>;
	/** Where drafts were before this change. They stay there while that still works. */
	held?: ReadonlyMap<string, string>;
	/** Drafts the person asked for, placed before all others. */
	first?: readonly string[];
	/** Posts a week should have, counting those already there. */
	perWeek: number;
	/** The days of each week that may be used. Later weeks open only when drafts are left. */
	weeks: readonly (readonly string[])[];
	seed: number;
}

/** Why a draft is where it is. */
export type PlanReason = 'best' | 'good' | 'slot' | 'yours';

export interface PlanPlace {
	id: string;
	at: string;
	day: string;
	why: PlanReason;
}

export interface WeekPlanResult {
	/** Earliest first. */
	places: PlanPlace[];
	/** Drafts without a place, in the order they would get one. */
	waiting: string[];
}

export function planWeek(input: PlanInput): WeekPlanResult {
	const { drafts, kept, seed } = input;
	const places: PlanPlace[] = [];
	const taken: PlanPost[] = [...input.posts];

	const put = (draft: PlanDraft, { at, day }: { at: string; day: string }, why: PlanReason) => {
		places.push({ id: draft.id, at, day, why });
		taken.push({ at, day, networks: draft.networks, series: draft.series });
	};

	for (const draft of drafts) {
		const place = kept.get(draft.id);
		if (place) put(draft, place, 'yours');
	}

	const asked = new Map((input.first ?? []).map((id, index) => [id, index]));
	const turn = (draft: PlanDraft) => asked.get(draft.id) ?? asked.size + (draft.ready ? 0 : 1);
	let waiting = drafts
		.filter(({ id }) => !kept.has(id))
		.map((draft, index) => ({ draft, order: seed ? chance(seed, draft.id) : index }))
		.sort((a, b) => turn(a.draft) - turn(b.draft) || a.order - b.order)
		.map(({ draft }) => draft);

	for (const week of input.weeks) {
		if (!waiting.length) break;
		const days = new Set(week);
		const times = input.times.filter(({ day }) => days.has(day));
		let room = input.perWeek - taken.filter(({ day }) => days.has(day)).length;
		const settle = (find: (draft: PlanDraft) => PlanTime | undefined) => {
			waiting = waiting.filter((draft) => {
				const time = room > 0 ? find(draft) : undefined;
				if (!time) return true;
				put(draft, time, time.usual >= DID_WELL ? (time.best ? 'best' : 'good') : 'slot');
				room--;
				return false;
			});
		};
		settle((draft) => {
			const at = input.held?.get(draft.id);
			return times.find((time) => time.at === at && fits(draft, time, taken));
		});
		settle((draft) => pick(draft, times, taken, seed));
	}

	return {
		places: places.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)),
		waiting: waiting.map(({ id }) => id)
	};
}

/**
 * The best time still open to a draft: posting times first, then the emptiest day, then the hours
 * that did well, then the day furthest from other posts, then the earliest.
 */
export function pick(
	draft: PlanDraft,
	times: readonly PlanTime[],
	taken: readonly PlanPost[],
	seed: number
): PlanTime | undefined {
	const busy = new Map<string, number>();
	for (const { day } of taken) busy.set(day, (busy.get(day) ?? 0) + 1);
	const rank = (time: PlanTime) => {
		const result = time.usual >= DID_WELL ? time.usual : 1;
		return [
			time.slot ? 0 : 1,
			busy.get(time.day) ?? 0,
			-(seed ? result * (0.5 + chance(seed, `${draft.id} ${time.at}`)) : result),
			-Math.min(...Array.from(busy.keys(), (day) => daysApart(day, time.day)), 366),
			Date.parse(time.at)
		];
	};
	return times
		.filter((time) => fits(draft, time, taken))
		.map((time) => ({ time, rank: rank(time) }))
		.sort((a, b) => {
			const at = a.rank.findIndex((value, index) => value !== b.rank[index]);
			return at === -1 ? 0 : a.rank[at] - b.rank[at];
		})[0]?.time;
}

/** Whether a draft can go out at a time without crowding a post that is already there. */
export function fits(
	draft: Pick<PlanDraft, 'networks' | 'series'>,
	time: { at: string; day: string },
	taken: readonly PlanPost[]
): boolean {
	const at = Date.parse(time.at);
	return taken.every((post) => {
		if (draft.series && draft.series === post.series && post.day === time.day) return false;
		const apart = Math.abs(Date.parse(post.at) - at);
		const shared = post.networks.some((network) => draft.networks.includes(network));
		return apart >= (shared ? NETWORK_GAP : POST_GAP);
	});
}

const daysApart = (a: string, b: string) =>
	Math.abs(Date.parse(`${a}T00:00Z`) - Date.parse(`${b}T00:00Z`)) / (24 * HOUR);

/** A steady number from 0 to 1 for one seed and name. */
function chance(seed: number, name: string): number {
	let hash = 2_166_136_261 ^ seed;
	for (const letter of name) hash = Math.imul(hash ^ (letter.codePointAt(0) ?? 0), 16_777_619);
	hash = Math.imul(hash ^ (hash >>> 15), 2_246_822_507);
	hash = Math.imul(hash ^ (hash >>> 13), 3_266_489_909);
	return ((hash ^ (hash >>> 16)) >>> 0) / 2 ** 32;
}

export interface HourResult {
	weekday: number;
	hour: number;
	posts: number;
	of_usual: number;
}

/** One post is luck; an hour counts from the second. */
const HOUR_MINIMUM_POSTS = 2;
const counts = ({ posts }: HourResult) => posts >= HOUR_MINIMUM_POSTS;

const onTheHour = ({ hour }: HourResult) => `${String(hour).padStart(2, '0')}:00`;

/** The times of a weekday, as "HH:MM", whose posts did better than the account's usual, best first. */
export function goodTimes(hours: readonly HourResult[], weekday: number): string[] {
	return hours
		.filter((hour) => hour.weekday === weekday && counts(hour) && hour.of_usual >= DID_WELL)
		.sort((left, right) => right.of_usual - left.of_usual)
		.map(onTheHour);
}

/**
 * Every time a plan may use: the free posting times, then the hours that did well before. `days`
 * are only the ones the person allows, with their weekday counted from Sunday.
 */
export function planTimes({
	days,
	slots,
	hours,
	instant,
	earliest
}: {
	days: readonly { key: string; weekday: number }[];
	/** Free posting times of a day, as "HH:MM". */
	slots: (day: string) => readonly string[];
	hours: readonly HourResult[];
	/** The instant of a local day and time, or nothing when the clock skips it. */
	instant: (day: string, time: string) => string | undefined;
	earliest: number;
}): PlanTime[] {
	const known = hours.filter(counts);
	const top = Math.max(0, ...known.map(({ of_usual }) => of_usual));
	const times: PlanTime[] = [];
	for (const { key, weekday } of days) {
		const results = known.filter((hour) => hour.weekday === weekday);
		const usual = (time: string) =>
			results.find(({ hour }) => hour === Number(time.slice(0, 2)))?.of_usual ?? 0;
		const free = slots(key);
		const good = goodTimes(hours, weekday)
			.filter((time) => !free.includes(time))
			.sort();
		for (const time of [...free, ...good]) {
			const at = instant(key, time);
			if (!at || Date.parse(at) <= earliest) continue;
			const result = usual(time);
			times.push({
				at,
				day: key,
				slot: free.includes(time),
				usual: result,
				best: result > 0 && result === top
			});
		}
	}
	return times;
}
