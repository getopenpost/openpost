import type { components } from '#lib/api/types.js';
import { getLocaleTag } from '#lib/i18n.ts';
import { m } from '#lib/paraglide/messages.js';

type Post = Pick<components['schemas']['PublicationResponse'], 'status' | 'scheduled_at'>;

/** Deleting a scheduled post cancels it, so its question names the day it would have gone out. */
export function scheduledDeleteQuestion(
	post: Post | null | undefined,
	timeZone: string
): { title: string; description: string } | undefined {
	const at = Date.parse(post?.scheduled_at ?? '');
	if (post?.status !== 'scheduled' || !(at > 0)) return undefined;
	const far = Math.abs(at - Date.now()) > 300 * 24 * 60 * 60 * 1000;
	const date = new Date(at).toLocaleDateString(getLocaleTag(), {
		weekday: 'short',
		month: 'short',
		day: 'numeric',
		year: far ? 'numeric' : undefined,
		timeZone
	});
	return {
		title: m.publication_delete_scheduled_title(),
		description: m.publication_delete_scheduled_body({ date })
	};
}
