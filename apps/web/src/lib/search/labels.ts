import type { Finding, FindingKind } from '@openpost/query-catalog';
import { getLocaleTag } from '#lib/i18n.ts';
import { m } from '#lib/paraglide/messages.js';
import { publicationStatusLabel } from '#lib/publication-status.ts';
import { getPlatformName } from '#lib/utils.ts';

export const findingKinds: readonly FindingKind[] = [
	'post',
	'message',
	'note',
	'link',
	'media',
	'account'
];

export function kindLabel(kind: FindingKind): string {
	switch (kind) {
		case 'post':
			return m.common_posts();
		case 'message':
			return m.search_kind_messages();
		case 'note':
			return m.compose_ai_context_notes();
		case 'link':
			return m.compose_ai_context_links();
		case 'media':
			return m.common_media();
		default:
			return m.common_accounts();
	}
}

/** Short beside this year's results, with the year on older ones. */
function dayLabel(at: string, timeZone: string, now: number): string {
	const date = new Date(at);
	return date.toLocaleDateString(getLocaleTag(), {
		month: 'short',
		day: 'numeric',
		year: Math.abs(now - date.getTime()) > 300 * 86_400_000 ? 'numeric' : undefined,
		timeZone
	});
}

/** The quiet facts under a result: where the words are, its state and when. */
export function findingFacts(finding: Finding, timeZone: string, now = Date.now()): string[] {
	const day = dayLabel(finding.occurred_at, timeZone, now);
	switch (finding.kind) {
		case 'post':
			return [
				finding.status === 'published' ? '' : publicationStatusLabel(finding.status ?? ''),
				// A draft has no day of its own worth telling apart from its last save.
				finding.status === 'draft' ? '' : day,
				finding.part ? m.search_place_part({ part: finding.part }) : '',
				finding.version ? m.search_place_version({ network: getPlatformName(finding.version) }) : ''
			].filter(Boolean);
		case 'link':
			return [
				finding.link?.short_url ?? '',
				finding.link ? m.links_clicks_in_window({ count: finding.link.clicks }) : ''
			].filter(Boolean);
		case 'account':
			return (finding.platforms ?? []).map(getPlatformName);
		case 'media':
			return [finding.place === 'name' ? '' : finding.title, day].filter(Boolean);
		default:
			return [day];
	}
}
