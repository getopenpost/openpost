import type { components } from '@openpost/api-contract';
import type { ScratchpadItem } from '@openpost/query-catalog';
import type { Input } from './client.ts';

type Comment = Pick<
	components['schemas']['EngagementItem'],
	'kind' | 'body' | 'hidden' | 'deleted_at' | 'provider_post_url'
>;
type Post = Pick<components['schemas']['ContentOverview'], 'title' | 'excerpt' | 'external_url'>;

/** Keeps only a public http(s) link the Scratchpad accepts as a source. */
function publicURL(value?: string) {
	try {
		const url = new URL(value ?? '');
		return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password
			? url.href
			: '';
	} catch {
		return '';
	}
}

function reference(workspace_id: string, excerpt: string, url?: string): Input | null {
	const source_excerpt = excerpt.trim();
	const source_url = publicURL(url);
	if (!workspace_id || (!source_excerpt && !source_url)) return null;
	// Only the public words and link. No author, handle or note text is copied.
	return { workspace_id, text: '', source_excerpt, source_url };
}

/** A visible public comment as a reference, or null for anything else (reviews, mentions, hidden, deleted). */
export function commentReference(workspaceId: string, item: Comment): Input | null {
	if ((item.kind || 'comment') !== 'comment' || item.hidden || item.deleted_at) return null;
	if (!item.body.trim()) return null;
	return reference(workspaceId, item.body, item.provider_post_url);
}

/** A published post as inspiration for a follow-up. */
export function postReference(workspaceId: string, item: Post): Input | null {
	const title = item.title.trim();
	const excerpt = item.excerpt.trim();
	const text = excerpt.startsWith(title) ? excerpt : [title, excerpt].filter(Boolean).join('\n\n');
	return reference(workspaceId, text, item.external_url);
}

type Receipt = Pick<ScratchpadItem, 'id'>;

// Each page owns its in-flight requests and receipts. Never keep source
// contents or share saved state with another page session.
export function createReferenceSaver(save: (input: Input) => Promise<Receipt>) {
	const requests = new Map<string, Promise<Receipt>>();
	return (key: string, body: Input) => {
		const id = JSON.stringify([body.workspace_id, key]);
		const existing = requests.get(id);
		if (existing) return existing;
		const request = save(body)
			.then(({ id }) => ({ id }))
			.catch((error) => {
				requests.delete(id);
				throw error;
			});
		requests.set(id, request);
		return request;
	};
}
