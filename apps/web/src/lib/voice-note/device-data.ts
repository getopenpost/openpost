import { browser } from '$app/env';
import { readLocalStorage, removeLocalStorage, writeLocalStorage } from '#lib/safe-storage.ts';

// Kept apart from the recordings, so a page can tell whether any wait, and sign-out can delete
// them, without downloading the recorder.
export const VOICE_DATABASE = 'openpost-voice-notes';
const KEPT = 'openpost:voice-notes';

export function hasKeptRecordings(): boolean {
	return readLocalStorage(KEPT) !== null;
}

export function rememberKeptRecordings(kept: boolean): void {
	if (kept) writeLocalStorage(KEPT, '1');
	else removeLocalStorage(KEPT);
}

export function purgeVoiceRecordings(): void {
	if (!browser || !hasKeptRecordings()) return;
	removeLocalStorage(KEPT);
	indexedDB.deleteDatabase(VOICE_DATABASE);
}
