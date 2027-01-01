import { browser } from '$app/env';
import { captureQueryAuthorizationIdentity } from '#lib/query/authorization-boundary.ts';
import type { ImageEditorDocument } from './types';
import { migrateImageEditorDocument, type ImageEditorDocumentInput } from './document';
import { imageEditorStoreRequest, IMAGE_EDITOR_RECOVERY_STORE } from './local-persistence';

interface LocalImageEditorRecovery {
	design_id: string;
	workspace_id: string;
	revision: number;
	document: ImageEditorDocument;
	updated_at: string;
	expires_at: string;
}

type LocalRecoveryField =
	| string
	| number
	| boolean
	| null
	| LocalRecoveryField[]
	| { [key: string]: LocalRecoveryField }
	| undefined;

interface LocalImageEditorRecoveryInput {
	design_id?: LocalRecoveryField;
	workspace_id?: LocalRecoveryField;
	revision?: LocalRecoveryField;
	document?: LocalRecoveryField;
	updated_at?: LocalRecoveryField;
	expires_at?: LocalRecoveryField;
}

function recoveryString(value: LocalRecoveryField): string | undefined {
	return String(value) === value ? String(value) : undefined;
}

export function parseLocalImageEditorRecovery(value: unknown): LocalImageEditorRecovery | null {
	if (!value || Object(value) !== value || Array.isArray(value)) return null;
	// SAFETY: The checks above establish the record boundary; all members are validated below.
	const input = value as LocalImageEditorRecoveryInput;
	const designID = recoveryString(input.design_id);
	const workspaceID = recoveryString(input.workspace_id);
	const updatedAt = recoveryString(input.updated_at);
	const expiresAt = recoveryString(input.expires_at);
	if (
		!designID ||
		!workspaceID ||
		!Number.isFinite(input.revision) ||
		!updatedAt ||
		!expiresAt ||
		!Number.isFinite(Date.parse(updatedAt)) ||
		!Number.isFinite(Date.parse(expiresAt)) ||
		!input.document ||
		Object(input.document) !== input.document ||
		Array.isArray(input.document)
	) {
		return null;
	}
	// SAFETY: The document is a non-array object; the migration validates its complete schema.
	const migration = migrateImageEditorDocument(input.document as ImageEditorDocumentInput);
	if (!migration.document || migration.readOnly) return null;
	return {
		design_id: designID,
		workspace_id: workspaceID,
		revision: Number(input.revision),
		document: migration.document,
		updated_at: updatedAt,
		expires_at: expiresAt
	};
}

// The existing store uses design_id as its inline key. New keys include the owner.
function recoveryKey(designID: string) {
	const owner = captureQueryAuthorizationIdentity()?.userID;
	return owner ? [owner, designID] : null;
}

export async function storeLocalImageEditorRecovery(
	recovery: Omit<LocalImageEditorRecovery, 'updated_at' | 'expires_at'>
): Promise<void> {
	if (!browser) return;
	const key = recoveryKey(recovery.design_id);
	if (!key) return;
	const now = new Date();
	const record: LocalImageEditorRecovery = {
		...recovery,
		updated_at: now.toISOString(),
		expires_at: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString()
	};
	await imageEditorStoreRequest(IMAGE_EDITOR_RECOVERY_STORE, 'readwrite', (store) => {
		store.delete(recovery.design_id);
		return store.put({ design_id: key, recovery: record });
	});
}

export async function loadLocalImageEditorRecovery(
	designID: string
): Promise<LocalImageEditorRecovery | null> {
	if (!browser) return null;
	const key = recoveryKey(designID);
	if (!key) return null;
	// Read and move the old row in one transaction. Two tabs cannot both claim it.
	let legacy: LocalImageEditorRecovery | null = null;
	const storedValue = await imageEditorStoreRequest(
		IMAGE_EDITOR_RECOVERY_STORE,
		'readwrite',
		(store) => {
			const current = store.get(key);
			current.onsuccess = () => {
				if (current.result) return;
				const prior = store.get(designID);
				prior.onsuccess = () => {
					legacy = parseLocalImageEditorRecovery(prior.result);
					if (legacy?.design_id !== designID) return;
					store.add({ design_id: key, recovery: legacy });
					store.delete(designID);
				};
			};
			return current;
		}
	);
	const record = parseLocalImageEditorRecovery(storedValue?.recovery) ?? legacy;
	if (record?.design_id !== designID || captureQueryAuthorizationIdentity()?.userID !== key[0])
		return null;
	if (Date.parse(record.expires_at) < Date.now()) {
		await clearLocalImageEditorRecovery(designID);
		return null;
	}
	return record;
}

export async function clearLocalImageEditorRecovery(designID: string): Promise<void> {
	if (!browser) return;
	const key = recoveryKey(designID);
	if (!key) return;
	await imageEditorStoreRequest(IMAGE_EDITOR_RECOVERY_STORE, 'readwrite', (store) => {
		store.delete(designID);
		return store.delete(key);
	});
}
