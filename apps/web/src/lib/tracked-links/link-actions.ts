import type { ObjectMenuEntry } from '#lib/components/object-menu-entries.svelte';
import { writeClipboardText } from '#lib/clipboard.ts';
import { toUserMessage } from '#lib/errors.ts';
import { m } from '#lib/paraglide/messages.js';
import { showToast } from '#lib/toast.ts';
import {
	linkUpdate,
	updateLink,
	type TrackedLink,
	type TrackedLinkStatus
} from '#lib/query/tracked-links.ts';

interface LinkMenuOptions {
	canEdit: boolean;
	busy: boolean;
	onEdit: () => void;
	onQR: () => void;
	onStatus: (status: TrackedLinkStatus) => void;
}

export async function copyShortLink(link: TrackedLink): Promise<void> {
	try {
		await writeClipboardText(link.short_url);
		showToast(m.common_copied(), 'success');
	} catch {
		showToast(m.interaction_copy_failed(), 'error', { description: link.short_url });
	}
}

/** One action list for the library row and the link page. */
export function linkMenuEntries(link: TrackedLink, options: LinkMenuOptions): ObjectMenuEntry[] {
	const { canEdit, busy, onEdit, onQR, onStatus } = options;
	const entries: ObjectMenuEntry[] = [
		{
			kind: 'item',
			id: 'copy',
			label: m.common_copy_link(),
			icon: 'copy',
			run: () => void copyShortLink(link)
		},
		{ kind: 'item', id: 'qr', label: m.links_qr(), icon: 'image', run: onQR },
		{
			kind: 'item',
			id: 'open',
			label: m.links_open_destination(),
			icon: 'external-link',
			run: () => void window.open(link.destination, '_blank', 'noopener,noreferrer')
		}
	];
	if (!canEdit) return entries;
	entries.unshift({ kind: 'item', id: 'edit', label: m.common_edit(), icon: 'edit', run: onEdit });
	const change = (
		id: string,
		label: string,
		icon: 'lock' | 'refresh' | 'archive',
		status: TrackedLinkStatus
	): ObjectMenuEntry => ({
		kind: 'item',
		id,
		label,
		icon,
		disabled: busy,
		reason: busy ? m.common_saving() : undefined,
		run: () => onStatus(status)
	});
	entries.push({ kind: 'separator', id: 'status' });
	if (link.status === 'active')
		entries.push(change('pause', m.video_editor_pause(), 'lock', 'paused'));
	if (link.status === 'paused')
		entries.push(change('resume', m.ideate_resume(), 'refresh', 'active'));
	if (link.status !== 'paused')
		entries.push(
			link.status === 'archived'
				? change('restore', m.common_restore(), 'refresh', 'active')
				: change('archive', m.engagement_archive(), 'archive', 'archived')
		);
	return entries;
}

/** Changes a link's state and offers the way back, because visitors notice at once. */
export async function changeLinkStatus(
	workspaceId: string,
	link: TrackedLink,
	status: TrackedLinkStatus,
	undoable = true
): Promise<TrackedLink | undefined> {
	try {
		const saved = await updateLink(workspaceId, link.id, linkUpdate(link, { status }));
		const message =
			status === 'paused'
				? m.links_paused()
				: status === 'archived'
					? m.links_archived()
					: m.links_resumed();
		showToast(
			message,
			'success',
			undoable
				? {
						actionLabel: m.common_undo(),
						onAction: () => void changeLinkStatus(workspaceId, saved, link.status, false)
					}
				: undefined
		);
		return saved;
	} catch (error) {
		showToast(toUserMessage(error, m.common_save_failed()), 'error');
		return undefined;
	}
}
