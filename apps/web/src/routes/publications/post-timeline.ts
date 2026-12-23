import type { CalendarDate } from '@internationalized/date';
import {
	workspaceClock,
	workspaceScheduleFromISO
} from '#lib/components/compose/schedule-timezone.ts';
import { dueAt } from '#lib/departures/departure.ts';
import { publicationActivityOccurrence } from '#lib/publication-calendar.ts';
import type { PostItem } from './post-item.ts';

/** How far ahead an empty day is worth showing. */
export const GAP_DAYS = 7;

export interface TimelineDay {
	key: string;
	date: CalendarDate;
	/** Days from today in the workspace; negative once it has passed. */
	distance: number;
	posts: PostItem[];
}

function placeByDay(posts: readonly PostItem[], timeZone: string, now: number) {
	const today = workspaceClock(timeZone, new Date(now)).date;
	const days = new Map<string, TimelineDay>();
	const day = (date: CalendarDate) => {
		const key = date.toString();
		const found = days.get(key) ?? { key, date, distance: date.compare(today), posts: [] };
		days.set(key, found);
		return found;
	};
	for (const post of posts) {
		const placed = workspaceScheduleFromISO(postMoment(post), timeZone);
		day(placed?.date ?? today).posts.push(post);
	}
	return { today, day, days };
}

const moment = (post: PostItem) => Date.parse(postMoment(post)) || 0;

/** When a post goes out, went out or was last tried. */
export function postMoment(post: PostItem): string {
	return publicationActivityOccurrence(post.publication);
}

/**
 * Scheduled posts by day, earliest first, with the empty days of the coming week. The server lists
 * posts in the order they go out, so every day before `knownUntil` is complete. A day beyond it
 * may only look empty and is left out.
 */
export function scheduleTimeline(
	posts: readonly PostItem[],
	timeZone: string,
	now: number,
	knownUntil: number
): TimelineDay[] {
	// A post that was just moved keeps its old place in the list until the next read.
	const ordered = posts.toSorted((left, right) => moment(left) - moment(right));
	const { today, day, days } = placeByDay(ordered, timeZone, now);
	const horizon = Number.isFinite(knownUntil)
		? workspaceClock(timeZone, new Date(knownUntil)).date
		: undefined;
	for (let offset = 0; offset < GAP_DAYS; offset++) {
		const date = today.add({ days: offset });
		if (horizon ? date.compare(horizon) < 0 : knownUntil > 0) day(date);
	}
	return [...days.values()].sort((left, right) => left.date.compare(right.date));
}

/** What already happened, latest first. */
export function pastTimeline(
	posts: readonly PostItem[],
	timeZone: string,
	now: number
): TimelineDay[] {
	const ordered = posts.toSorted((left, right) => moment(right) - moment(left));
	return [...placeByDay(ordered, timeZone, now).days.values()];
}

/** The post that goes out next. Anything already due is on its way, not next. */
export function nextToGo(posts: readonly PostItem[], now: number): string {
	let next = '';
	let soonest = Infinity;
	for (const { id, publication } of posts) {
		const at = Date.parse(publication.scheduled_at ?? '');
		if (publication.status !== 'scheduled' || !(at > now) || at >= soonest) continue;
		soonest = at;
		next = id;
	}
	return next;
}

/** A post stops being a plan once its time has come, whatever the queue has done so far. */
export function isGoingOut(post: PostItem, now: number): boolean {
	const { status } = post.publication;
	return status === 'publishing' || (status === 'scheduled' && dueAt(post.publication) <= now);
}
