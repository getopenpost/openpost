import type { components } from '@openpost/api-contract';
import { openPostQueryKeys, scratchpadKey, type ScratchpadItem } from '@openpost/query-catalog';
import { client } from '#lib/api/client.ts';
import { notesQuery } from '#lib/query/scratchpad.ts';
import { createReferenceSaver } from './save-reference.ts';
import { m } from '#lib/paraglide/messages.js';
import { queryClient } from '#lib/query/client.ts';
import {
	captureQueryMutationSession,
	settleQueryMutationSession
} from '#lib/query/authorization-boundary.ts';
import { reconcileQueryMutation } from '#lib/query/mutation-reconciliation.ts';
import { ui } from '#lib/stores/ui.svelte.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';

export type Input = components['schemas']['ScratchpadInput'];
export type DayChange = components['schemas']['ScratchpadPlanChange'];
export function editInput(item: ScratchpadItem): Input {
	const {
		workspace_id,
		text,
		draft_text,
		source_author,
		source_excerpt,
		source_url,
		media_ids,
		planned_date,
		voice_profile_id,
		reference_ids
	} = item;
	return {
		workspace_id,
		text,
		draft_text,
		source_author,
		source_excerpt,
		source_url,
		media_ids: media_ids ?? [],
		planned_date,
		voice_profile_id,
		reference_ids: reference_ids ?? [],
		expected_revision: item.revision
	};
}

async function change<T>(
	workspaceId: string,
	request: () => Promise<{ response: Response; data?: T; error?: unknown }>,
	post = false
) {
	const session = captureQueryMutationSession();
	const result = await request();
	if (
		!settleQueryMutationSession(session, result.response) ||
		workspaceCtx.currentWorkspace?.id !== workspaceId
	)
		throw new DOMException('Workspace changed', 'AbortError');
	if (result.error || !result.response.ok) {
		if (result.response.status === 409)
			await queryClient.invalidateQueries({ queryKey: scratchpadKey(workspaceId) });
		throw result.error ?? new Error(m.scratchpad_failed());
	}
	const invalidate = [
		{ queryKey: scratchpadKey(workspaceId) },
		...(post ? [{ queryKey: openPostQueryKeys.publications.list(workspaceId) }] : [])
	];
	const current = await reconcileQueryMutation(queryClient, session, {
		cancel: invalidate,
		invalidate
	});
	if (!current || workspaceCtx.currentWorkspace?.id !== workspaceId)
		throw new DOMException('Workspace changed', 'AbortError');
	if (post) ui.invalidatePublications();
	return result.data;
}
export async function saveNote(body: Input, id?: string) {
	const item = await change(body.workspace_id, () =>
		id
			? client.PUT('/scratchpad/{id}', { params: { path: { id } }, body })
			: client.POST('/scratchpad', { body })
	);
	if (!item) throw new Error(m.scratchpad_failed());
	return item;
}
export function referenceSaver() {
	return createReferenceSaver(saveNote, async (workspaceId, id) => {
		const notes = await queryClient.fetchQuery({ ...notesQuery(workspaceId), staleTime: 0 });
		return notes.some((note) => note.id === id);
	});
}
export async function postDraft(item: ScratchpadItem) {
	const { id, workspace_id, revision } = item;
	return change(
		workspace_id,
		() =>
			client.POST('/scratchpad/{id}/draft', {
				params: { path: { id } },
				body: { workspace_id, expected_revision: revision }
			}),
		true
	);
}
export function removeNote(item: ScratchpadItem) {
	const { id, workspace_id, revision } = item;
	return change(workspace_id, () =>
		client.DELETE('/scratchpad/{id}', {
			params: { path: { id }, query: { workspace_id, expected_revision: revision } }
		})
	);
}
export async function moveNotes(workspace_id: string, items: DayChange[]) {
	const page = await change(workspace_id, () =>
		client.PUT('/scratchpad/plan', { body: { workspace_id, items } })
	);
	return page?.items ?? [];
}
export function linkDraft(
	workspace_id: string,
	id: string,
	planned_date: string,
	origin?: { item_id: string; expected_revision: number }
) {
	return change(
		workspace_id,
		() =>
			client.POST('/scratchpad/drafts/{id}', {
				params: { path: { id } },
				body: { workspace_id, planned_date, require_unlinked: !origin, ...origin }
			}),
		Boolean(origin)
	);
}
