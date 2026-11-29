import { clear, createStore, del, get, set } from 'idb-keyval';
import { z } from 'zod';

// Composer text the server has not confirmed yet, kept on this device so a
// reload, a lost session or a closed tab never loses typing. A record is
// written before each save and removed once that save is confirmed.
const retentionMS = 7 * 24 * 60 * 60 * 1000;

const segmentSchema = z.object({
	key: z.string(),
	content: z.string(),
	mediaIds: z.array(z.string()).default([])
});
const recordSchema = z.object({
	actor: z.string(),
	workspace: z.string(),
	publicationId: z.string(),
	revision: z.number().optional(),
	segments: z.array(segmentSchema).min(1),
	savedAt: z.number()
});
export type UnsavedDraft = z.infer<typeof recordSchema>;
export type UnsavedDraftSegment = z.infer<typeof segmentSchema>;

let store: ReturnType<typeof createStore> | undefined;
function draftStore() {
	return (store ??= createStore('openpost-unsaved-drafts', 'drafts'));
}

function draftKey(actor: string, workspace: string, publicationId: string) {
	return `${actor}:${workspace}:${publicationId || 'new'}`;
}

/** Best effort: private windows and blocked storage simply skip the backup. */
export async function writeUnsavedDraft(draft: Omit<UnsavedDraft, 'savedAt'>): Promise<void> {
	if (!draft.actor || !draft.workspace) return;
	try {
		await set(
			draftKey(draft.actor, draft.workspace, draft.publicationId),
			{ ...draft, savedAt: Date.now() },
			draftStore()
		);
	} catch {
		// The in-memory draft and the server save still apply.
	}
}

export async function readUnsavedDraft(
	actor: string,
	workspace: string,
	publicationId: string
): Promise<UnsavedDraft | null> {
	if (!actor || !workspace) return null;
	const key = draftKey(actor, workspace, publicationId);
	try {
		const parsed = recordSchema.safeParse(await get(key, draftStore()));
		if (!parsed.success || parsed.data.savedAt + retentionMS < Date.now()) {
			await del(key, draftStore());
			return null;
		}
		const record = parsed.data;
		if (record.actor !== actor || record.workspace !== workspace) return null;
		return record;
	} catch {
		return null;
	}
}

export async function removeUnsavedDraft(
	actor: string,
	workspace: string,
	publicationId: string
): Promise<void> {
	if (!actor || !workspace) return;
	try {
		await del(draftKey(actor, workspace, publicationId), draftStore());
	} catch {
		// Nothing to remove when storage is unavailable.
	}
}

/** Signing out removes every unsaved draft kept on this device. */
export async function purgeUnsavedDrafts(): Promise<void> {
	try {
		await clear(draftStore());
	} catch {
		// Storage unavailable: nothing was kept.
	}
}
