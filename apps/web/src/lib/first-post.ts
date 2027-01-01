import {
	readSessionStorage,
	removeSessionStorage,
	writeSessionStorage
} from '#lib/safe-storage.ts';

// Text picked outside the composer, such as a line found on the founder's website. It waits in
// this tab until that workspace's composer opens and turns it into a draft.
const keyFor = (workspaceId: string) => `openpost-first-post:${workspaceId}`;

/** Covers browsers that block storage. Only a full page load needs the other. */
const waiting = new Map<string, string>();

export function clearFirstPosts(): void {
	waiting.clear();
}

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
