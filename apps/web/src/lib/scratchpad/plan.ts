import { startOfWeek, parseDate, getDayOfWeek } from '@internationalized/date';
import type { ScratchpadItem } from '@openpost/query-catalog';
import type { DayChange } from './client.ts';

const weekdays = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
export function isWorkday(date: string) {
	const day = getDayOfWeek(parseDate(date), 'en-US', 'sun');
	return day > 0 && day < 6;
}

export function weekDates(date: string, offset: number, weekStart = 1) {
	const start = startOfWeek(parseDate(date), 'en-GB', weekdays[weekStart]).add({ weeks: offset });
	return Array.from({ length: 7 }, (_, i) => start.add({ days: i }));
}

export function proposeDates(
	notes: ScratchpadItem[],
	dates: string[],
	today: string,
	scheduled: string[] = []
) {
	const occupied = new Set(
		notes
			.map((note) => note.planned_date)
			.concat(scheduled)
			.filter((d) => dates.includes(d))
	);
	const slots = dates.filter((date) => isWorkday(date) && date >= today && !occupied.has(date));
	const proposals: DayChange[] = [];
	// Space up to three posts across the week, keeping existing plans in place.
	const available = notes.filter(
		(note) => !note.planned_date && (note.draft_text || note.text || note.publication_id)
	);
	while (available.length && slots.length && occupied.size < 3) {
		const distance = (date: string) =>
			Math.min(...Array.from(occupied, (d) => Math.abs(dates.indexOf(date) - dates.indexOf(d))));
		slots.sort((a, b) => distance(b) - distance(a));
		const planned_date = slots.shift()!;
		occupied.add(planned_date);
		const { id, revision } = available.shift()!;
		proposals.push({ id, planned_date, expected_revision: revision });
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
