import type { components } from '#lib/api/types.js';
import type { SocialAccount } from '#lib/api/client.ts';
import { workspaceScheduleFromISO } from '#lib/components/compose/schedule-timezone.ts';
import { m } from '#lib/paraglide/messages.js';
import {
	publicationCalendarOccurrence,
	publicationTentativeOccurrence
} from '#lib/publication-calendar.ts';
import { publicationPreviewMedia } from '#lib/publication-preview.ts';
import { failureRetryAt } from '#lib/publications/failure-fix.ts';
import { formatSocialAccountName } from '#lib/utils.ts';
import { accountCountLabel } from './account-count.ts';
import type { PlanReason } from './plan-week.ts';
import { calendarReviewMarker, type CalendarReviewMarker } from './review-marker.ts';

export type Publication = components['schemas']['PublicationResponse'];

/** `draft` has an authored date and nothing else. The calendar never queues or publishes it. */
/** `retrying` failed, but OpenPost sends it again by itself. Nobody owes a fix. */
export type PostState = 'draft' | 'scheduled' | 'sending' | 'published' | 'retrying' | 'failed';

export interface CalendarAccount {
	id: string;
	platform: string;
	label: string;
	avatarUrl: string;
}

/** A place a plan proposes for a draft. Nothing is saved until the plan is. */
export interface PlanMark {
	why: PlanReason;
	/** Said when the place has the focus: "Tuesdays at 9 AM did best". */
	reason: string;
	kept: boolean;
	/** What stops it from being scheduled as it is. */
	problem: string;
}

export interface CalendarItem {
	id: string;
	key: string;
	href: string;
	title: string;
	status: string;
	state: PostState;
	occursAt: string;
	/** Workspace-local day and minute of the day. */
	dayKey: string;
	minutes: number;
	movable: boolean;
	workspaceId: string;
	accounts: CalendarAccount[];
	platforms: string[];
	imageId: string;
	review: CalendarReviewMarker | null;
	plan?: PlanMark;
}

export interface CalendarItemContext {
	timeZone: string;
	accounts: readonly SocialAccount[];
	canEdit: boolean;
	requiresReview: boolean;
}

export function calendarItem(
	publication: Publication,
	{ timeZone, accounts, canEdit, requiresReview }: CalendarItemContext
): CalendarItem | null {
	const state = postState(publication);
	const occursAt =
		publicationCalendarOccurrence(publication) ?? publicationTentativeOccurrence(publication);
	const local = occursAt ? workspaceScheduleFromISO(occursAt, timeZone) : undefined;
	if (!occursAt || !local) return null;
	const [hour, minute] = local.time.split(':').map(Number);
	const destinations = destinationAccounts(publication, accounts);
	const media = publicationPreviewMedia(publication);
	return {
		id: publication.id,
		key: `publication:${publication.id}`,
		href: `/publications/${encodeURIComponent(publication.id)}`,
		title: publication.title || firstLine(publication.source_text) || m.common_untitled_post(),
		status: publication.status,
		state,
		occursAt,
		dayKey: local.date.toString(),
		minutes: hour * 60 + minute,
		movable: canEdit && (state === 'scheduled' || state === 'draft'),
		workspaceId: publication.workspace_id,
		accounts: destinations,
		platforms: [...new Set(destinations.map((account) => account.platform).filter(Boolean))],
		imageId: media?.mime_type?.startsWith('image/') ? media.id : '',
		review: calendarReviewMarker(publication, requiresReview)
	};
}

function postState({ status, renditions }: Publication): PostState {
	switch (status) {
		case 'scheduled':
			return 'scheduled';
		case 'publishing':
			return 'sending';
		case 'published':
			return 'published';
		case 'failed': {
			const failed = (renditions ?? []).filter((item) => item.status === 'failed');
			const now = Date.now();
			return failed.length && failed.every((item) => failureRetryAt(item, now))
				? 'retrying'
				: 'failed';
		}
		default:
			return 'draft';
	}
}

export function postStateLabel(state: PostState): string {
	switch (state) {
		case 'draft':
			return m.calendar_status_draft();
		case 'scheduled':
			return m.calendar_status_scheduled();
		case 'sending':
			return m.activity_status_publishing();
		case 'published':
			return m.calendar_status_published();
		case 'retrying':
			return m.posts_will_retry();
		case 'failed':
			return m.activity_status_failed();
	}
}

/** The title names the post; everything else describes it. */
export function itemName(item: CalendarItem): string {
	return [
		item.title,
		item.review?.prominent ? item.review.label : '',
		item.accounts.length > 0 ? accountCountLabel(item.accounts.length) : ''
	]
		.filter(Boolean)
		.join(' · ');
}

export function accountBadge(account: SocialAccount): CalendarAccount {
	return {
		id: account.id,
		platform: account.platform,
		label:
			formatSocialAccountName(account.account_username, account.platform, account.alias) ||
			account.slug ||
			platformLabel(account.platform),
		avatarUrl: account.account_avatar_url ?? ''
	};
}

function destinationAccounts(
	publication: Publication,
	accounts: readonly SocialAccount[]
): CalendarAccount[] {
	const byId = new Map<string, CalendarAccount>();
	for (const rendition of publication.renditions ?? []) {
		const id = rendition.social_account_id;
		if (!id || byId.has(id)) continue;
		const account = accounts.find((candidate) => candidate.id === id);
		byId.set(
			id,
			account
				? accountBadge(account)
				: {
						id,
						platform: rendition.platform,
						label: platformLabel(rendition.platform),
						avatarUrl: ''
					}
		);
	}
	return [...byId.values()];
}

const platformNames = new Map([
	['x', 'X'],
	['twitter', 'X'],
	['mastodon', 'Mastodon'],
	['bluesky', 'Bluesky'],
	['devnull', 'dev/null'],
	['linkedin', 'LinkedIn'],
	['threads', 'Threads'],
	['facebook', 'Facebook'],
	['instagram', 'Instagram'],
	['tiktok', 'TikTok'],
	['youtube', 'YouTube']
]);

export function platformLabel(platform: string): string {
	return platformNames.get(platform) ?? platform;
}

function firstLine(text: string): string {
	return text.trim().split(/\n+/)[0]?.trim() ?? '';
}
