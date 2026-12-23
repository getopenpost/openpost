import type { ObjectMenuEntry } from '#lib/components/object-menu-entries.svelte';
import type { components } from '#lib/api/types.js';
import { m } from '#lib/paraglide/messages.js';
import { destinationsToCorrect } from './failure-fix';

type Publication = components['schemas']['PublicationResponse'];

export type PublicationDeleteKind = 'delete' | 'remove' | null;

/** The provider permalink of the first destination that delivered, if the row data has one. */
export function publicationProviderUrl(
	publication: Pick<Publication, 'status' | 'renditions'>
): string | undefined {
	if (publication.status !== 'published') return undefined;
	for (const rendition of publication.renditions ?? []) {
		const url = rendition.delivery?.external_url || rendition.external_url;
		if (url) return url;
	}
	return undefined;
}

/** Absolute app URL of a post. `appPath` is the already base-resolved path of the post page. */
export function publicationAppUrl(origin: string, appPath: string): string {
	return new URL(appPath, origin).href;
}

/**
 * Posts that were never delivered can be deleted. A published post only loses its OpenPost
 * record ("remove"); posts on social networks are untouched. Publishing posts and read-only
 * viewers get nothing.
 */
export function publicationDeleteKind(
	publication: Pick<Publication, 'status'>,
	canEdit: boolean
): PublicationDeleteKind {
	if (!canEdit) return null;
	if (['draft', 'scheduled', 'failed'].includes(publication.status)) return 'delete';
	if (publication.status === 'published') return 'remove';
	return null;
}

function publicationOpensReadOnly(publication: Pick<Publication, 'status'>): boolean {
	return ['published', 'publishing', 'failed'].includes(publication.status);
}

export type PublicationMenuOptions = {
	canEdit: boolean;
	/** Row menus lead with Edit or View. The detail page is already that view. */
	onOpen?: () => void;
	onDuplicate: () => void;
	onRepeat: () => void;
	duplicating?: boolean;
	onCopyLink: () => void;
	onDelete: (event: MouseEvent) => void;
	/** Page-specific entries (diagnostics, dismiss) placed after Copy link. */
	extra?: ObjectMenuEntry[];
};

/** One item model for the Posts list row "..." menu, its right-click menu and the detail menu. */
export function publicationMenuEntries(
	publication: Pick<Publication, 'status' | 'renditions'>,
	options: PublicationMenuOptions
): ObjectMenuEntry[] {
	const entries: ObjectMenuEntry[] = [];
	if (options.onOpen) {
		const readOnly = publicationOpensReadOnly(publication) || !options.canEdit;
		entries.push({
			kind: 'item',
			id: 'open',
			label: readOnly ? m.publication_menu_view() : m.common_edit(),
			icon: readOnly ? 'eye' : 'edit',
			run: options.onOpen
		});
	}
	if (options.canEdit) {
		// A copy of a failed post is the way to correct it, and only goes where it was refused.
		const correcting = publication.status === 'failed';
		const stuck = correcting && !destinationsToCorrect(publication).length;
		entries.push({
			kind: 'item',
			id: 'duplicate',
			label: correcting ? m.publication_delivery_edit_retry() : m.publication_menu_duplicate(),
			icon: correcting ? 'edit' : 'copy',
			disabled: options.duplicating || stuck,
			reason: options.duplicating
				? m.publication_menu_duplicating_reason()
				: stuck
					? m.publication_edit_retry_unavailable()
					: undefined,
			run: options.onDuplicate
		});
		if (!['publishing', 'failed'].includes(publication.status)) {
			const hasDestinations = Boolean(publication.renditions?.length);
			entries.push({
				kind: 'item',
				id: 'repeat',
				label: m.repeat_post_action(),
				icon: 'repeat',
				disabled: !hasDestinations,
				reason: hasDestinations ? undefined : m.repeat_post_missing_destinations(),
				run: options.onRepeat
			});
		}
	}
	entries.push({
		kind: 'item',
		id: 'copy-link',
		label: publicationProviderUrl(publication)
			? m.publication_menu_copy_post_link()
			: m.common_copy_link(),
		icon: 'link',
		run: options.onCopyLink
	});
	if (options.extra?.length) entries.push(...options.extra);
	const deleteKind = publicationDeleteKind(publication, options.canEdit);
	if (deleteKind) {
		entries.push(
			{ kind: 'separator', id: 'before-delete' },
			{
				kind: 'item',
				id: 'delete',
				label: deleteKind === 'remove' ? m.common_remove_from_openpost() : m.common_delete(),
				icon: 'delete',
				destructive: true,
				run: options.onDelete
			}
		);
	}
	return entries;
}
