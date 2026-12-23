import type { components } from '@openpost/api-contract';
import {
	openPostQueryKeys,
	scratchpadKey,
	workspaceAccountsQueryOptions,
	workspaceSocialSetsQueryOptions,
	type ScratchpadItem
} from '@openpost/query-catalog';
import { queryAPI } from '#lib/query/api.ts';
import { client } from '#lib/api/client.ts';
import { apiProblem } from '#lib/errors.ts';
import { notesQuery } from '#lib/query/scratchpad.ts';
import { uploadMediaFile } from '#lib/media-upload-client.ts';
import { splitCapture } from './plan.ts';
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
type DayChange = components['schemas']['ScratchpadPlanChange'];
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
		throw apiProblem(result);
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
/** The note as it is saved right now, past anything this tab still remembers. */
export async function savedNote(workspaceId: string, id: string) {
	const notes = await queryClient.fetchQuery({ ...notesQuery(workspaceId), staleTime: 0 });
	const note = notes.find((candidate) => candidate.id === id);
	if (!note) throw new Error(m.scratchpad_failed());
	return note;
}
export function referenceSaver() {
	return createReferenceSaver(saveNote, async (workspaceId, id) => {
		const notes = await queryClient.fetchQuery({ ...notesQuery(workspaceId), staleTime: 0 });
		return notes.some((note) => note.id === id);
	});
}
/** Saves a thought as it was typed: a link becomes the source, files become its pictures. */
export async function captureNote(workspaceId: string, text: string, files: readonly File[] = []) {
	const media: string[] = [];
	for (const file of files)
		media.push((await uploadMediaFile({ workspaceId, file, source: 'upload' })).id);
	return saveNote({ workspace_id: workspaceId, ...splitCapture(text), media_ids: media });
}
/**
 * Creates a draft post from a note's own words and pictures, then links the two. The caller
 * keeps `key` for one attempt at the same content, so a lost response cannot make a second post.
 */
export async function createDraft(item: ScratchpadItem, accountIds: string[], key: string) {
	const { id, workspace_id, revision } = item;
	const post = await change(
		workspace_id,
		() =>
			client.POST('/publications', {
				params: { header: { 'Idempotency-Key': key } },
				body: {
					workspace_id,
					title: '',
					content_profile: 'short_text',
					source_text: item.draft_text,
					social_account_ids: accountIds,
					media: (item.media_ids ?? []).map((media_id) => ({ media_id }))
				}
			}),
		true
	);
	if (!post) throw new Error(m.scratchpad_failed());
	let linked = true;
	try {
		await linkDraft(workspace_id, post.id, { item_id: id, expected_revision: revision });
	} catch {
		linked = false;
	}
	return { id: post.id, linked };
}
/** Starts a post from a note on the default Social Set. The composer takes it from there. */
export async function startPost(note: ScratchpadItem, key: string) {
	const { workspace_id } = note;
	const [sets, accounts] = await Promise.all([
		queryClient.fetchQuery(workspaceSocialSetsQueryOptions(queryAPI, workspace_id)),
		queryClient.fetchQuery(workspaceAccountsQueryOptions(queryAPI, workspace_id))
	]);
	const usable = new Set(
		accounts
			.filter((account) => account.is_active && account.platform !== 'whatsapp')
			.map((account) => account.id)
	);
	const members = sets.find((set) => set.is_default)?.accounts ?? [];
	return createDraft(
		{ ...note, draft_text: note.draft_text || note.text },
		members.map((member) => member.social_account_id).filter((id) => usable.has(id)),
		key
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
	origin: { item_id: string; expected_revision: number }
) {
	return change(
		workspace_id,
		() =>
			client.POST('/scratchpad/drafts/{id}', {
				params: { path: { id } },
				body: { workspace_id, planned_date: '', require_unlinked: false, ...origin }
			}),
		true
	);
}
