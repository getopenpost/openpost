import type { SocialAccount } from '#lib/api/client.ts';
import { calendarItem, type CalendarItem } from '#lib/calendar/calendar-item.ts';
import { workspaceScheduleFromISO } from '#lib/components/compose/schedule-timezone.ts';
import { isGoingOut, postMoment } from '../publications/post-timeline.ts';
import { postItem, type PostItem, type Publication } from '../publications/post-item.ts';

/** What someone sees at a glance: it went out, it is the next one, it needs a person. */
export type StopState = 'sent' | 'next' | 'later' | 'sending' | 'retrying' | 'failed' | 'draft';

export interface PostStop {
	kind: 'post';
	key: string;
	minutes: number;
	at: string;
	state: StopState;
	post: PostItem;
	item: CalendarItem;
}

export interface FreeStop {
	kind: 'free';
	key: string;
	minutes: number;
	at: string;
	/** Workspace clock time as "HH:MM". */
	time: string;
}

export type Stop = PostStop | FreeStop;

export interface DayContext {
	timeZone: string;
	accounts: readonly SocialAccount[];
	canEdit: boolean;
	requiresReview: boolean;
	now: number;
}

export const clockMinutes = (time: string) => {
	const [hour, minute] = time.split(':').map(Number);
	return hour * 60 + minute;
};

export const clock = (minutes: number) =>
	`${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** Everything on one day's line, in the order of the day. */
export function dayStops(
	day: {
		date: string;
		posts: Publication[] | null;
		free_times: { at: string; time: string }[] | null;
	},
	context: DayContext,
	next: string
): Stop[] {
	const posts = (day.posts ?? []).map(postItem);
	const stops: Stop[] = [];
	for (const post of posts) {
		const item = calendarItem(post.publication, context);
		const at = postMoment(post);
		const local = workspaceScheduleFromISO(at, context.timeZone);
		// A post moved to another day leaves this line at once, before the next read.
		if (!item || !local || local.date.toString() !== day.date) continue;
		stops.push({
			kind: 'post',
			key: item.key,
			minutes: clockMinutes(local.time),
			at,
			state: stateOf(post, item, next, context.now),
			post,
			item
		});
	}
	const taken = new Set(stops.map(({ minutes }) => minutes));
	for (const { at, time } of day.free_times ?? []) {
		const minutes = clockMinutes(time);
		if (Date.parse(at) <= context.now || taken.has(minutes)) continue;
		stops.push({ kind: 'free', key: `free:${at}`, minutes, at, time });
	}
	return stops.sort((a, b) => a.minutes - b.minutes);
}

function stateOf(post: PostItem, item: CalendarItem, next: string, now: number): StopState {
	if (item.state === 'published') return 'sent';
	if (item.state === 'failed' || item.state === 'retrying' || item.state === 'draft')
		return item.state;
	if (isGoingOut(post, now)) return 'sending';
	return post.id === next ? 'next' : 'later';
}

/** A draft without a date, in the shape the calendar's drag understands. */
export function looseDraft(publication: Publication, context: DayContext): CalendarItem | null {
	const placed = calendarItem(
		{ ...publication, scheduled_at: new Date(context.now).toISOString() },
		context
	);
	return placed && { ...placed, key: `draft:${publication.id}`, movable: context.canEdit };
}
