import {
	readSessionStorage,
	removeSessionStorage,
	writeSessionStorage
} from '#lib/safe-storage.ts';

// Text pasted while creating a workspace. It waits in this tab, through checkout if there is
// one, until that workspace's composer opens and turns it into the first draft.
const keyFor = (workspaceId: string) => `openpost-first-post:${workspaceId}`;

/** Covers browsers that block storage. Only a full page load, such as checkout, needs the other. */
const waiting = new Map<string, string>();

export function keepFirstPost(workspaceId: string, text: string): void {
	const written = text.trim();
	if (!workspaceId || !written) return;
	waiting.set(workspaceId, written);
	writeSessionStorage(keyFor(workspaceId), written);
}

export function takeFirstPost(workspaceId: string): string {
	if (!workspaceId) return '';
	const text = waiting.get(workspaceId) ?? readSessionStorage(keyFor(workspaceId)) ?? '';
	waiting.delete(workspaceId);
	removeSessionStorage(keyFor(workspaceId));
	return text;
}
