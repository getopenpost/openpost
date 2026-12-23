import { client } from '#lib/api/client.ts';
import type { components } from '#lib/api/types.js';
import { resolveAppPath } from '#lib/app-path.ts';
import { writeClipboardText } from '#lib/clipboard.ts';
import { publicationDraftCopy } from '#lib/composer/publication-client.ts';
import { toUserMessage } from '#lib/errors.ts';
import { m } from '#lib/paraglide/messages.js';
import { queryClient } from '#lib/query/client.ts';
import { ui } from '#lib/stores/ui.svelte.ts';
import { showToast } from '#lib/toast.ts';
import { openPostQueryKeys, seedPublicationDetail } from '@openpost/query-catalog';
import { destinationsToCorrect } from './failure-fix';
import { publicationAppUrl, publicationProviderUrl } from './post-menu';

type Publication = components['schemas']['PublicationResponse'];

export type DuplicateOutcome =
	| { status: 'created'; draft: Publication }
	| { status: 'failed'; message: string }
	| { status: 'stale' };

/**
 * A copy of a failed post only goes where the network refused it, so it can never post
 * again where the post is live. The server holds it to that and keeps one copy per failure.
 */
function draftCopyBody(publication: Publication) {
	if (publication.status !== 'failed') return publicationDraftCopy(publication);
	const targets = new Set(destinationsToCorrect(publication).map(({ id }) => id));
	if (!targets.size) return undefined;
	return {
		...publicationDraftCopy(publication, ({ id }) => targets.has(id)),
		corrects_publication_id: publication.id
	};
}

/**
 * Creates a draft copy of a post and seeds the caches. For a failed post this is "Edit and
 * retry": pressing it again opens the same corrected draft. The caller keeps `idempotencyKey`
 * across retries so an ambiguous response cannot create a second draft. `isCurrent` is checked
 * after the request; return false when the user or workspace changed meanwhile.
 */
export async function duplicatePublicationAsDraft(
	publication: Publication,
	options: {
		idempotencyKey: string;
		isCurrent?: () => boolean;
		failureMessage?: string;
	}
): Promise<DuplicateOutcome> {
	const workspaceId = publication.workspace_id;
	const isCurrent = options.isCurrent ?? (() => true);
	const fallback = options.failureMessage ?? m.publication_copy_failed();
	const body = draftCopyBody(publication);
	if (!body) return { status: 'failed', message: m.publication_edit_retry_unavailable() };
	try {
		const { data, error } = await client.POST('/publications', {
			params: { header: { 'Idempotency-Key': options.idempotencyKey } },
			body
		});
		if (error || !data) {
			return { status: 'failed', message: toUserMessage(error, fallback) };
		}
		if (!isCurrent()) return { status: 'stale' };
		await Promise.all([
			queryClient.cancelQueries({
				queryKey: openPostQueryKeys.publications.detail(workspaceId, data.id),
				exact: true
			}),
			queryClient.cancelQueries({
				queryKey: openPostQueryKeys.publications.list(workspaceId)
			})
		]);
		if (!isCurrent()) return { status: 'stale' };
		seedPublicationDetail(queryClient, data, workspaceId);
		ui.invalidatePublications({ workspaceId, scopes: ['drafts', 'activity'] }, { immediate: true });
		return { status: 'created', draft: data };
	} catch {
		return { status: 'failed', message: fallback };
	}
}

/** Copies the provider permalink for a published post, otherwise the post's app URL. */
export async function copyPublicationLink(
	publication: Pick<Publication, 'id' | 'status' | 'renditions'>
): Promise<void> {
	const url =
		publicationProviderUrl(publication) ??
		publicationAppUrl(
			window.location.origin,
			resolveAppPath(`/publications/${encodeURIComponent(publication.id)}`)
		);
	try {
		await writeClipboardText(url);
		showToast(m.publication_link_copied(), 'success');
	} catch {
		showToast(m.publication_link_copy_failed(), 'error');
	}
}
