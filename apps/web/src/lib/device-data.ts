import storage from './sign-out-storage.generated.json';
import {
	readLocalStorage,
	readSessionStorage,
	removeLocalStorage,
	writeLocalStorage,
	writeSessionStorage
} from './safe-storage';
import { clearFirstPosts } from './first-post';
import { feedbackDiagnostics } from './feedback-diagnostics';

export class DeviceCleanupError extends Error {}

const OWNER = 'openpost:device-owner';
const CLEANING = 'openpost:device-cleaning';

function clearKeys(area: 'localStorage' | 'sessionStorage') {
	try {
		const target = window[area];
		const { exact, prefix } = storage[area];
		for (const key of exact) target.removeItem(key);
		// Storage can reorder its remaining keys on every deletion.
		for (const key of Object.keys(target)) {
			if (prefix.some((start) => key.startsWith(start))) target.removeItem(key);
		}
	} catch {
		// Browser policy can block either storage area independently.
	}
}

function clearTab() {
	clearFirstPosts();
	feedbackDiagnostics.reset();
	clearKeys('sessionStorage');
}

async function clearDatabase(name: string, switching: boolean, store?: string) {
	if (!globalThis.indexedDB) return;
	await new Promise<void>((resolve, reject) => {
		const request = indexedDB.open(name);
		// Never leave an empty version 1 database in place of a feature's schema.
		request.onupgradeneeded = () => {
			request.transaction?.abort();
			resolve();
		};
		request.onerror = (event) => {
			event.preventDefault();
			reject(request.error);
		};
		request.onsuccess = () => {
			const db = request.result;
			try {
				const keys = store
					? [store].filter((key) => db.objectStoreNames.contains(key))
					: Array.from(db.objectStoreNames);
				if (!keys.length) return resolve();
				const tx = db.transaction(keys, 'readwrite');
				tx.oncomplete = () => resolve();
				tx.onabort = () => reject(tx.error);
				for (const key of keys) {
					const target = tx.objectStore(key);
					if (switching && name === 'openpost-tool-drafts' && key === 'drafts') {
						// A new transfer may have arrived after the previous session expired.
						const rows = target.openCursor();
						rows.onsuccess = () => {
							const row = rows.result;
							if (!row) return;
							if (!row.value?.draft || row.value.actor) row.delete();
							row.continue();
						};
					} else target.clear();
				}
			} catch (error) {
				reject(error);
			} finally {
				db.close();
			}
		};
	});
}

async function clearFolder(name: string) {
	if (!navigator.storage?.getDirectory) return;
	try {
		if (name === 'openpost-render-ahead-v1') {
			const { purgeCloudRenderAheadData } =
				await import('./video-editor/export/render-ahead/piece-store');
			return await purgeCloudRenderAheadData();
		}
		const root = await navigator.storage.getDirectory();
		await root.removeEntry(name, { recursive: true });
	} catch (error) {
		if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error;
	}
}

// Only the generated inventory can name deletion targets. A stored checkpoint
// selects unfinished steps, never arbitrary database names or file paths.
function cleanupSteps(switching: boolean) {
	const steps = new Map<string, () => Promise<void>>();
	for (const name of storage.databases)
		steps.set('db:' + name, () => clearDatabase(name, switching));
	for (const { database, store } of storage.stores)
		steps.set('store:' + database + '/' + store, () => clearDatabase(database, switching, store));
	for (const name of storage.caches)
		steps.set('cache:' + name, async () => {
			await globalThis.caches?.delete(name);
		});
	for (const name of storage.directories) steps.set('folder:' + name, () => clearFolder(name));
	return steps;
}

function startCleanup(switching: boolean) {
	// Persist before clearing the owner, so even a page close can be recovered.
	const checkpoint = JSON.stringify({ switching, remaining: [...cleanupSteps(switching).keys()] });
	writeLocalStorage(CLEANING, checkpoint);
	clearTab();
	clearKeys('localStorage');
	// A full storage area may only have room after clearing the old keys.
	if (!readLocalStorage(CLEANING)) writeLocalStorage(CLEANING, checkpoint);
	return resumeCleanup(checkpoint);
}

function resumeCleanup(fallback?: string) {
	const checkpoint = readLocalStorage(CLEANING) ?? fallback;
	if (!checkpoint) return;
	const run = async () => {
		if (!fallback && !readLocalStorage(CLEANING)) return;
		let saved = readLocalStorage(CLEANING) ?? checkpoint;
		let switching = true;
		let remaining: string[] | undefined;
		try {
			const parsed = JSON.parse(saved);
			switching = parsed.switching !== false;
			if (Array.isArray(parsed.remaining)) remaining = parsed.remaining;
		} catch {
			// A damaged checkpoint must not prevent a fresh sweep.
		}
		const pending = cleanupSteps(switching);
		for (const id of pending.keys()) if (remaining && !remaining.includes(id)) pending.delete(id);
		const commit = () => {
			// A later explicit sign-out supersedes an account switch.
			if (readLocalStorage(CLEANING) !== saved) return;
			saved = JSON.stringify({ switching, remaining: [...pending.keys()] });
			if (pending.size) writeLocalStorage(CLEANING, saved);
			else removeLocalStorage(CLEANING);
		};
		if (!pending.size) commit();
		await Promise.allSettled(
			[...pending].map(async ([id, task]) => {
				await task();
				pending.delete(id);
				commit();
			})
		);
		if (pending.size || readLocalStorage(CLEANING))
			throw new DeviceCleanupError('Device cleanup is incomplete');
	};
	return navigator.locks ? navigator.locks.request(CLEANING, run) : run();
}

async function claimGuestWork(owner: string) {
	const library = async () => {
		if (!globalThis.indexedDB) return;
		if (
			indexedDB.databases &&
			!(await indexedDB.databases()).some((db) => db.name === 'openpost-video-library')
		)
			return;
		const { claimGuestLibrary } = await import('./video-editor/library/repository');
		await claimGuestLibrary(owner);
	};
	const recordings = async () => {
		if (!navigator.storage?.getDirectory) return;
		const root = await navigator.storage.getDirectory();
		const dir = await root.getDirectoryHandle('recorder-scratch');
		const { claimGuestRecordings } = await import('./video-editor/recorder/recorder-scratch');
		await claimGuestRecordings(dir, owner);
	};
	// Unavailable storage can be retried on opening the recorder or library.
	await Promise.allSettled([library(), recordings()]);
}

export function signOutDevice() {
	void startCleanup(false)?.catch(() => undefined);
}

/** Keep an expired session's edits until a different account actually signs in. */
export function prepareDeviceOwner(userID: string, previous: string | null) {
	const owner = readLocalStorage(OWNER);
	const tab = readSessionStorage(OWNER);
	const deviceOwner = owner ?? previous ?? tab;
	if (tab && tab !== userID) clearTab();
	if (deviceOwner && deviceOwner !== userID && !readLocalStorage(CLEANING)) {
		return startCleanup(true)?.then(() => claimGuestWork(userID));
	}
	const cleanup = resumeCleanup();
	if (cleanup) return cleanup.then(() => claimGuestWork(userID));
	if (!previous) return claimGuestWork(userID);
}

export function rememberDeviceOwner(userID: string) {
	writeLocalStorage(OWNER, userID);
	writeSessionStorage(OWNER, userID);
}

/** Another tab already cleared shared storage. Only this tab can clear its session storage. */
export function watchDeviceOwner(onChange: () => void) {
	void resumeCleanup()?.catch(() => undefined);
	window.addEventListener('storage', (event) => {
		if (event.key !== OWNER || event.storageArea !== window.localStorage) return;
		const tab = readSessionStorage(OWNER);
		if (!tab || tab === readLocalStorage(OWNER)) return;
		clearTab();
		onChange();
	});
}
