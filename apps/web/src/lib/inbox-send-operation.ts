import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import {
	readSessionStorage,
	removeSessionStorage,
	writeSessionStorage
} from '#lib/safe-storage.ts';

const MAX_PENDING = 100;

// Store only a digest and receipt identity, never the message text.
const pending = new Map<string, string>();

function rememberPending(key: string, id: string): void {
	if (pending.has(key)) pending.delete(key);
	pending.set(key, id);
	while (pending.size > MAX_PENDING) {
		const oldest = pending.keys().next().value;
		if (oldest === undefined) break;
		pending.delete(oldest);
	}
}

export async function inboxSendOperation(
	actorId: string,
	workspaceId: string,
	conversationId: string,
	body: string
) {
	const digest = bytesToHex(sha256(utf8ToBytes(body)));
	const key = `openpost:inbox-send:${actorId}:${workspaceId}:${conversationId}:${digest}`;
	const id = pending.get(key) ?? readSessionStorage(key) ?? crypto.randomUUID();
	rememberPending(key, id);
	writeSessionStorage(key, id);

	return {
		id,
		complete() {
			if (pending.get(key) === id) pending.delete(key);
			removeSessionStorage(key);
		}
	};
}
