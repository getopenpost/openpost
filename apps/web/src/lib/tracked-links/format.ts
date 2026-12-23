import { m } from '#lib/paraglide/messages.js';
import { getLocaleTag } from '#lib/i18n.ts';
import type { TrackedLink, TrackedLinkLibrary } from '#lib/query/tracked-links.ts';

export function formatClicks(value: number): string {
	return new Intl.NumberFormat(getLocaleTag()).format(value);
}

export function formatDay(day: string): string {
	const date = new Date(day.length === 10 ? `${day}T00:00:00Z` : day);
	if (!Number.isFinite(date.getTime())) return day;
	return new Intl.DateTimeFormat(getLocaleTag(), {
		month: 'short',
		day: 'numeric',
		timeZone: 'UTC'
	}).format(date);
}

export function formatMoment(value: string): string {
	const date = new Date(value);
	// Go sends the zero time when nothing has been processed yet.
	if (!Number.isFinite(date.getTime()) || date.getUTCFullYear() < 2000) return '';
	return new Intl.DateTimeFormat(getLocaleTag(), {
		dateStyle: 'medium',
		timeStyle: 'short'
	}).format(date);
}

/** The short URL as people read it, without the protocol. */
export const shortLabel = (link: Pick<TrackedLink, 'short_url'>) =>
	link.short_url.replace(/^https?:\/\//, '');

export const isExpired = (link: Pick<TrackedLink, 'expires_at'>) =>
	Boolean(link.expires_at && Date.parse(link.expires_at) <= Date.now());

export function linkStateLabel(link: TrackedLink): string {
	if (link.status === 'archived') return m.engagement_archived();
	if (link.status === 'paused') return m.workflows_paused();
	return isExpired(link) ? m.settings_token_status_expired() : '';
}

/** Where visitors go right now. A scheduled change takes over by itself. */
export const currentDestination = (
	link: Pick<TrackedLink, 'destination' | 'next_destination' | 'switch_at'>
) =>
	link.next_destination && link.switch_at && Date.parse(link.switch_at) <= Date.now()
		? link.next_destination
		: link.destination;

function formatLocalDay(value: string): string {
	return new Intl.DateTimeFormat(getLocaleTag(), { month: 'short', day: 'numeric' }).format(
		new Date(value)
	);
}

/** What is unusual about a link, most urgent first. An ordinary link has nothing to say. */
export function linkNotes(link: TrackedLink): string[] {
	const state = linkStateLabel(link);
	if (state) return [state];
	const notes: string[] = [];
	if (link.targets && link.targets.length > 1)
		notes.push(m.links_state_split({ count: formatClicks(link.targets.length) }));
	if (link.next_destination && link.switch_at && Date.parse(link.switch_at) > Date.now())
		notes.push(m.links_state_changes({ date: formatLocalDay(link.switch_at) }));
	if (link.expires_at) notes.push(m.links_state_expires({ date: formatLocalDay(link.expires_at) }));
	return notes;
}

export interface DomainChoice {
	hostname: string;
	/** The managed host generates its own endings. */
	shared: boolean;
}

/** Domains a new link can use, default first. */
export function domainChoices(
	library: Pick<TrackedLinkLibrary, 'domains' | 'default_domain'> | undefined
): DomainChoice[] {
	if (!library) return [];
	const choices = library.domains
		.filter((domain) => domain.status === 'active')
		.map(({ hostname, shared }) => ({ hostname, shared }));
	const fallback = library.default_domain;
	// The managed host comes from server configuration and may have no domain row.
	if (fallback && !library.domains.some((domain) => domain.hostname === fallback))
		choices.push({ hostname: fallback, shared: true });
	return choices.toSorted(
		(left, right) => Number(right.hostname === fallback) - Number(left.hostname === fallback)
	);
}

/** Links left this month, or undefined when the plan does not limit them. */
export function linksRemaining(
	library: Pick<TrackedLinkLibrary, 'used' | 'limit'> | undefined
): number | undefined {
	if (!library || library.limit <= 0) return undefined;
	return Math.max(0, library.limit - library.used);
}

/** An ISO time as a `datetime-local` value in the viewer's time zone, and back. */
export function toLocalInput(value: string | undefined): string {
	if (!value) return '';
	const date = new Date(value);
	if (!Number.isFinite(date.getTime())) return '';
	return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function fromLocalInput(value: string): string | undefined {
	const date = new Date(value);
	return value && Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}
