import { openExternal } from '#lib/leave-app.ts';
import type { ObjectMenuEntry } from '#lib/components/object-menu-entries.svelte';
import { writeClipboardText } from '#lib/clipboard.ts';
import { get } from 'svelte/store';
import { auth } from '#lib/stores/auth.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import { errorStatus, toUserMessage } from '#lib/errors.ts';
import { m } from '#lib/paraglide/messages.js';
import { showToast } from '#lib/toast.ts';
import { shortLabel } from './format.ts';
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
		showToast(m.common_copied(), 'success', { description: shortLabel(link) });
	} catch {
		showToast(m.interaction_copy_failed(), 'error', { description: link.short_url });
	}
}

/**
 * One action list for the library row and the link page. Both show a copy
 * button beside the menu, so copying is not repeated here.
 */
export function linkMenuEntries(link: TrackedLink, options: LinkMenuOptions): ObjectMenuEntry[] {
	const { canEdit, busy, onEdit, onQR, onStatus } = options;
	const entries: ObjectMenuEntry[] = [
		{ kind: 'item', id: 'qr', label: m.links_qr(), icon: 'image', run: onQR },
		{
			kind: 'item',
			id: 'open',
			label: m.links_open_destination(),
			icon: 'external-link',
			run: () => openExternal(link.destination)
		}
	];
	if (!canEdit) return entries;
	entries.unshift({ kind: 'item', id: 'edit', label: m.common_edit(), icon: 'edit', run: onEdit });
	const change = (
		id: string,
		icon: 'lock' | 'refresh' | 'archive',
		status: TrackedLinkStatus
	): ObjectMenuEntry => ({
		kind: 'item',
		id,
		label: statusActionLabel(link.status, status),
		icon,
		disabled: busy,
		reason: busy ? m.common_saving() : undefined,
		run: () => onStatus(status)
	});
	entries.push({ kind: 'separator', id: 'status' });
	if (link.status === 'active') entries.push(change('pause', 'lock', 'paused'));
	if (link.status === 'paused') entries.push(change('resume', 'refresh', 'active'));
	if (link.status !== 'paused')
		entries.push(
			link.status === 'archived'
				? change('restore', 'refresh', 'active')
				: change('archive', 'archive', 'archived')
		);
	return entries;
}

function statusActionLabel(previous: TrackedLinkStatus, next: TrackedLinkStatus) {
	if (next === 'paused') return m.video_editor_pause();
	if (next === 'archived') return m.engagement_archive();
	return previous === 'archived' ? m.common_restore() : m.ideate_resume();
}

/** Changes a link's state and offers the way back, because visitors notice at once. */
export async function changeLinkStatus(
	workspaceId: string,
	link: TrackedLink,
	status: TrackedLinkStatus,
	undoable = true
): Promise<TrackedLink | undefined> {
	const identity = auth.captureIdentity();
	const inScope = () =>
		auth.isIdentityCurrent(identity) && workspaceCtx.currentWorkspace?.id === workspaceId;
	try {
		const saved = await updateLink(workspaceId, link.id, linkUpdate(link, { status }));
		if (!inScope()) return saved;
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
						onAction: () => {
							if (inScope()) void changeLinkStatus(workspaceId, saved, link.status, false);
						}
					}
				: undefined
		);
		return saved;
	} catch (error) {
		if (!inScope()) return;
		if (errorStatus(error) === 401 && get(auth).sessionExpired) {
			// The sign-in dialog obscures transient feedback. Offer the rejected
			// action once the same user returns, keeping the original revision.
			const unsubscribe = auth.subscribe((state) => {
				if (state.sessionExpired) return;
				unsubscribe();
				if (!inScope()) return;
				showToast(m.links_unchanged(), 'error', {
					description: shortLabel(link),
					duration: 12000,
					actionLabel: statusActionLabel(link.status, status),
					onAction: () => {
						if (inScope()) void changeLinkStatus(workspaceId, link, status, undoable);
					}
				});
			});
		} else showToast(toUserMessage(error, m.common_save_failed()), 'error');
		return undefined;
	}
}
