import { m } from '#lib/paraglide/messages.js';
import { getPlatformName } from '#lib/utils.ts';

/** What to call someone whose network does not say who they are. */
export function namelessPerson(platform: string): string {
	return platform === 'linkedin'
		? m.people_linkedin_member()
		: m.people_someone_on({ platform: getPlatformName(platform) });
}

export const authorName = (item: {
	author_name: string;
	author_handle: string;
	platform: string;
}): string => item.author_name || item.author_handle || namelessPerson(item.platform);

export const counterpartName = (conversation: {
	counterpart_name: string;
	counterpart_handle: string;
	platform: string;
}): string =>
	conversation.counterpart_name ||
	conversation.counterpart_handle ||
	namelessPerson(conversation.platform);
