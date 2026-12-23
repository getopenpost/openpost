import { goto } from '$app/navigation';
import { client } from '#lib/api/client.ts';
import type { components } from '#lib/api/types.js';
import { resolveAppPath } from '#lib/app-path.ts';
import { createComposerPublicationClient } from '#lib/composer/publication-client.ts';
import { toUserMessage, UserFacingError } from '#lib/errors.ts';
import { m } from '#lib/paraglide/messages.js';
import {
	captureQueryMutationSession,
	queryMutationSessionIsCurrent
} from '#lib/query/authorization-boundary.ts';
import { ui } from '#lib/stores/ui.svelte.ts';
import { showToast } from '#lib/toast.ts';

type Publication = components['schemas']['PublicationResponse'];

export const openDraft = (id: string) =>
	void goto(resolveAppPath(`/publications/${encodeURIComponent(id)}`));

function refreshLists(workspaceId: string) {
	ui.invalidatePublications(
		{ workspaceId, scopes: ['activity', 'calendar', 'drafts'] },
		{ immediate: true }
	);
}

/**
 * Queues an undated draft for a free time. The server checks the draft and the time together,
 * so a draft that is not ready keeps no date. It opens with the reason instead.
 */
export async function scheduleDraftAt(
	draft: Publication,
	at: string,
	label: string
): Promise<void> {
	const { id, workspace_id: workspaceId } = draft;
	const session = captureQueryMutationSession();
	try {
		const { data, error } = await client.POST('/publications/batch-schedule/confirm', {
			body: {
				workspace_id: workspaceId,
				batch_id: crypto.randomUUID(),
				items: [
					{
						publication_id: id,
						expected_revision: draft.revision,
						scheduled_at: at,
						preserved: false
					}
				]
			}
		});
		if (!queryMutationSessionIsCurrent(session)) return;
		const outcome = data?.[0];
		if (error || !outcome) throw error ?? new UserFacingError(m.calendar_schedule_draft_failed());
		if (outcome.state === 'failed') {
			showToast(outcome.error || m.calendar_schedule_draft_failed(), 'error');
			openDraft(id);
			return;
		}
	} catch (cause) {
		if (queryMutationSessionIsCurrent(session))
			showToast(toUserMessage(cause, m.calendar_schedule_draft_failed()), 'error');
		return;
	} finally {
		refreshLists(workspaceId);
	}
	showToast(m.post_life_scheduled({ time: label }), 'success', {
		actionLabel: m.common_undo(),
		onAction: async () => {
			if (!queryMutationSessionIsCurrent(session)) return;
			try {
				const { data, error } = await client.GET('/publications/{id}', {
					params: { path: { id } }
				});
				if (error || !data) throw error;
				await createComposerPublicationClient(workspaceId).cancel(id, data.revision);
			} catch (cause) {
				showToast(toUserMessage(cause, m.posts_move_failed()), 'error');
			} finally {
				refreshLists(workspaceId);
			}
		}
	});
}
