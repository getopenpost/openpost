import type { Person, Regular } from '@openpost/query-catalog';
import { getLocaleTag } from '#lib/i18n.ts';
import { m } from '#lib/paraglide/messages.js';

const DAY = 86_400_000;

/** Networks whose rules allow remembering who someone is. The server decides, this only saves asking. */
const remembering = new Set(['bluesky', 'mastodon', 'pixelfed', 'peertube', 'lemmy', 'piefed']);
export const remembersPeople = (platform: string) => remembering.has(platform);

/** "since August", "since Dec 3" within this month, "since August 2025" from another year. */
function since(value: string, now: number): string {
	const date = new Date(value);
	const today = new Date(now);
	const sameYear = date.getFullYear() === today.getFullYear();
	const sameMonth = sameYear && date.getMonth() === today.getMonth();
	return new Intl.DateTimeFormat(
		getLocaleTag(),
		sameMonth
			? { month: 'short', day: 'numeric' }
			: { month: 'long', year: sameYear ? undefined : 'numeric' }
	).format(date);
}

/** "today", "yesterday", then the date. */
function on(value: string, now: number): string {
	const date = new Date(value);
	const today = new Date(now);
	const midnight = (day: Date) => Date.UTC(day.getFullYear(), day.getMonth(), day.getDate());
	const days = Math.round((midnight(today) - midnight(date)) / DAY);
	if (days >= 0 && days < 2)
		return new Intl.RelativeTimeFormat(getLocaleTag(), { numeric: 'auto' }).format(-days, 'day');
	return new Intl.DateTimeFormat(getLocaleTag(), {
		month: 'short',
		day: 'numeric',
		year: date.getFullYear() === today.getFullYear() ? undefined : 'numeric'
	}).format(date);
}

const written = (person: Person) =>
	person.comments + person.mentions + person.reviews + (person.messages ?? 0);

/** More than what is open already, or an answer to it. */
export const hasHistory = (person: Person) => written(person) > 1;

/** "9 comments, 4 messages since August". */
export function contact(person: Person, now: number): string {
	const { comments, mentions, reviews, messages = 0, first_at } = person;
	const parts = [
		comments === 1 ? m.people_comments_one() : comments && m.people_comments({ count: comments }),
		mentions === 1 ? m.people_mentions_one() : mentions && m.people_mentions({ count: mentions }),
		reviews === 1 ? m.people_reviews_one() : reviews && m.people_reviews({ count: reviews }),
		messages === 1 ? m.people_messages_one() : messages && m.people_messages({ count: messages })
	].flatMap((part) => part || []);
	const what = new Intl.ListFormat(getLocaleTag(), { type: 'unit', style: 'short' }).format(parts);
	return what && first_at ? m.people_since({ what, when: since(first_at, now) }) : what;
}

/** What is worth knowing before answering, in one line. Empty when nothing is. */
export function facts(person: Person, now: number): string {
	if (person.first_time) return m.people_first_time();
	if (!hasHistory(person)) return '';
	return [
		contact(person, now),
		person.last_answered_at && m.people_answered({ when: on(person.last_answered_at, now) })
	]
		.filter(Boolean)
		.join(' · ');
}

export const regularFacts = (regular: Regular, now: number) =>
	[m.people_days({ days: regular.days }), contact(regular, now)].filter(Boolean).join(' · ');

export const personName = (person: Person) =>
	person.name || person.handle || m.common_untitled_user();
