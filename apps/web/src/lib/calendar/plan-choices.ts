import { z } from 'zod';

/** What a person decided about a plan. Everything else follows from it. */
export interface PlanChoices {
	perWeek: number;
	seed: number;
	/** Weekdays that may be used, counted from Sunday. */
	days: number[];
	/** Single days left out, as YYYY-MM-DD. */
	skipped: string[];
	/** Places held by the person, by draft. */
	kept: Record<string, string>;
	/** Where the plan had put the others at the last change, by draft. */
	held: Record<string, string>;
	/** Drafts taken off the calendar. */
	out: string[];
	/** Drafts asked for by name, placed before the rest. */
	first: string[];
	/** Plan only these drafts. Empty means every draft without a date. */
	only: string[];
}

/** How someone likes to post. It stays on this device, per workspace. */
export interface Pace {
	days: number[];
	goal: number;
}

export const MOST_PER_WEEK = 28;
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
const DEFAULT_PACE: Pace = { days: EVERY_DAY, goal: 5 };

/** Entries that cannot be read are left out; the rest of what was saved still counts. */
const texts = z
	.array(z.string().nullable().catch(null))
	.transform((list) => list.filter((text) => text !== null))
	.catch([]);
const places = z
	.record(z.string(), z.string().nullable().catch(null))
	.transform((byDraft) => {
		const kept: Record<string, string> = {};
		for (const [id, at] of Object.entries(byDraft)) if (at !== null) kept[id] = at;
		return kept;
	})
	.catch({});
const weekdays = z
	.array(z.number().int().min(0).max(6).nullable().catch(null))
	.transform((list) => {
		const days = [...new Set(list.filter((day) => day !== null))].sort();
		return days.length ? days : EVERY_DAY;
	})
	.catch(EVERY_DAY);
const paceSchema = z.object({
	days: weekdays,
	goal: z.number().int().min(1).max(MOST_PER_WEEK).catch(DEFAULT_PACE.goal)
});
const choicesSchema = z.object({
	perWeek: z.number().int().min(0).max(MOST_PER_WEEK).catch(DEFAULT_PACE.goal),
	seed: z.number().int().min(0).max(1_000_000).catch(0),
	days: weekdays,
	skipped: texts,
	kept: places,
	held: places,
	out: texts,
	first: texts,
	only: texts
});
const planSchema = z.object({ start: z.iso.date(), choices: choicesSchema });

/** Nothing decided yet. */
export const newChoices = (): PlanChoices => choicesSchema.parse({});

export function parsePace(raw: string | null): Pace {
	try {
		return paceSchema.parse(JSON.parse(raw ?? ''));
	} catch {
		return DEFAULT_PACE;
	}
}

/** The plan someone left to look at a post, or nothing when it cannot be read. */
export function parsePlan(raw: string | null): { start: string; choices: PlanChoices } | null {
	try {
		return planSchema.parse(JSON.parse(raw ?? ''));
	} catch {
		return null;
	}
}

export interface ProblemGroup<T> {
	/** The network it is about, when the same sentence names one. */
	problem: string;
	posts: T[];
}

/** Posts that need the same thing, the most common need first. */
export function problemGroups<T extends { problem: string }>(
	posts: readonly T[]
): ProblemGroup<T>[] {
	const groups = Map.groupBy(
		posts.filter(({ problem }) => problem),
		({ problem }) => problem
	);
	return [...groups]
		.map(([problem, posts]) => ({ problem, posts }))
		.sort((a, b) => b.posts.length - a.posts.length);
}
