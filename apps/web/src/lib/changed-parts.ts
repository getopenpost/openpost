import { getLocaleTag } from '#lib/i18n.ts';
import { m } from '#lib/paraglide/messages.js';

function partLabel(domain: string): string {
	switch (domain) {
		case 'content':
			return m.changed_part_text();
		case 'segments':
			return m.changed_part_thread();
		case 'destinations':
			return m.changed_part_accounts();
		case 'destination overrides':
			return m.changed_part_versions();
		case 'media':
			return m.changed_part_media();
		case 'settings':
			return m.changed_part_settings();
		case 'schedule':
			return m.changed_part_schedule();
		case 'repost automation':
			return m.changed_part_reposts();
		default:
			return m.changed_part_draft();
	}
}

/** Names the parts of a post that a save changed, as the server reports them. */
export function changedParts(domains: readonly string[]): string {
	const labels = new Set((domains.length ? domains : ['draft']).map(partLabel));
	return new Intl.ListFormat(getLocaleTag(), { type: 'conjunction' }).format(labels);
}
