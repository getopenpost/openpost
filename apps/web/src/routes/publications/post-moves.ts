import type { InfiniteData } from '@tanstack/svelte-query';
import { openPostQueryKeys, type QueryPageResult } from '@openpost/query-catalog';
import { planDraft } from '#lib/calendar/plan-draft.ts';
import { client } from '#lib/api/client.ts';
import { createComposerPublicationClient } from '#lib/composer/publication-client.ts';
import { toUserMessage } from '#lib/errors.ts';
import { m } from '#lib/paraglide/messages.js';
import {
	captureQueryMutationSession,
	queryMutationSessionIsCurrent
} from '#lib/query/authorization-boundary.ts';
import { queryClient } from '#lib/query/client.ts';
import { ui } from '#lib/stores/ui.svelte.ts';
import { showToast } from '#lib/toast.ts';
import type { Publication } from './post-item.ts';

type Pages = InfiniteData<QueryPageResult<Publication>>;

/** Changes every loaded Posts list at once and returns how to put them back. */
async function editLists(
	workspaceId: string,
	id: string,
	edit: (publication: Publication) => Publication | null
): Promise<() => void> {
	const queryKey = openPostQueryKeys.publications.activityRoot(workspaceId);
	await queryClient.cancelQueries({ queryKey });
	const before = queryClient.getQueriesData<Pages>({ queryKey });
	const undo: Array<() => void> = [];
	for (const [key, data] of before) {
		if (!data || !('pages' in data)) continue;
		if (!data.pages.some((page) => page.items.some((item) => item.id === id))) continue;
		const optimistic = queryClient.setQueryData<Pages>(key, {
			...data,
			pages: data.pages.map((page) => ({
				...page,
				items: page.items.flatMap((item) => (item.id === id ? (edit(item) ?? []) : item))
			}))
		});
		undo.push(() => {
			// A refetch, a second move or sign-out may already have superseded this write.
			if (queryClient.getQueryData(key) === optimistic) queryClient.setQueryData(key, data);
		});
	}
	return () => {
		for (const restore of undo) restore();
	};
}

function refreshLists(workspaceId: string) {
	ui.invalidatePublications(
		{ workspaceId, scopes: ['activity', 'calendar', 'drafts'] },
		{ immediate: true }
	);
}

async function moveTo(publication: Publication, scheduledAt: string, timeZone: string) {
	const restore = await editLists(publication.workspace_id, publication.id, (item) => ({
		...item,
		scheduled_at: scheduledAt
	}));
	try {
		return await planDraft(
			{
				id: publication.id,
				workspaceId: publication.workspace_id,
				revision: publication.revision,
				title: publication.title,
				scheduledAt: publication.scheduled_at ?? ''
			},
			scheduledAt,
			timeZone
		);
	} catch (cause) {
		restore();
		throw cause;
	} finally {
		refreshLists(publication.workspace_id);
	}
}

/** Moves a scheduled post at once. Undo puts it back while its old time is still ahead. */
export async function reschedulePost(
	publication: Publication,
	scheduledAt: string,
	timeZone: string,
	message: string,
	onError: (problem: string) => void = (problem) => showToast(problem, 'error')
): Promise<void> {
	const session = captureQueryMutationSession();
	const previous = publication.scheduled_at ?? '';
	try {
		const moved = await moveTo(publication, scheduledAt, timeZone);
		if (!moved) return;
		const canUndo = Date.parse(previous) > Date.now();
		showToast(message, 'success', {
			actionLabel: canUndo ? m.common_undo() : undefined,
			onAction: () => {
				if (!queryMutationSessionIsCurrent(session)) return;
				moveTo(moved, previous, timeZone).catch((cause) =>
					showToast(toUserMessage(cause, m.calendar_reschedule_failed()), 'error')
				);
			}
		});
	} catch (cause) {
		onError(toUserMessage(cause, m.calendar_reschedule_failed()));
	}
}

/** Takes a post out of the queue and keeps it as a draft. Undo schedules it again. */
export async function movePostToDrafts(publication: Publication, timeZone: string): Promise<void> {
	const { id, workspace_id: workspaceId, scheduled_at: previous = '' } = publication;
	const session = captureQueryMutationSession();
	const posts = createComposerPublicationClient(workspaceId);
	const restore = await editLists(workspaceId, id, () => null);
	let revision: number;
	try {
		revision = (await posts.cancel(id, publication.revision)).revision ?? publication.revision;
	} catch (cause) {
		restore();
		showToast(toUserMessage(cause, m.posts_move_failed()), 'error');
		return;
	} finally {
		refreshLists(workspaceId);
	}
	showToast(m.posts_moved_to_drafts(), 'success', {
		actionLabel: Date.parse(previous) > Date.now() ? m.common_undo() : undefined,
		onAction: async () => {
			if (!queryMutationSessionIsCurrent(session)) return;
			try {
				const dated = await planDraft(
					{ id, workspaceId, revision, title: publication.title, scheduledAt: '' },
					previous,
					timeZone
				);
				if (dated) await posts.schedule(id, dated.revision);
			} catch (cause) {
				showToast(toUserMessage(cause, m.posts_undo_failed()), 'error');
			} finally {
				refreshLists(workspaceId);
			}
		}
	});
}

/** Hides a failure from the list. The post and its history stay. */
export async function dismissFailure(publication: Publication): Promise<void> {
	const { id, workspace_id: workspaceId } = publication;
	const session = captureQueryMutationSession();
	const params = { path: { id } };
	const restore = await editLists(workspaceId, id, () => null);
	const failed = (cause: unknown) =>
		showToast(toUserMessage(cause, m.activity_dismiss_failed_error()), 'error');
	try {
		const { error } = await client.POST('/publications/{id}/failure-dismissal', { params });
		if (error) throw error;
	} catch (cause) {
		restore();
		return void failed(cause);
	} finally {
		refreshLists(workspaceId);
	}
	showToast(m.activity_dismissed_failed(), 'success', {
		actionLabel: m.common_undo(),
		onAction: async () => {
			if (!queryMutationSessionIsCurrent(session)) return;
			try {
				const { error } = await client.DELETE('/publications/{id}/failure-dismissal', { params });
				if (error) throw error;
			} catch (cause) {
				failed(cause);
			} finally {
				refreshLists(workspaceId);
			}
		}
	});
}
