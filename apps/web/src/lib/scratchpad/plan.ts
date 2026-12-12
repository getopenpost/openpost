import { startOfWeek, parseDate, getDayOfWeek } from '@internationalized/date';
import type { ScratchpadItem } from '@openpost/query-catalog';

const weekdays = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
/** Day of the week for a calendar date, 0 for Sunday. */
export function weekday(date: string) {
	return getDayOfWeek(parseDate(date), 'en-US', 'sun');
}

export function weekDates(date: string, offset: number, weekStart = 1) {
	const start = startOfWeek(parseDate(date), 'en-GB', weekdays[weekStart]).add({ weeks: offset });
	return Array.from({ length: 7 }, (_, i) => start.add({ days: i }));
}

export type WeekPreferences = { days: number[]; goal: number };
export const defaultWeekPreferences: WeekPreferences = { days: [1, 2, 3, 4, 5], goal: 3 };
export function parseWeekPreferences(raw: string | null | undefined): WeekPreferences {
	try {
		const value: unknown = JSON.parse(raw ?? '');
		const stored = typeof value === 'object' && value ? value : {};
		const list: unknown[] = 'days' in stored && Array.isArray(stored.days) ? stored.days : [];
		const days = [...new Set(list)]
			.filter((d): d is number => Number.isInteger(d) && Number(d) >= 0 && Number(d) < 7)
			.sort();
		const goal = 'goal' in stored ? Number(stored.goal) : NaN;
		if (days.length && Number.isInteger(goal) && goal >= 1 && goal <= 7) return { days, goal };
	} catch {
		/* Fall back to the default week. */
	}
	return { ...defaultWeekPreferences, days: [...defaultWeekPreferences.days] };
}

/** A planned change: a Scratchpad note move, or a standalone draft to link. */
export type Proposal = {
	id: string;
	planned_date: string;
	expected_revision?: number;
	draft?: true;
};
export type Candidate = Omit<Proposal, 'planned_date'>;

// Inspiration is someone else's material. An annotation alone does not make it a post.
export function isInspiration(note: ScratchpadItem) {
	return (
		!note.publication_id &&
		!note.draft_text?.trim() &&
		Boolean(note.source_url || note.source_excerpt)
	);
}

/** Unplanned writing that can fill a day, drafts first. */
export function planCandidates(notes: ScratchpadItem[], drafts: { id: string }[]): Candidate[] {
	const linked = new Set(notes.map((n) => n.publication_id).filter(Boolean));
	const open = notes.filter((n) => !n.planned_date && !isInspiration(n));
	const written = (n: ScratchpadItem) => Boolean(n.publication_id || n.draft_text?.trim());
	const note = (n: ScratchpadItem): Candidate => ({ id: n.id, expected_revision: n.revision });
	return [
		...open.filter(written).map(note),
		...drafts.filter((d) => !linked.has(d.id)).map((d): Candidate => ({ id: d.id, draft: true })),
		...open.filter((n) => !written(n) && n.text.trim()).map(note)
	];
}

export function proposeDates({
	notes,
	candidates,
	dates,
	today,
	scheduled = [],
	preferences = defaultWeekPreferences
}: {
	notes: ScratchpadItem[];
	candidates: Candidate[];
	dates: string[];
	today: string;
	scheduled?: string[];
	preferences?: WeekPreferences;
}) {
	const booked = notes
		.map((note) => note.planned_date)
		.concat(scheduled)
		.filter((d) => dates.includes(d));
	const occupied = new Set(booked);
	const slots = dates.filter(
		(date) => preferences.days.includes(weekday(date)) && date >= today && !occupied.has(date)
	);
	const proposals: Proposal[] = [];
	const available = [...candidates];
	// Space posts across the chosen days, keeping existing plans in place.
	while (available.length && slots.length && booked.length + proposals.length < preferences.goal) {
		const distance = (date: string) =>
			Math.min(...Array.from(occupied, (d) => Math.abs(dates.indexOf(date) - dates.indexOf(d))));
		slots.sort((a, b) => distance(b) - distance(a));
		const planned_date = slots.shift()!;
		occupied.add(planned_date);
		proposals.push({ ...available.shift()!, planned_date });
	}
	return proposals.sort((a, b) => a.planned_date.localeCompare(b.planned_date));
}

export function splitCapture(text: string) {
	const match = text.match(/https?:\/\/[^\s]+/iu);
	if (!match) return { text: text.trim() };
	try {
		const url = new URL(match[0]);
		if (!url.username && !url.password && url.hostname)
			return { source_url: url.href, text: text.replace(match[0], '').trim() };
	} catch {
		/* Keep malformed pasted text editable as a note. */
	}
	return { text: text.trim() };
}
