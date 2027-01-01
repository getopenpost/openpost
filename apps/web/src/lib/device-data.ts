import storage from './sign-out-storage.generated.json';
import {
	readLocalStorage,
	readSessionStorage,
	writeLocalStorage,
	writeSessionStorage
} from './safe-storage';
import { clearFirstPosts } from './first-post';

const OWNER = 'openpost:device-owner';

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

function clearDatabase(name: string, store?: string) {
	try {
		const request = indexedDB.open(name);
		// Never leave an empty version 1 database in place of a feature's schema.
		request.onupgradeneeded = () => request.transaction?.abort();
		request.onerror = (event) => event.preventDefault();
		request.onsuccess = () => {
			const db = request.result;
			for (const key of store ? [store] : Array.from(db.objectStoreNames)) {
				try {
					db.transaction(key, 'readwrite').objectStore(key).clear();
				} catch {
					// An older schema may not have this store.
				}
			}
			db.close();
		};
	} catch {
		// IndexedDB may be unavailable.
	}
}

function clearDeviceData(tabOnly: boolean) {
	clearFirstPosts();
	clearKeys('sessionStorage');
	if (tabOnly) return;
	clearKeys('localStorage');
	for (const name of storage.databases) clearDatabase(name);
	for (const { database, store } of storage.stores) clearDatabase(database, store);
	void clearCaches().catch(() => undefined);
	void clearFolders().catch(() => undefined);
	if (storage.cloudRenderAhead) {
		void import('./video-editor/export/render-ahead/piece-store')
			.then(({ purgeCloudRenderAheadData }) => purgeCloudRenderAheadData())
			.catch(() => undefined);
	}
}

async function clearCaches() {
	const { exact, prefix } = storage.caches;
	const names = [...exact];
	if (prefix.length) {
		for (const name of await caches.keys()) {
			if (prefix.some((start) => name.startsWith(start))) names.push(name);
		}
	}
	await Promise.allSettled(names.map((name) => caches.delete(name)));
}

async function clearFolders() {
	const root = await navigator.storage.getDirectory();
	await Promise.allSettled(
		storage.directories.map((name) => root.removeEntry(name, { recursive: true }))
	);
}

/** Session expiry leaves both owners in place. A fresh tab has no private data of its own. */
export function settleDeviceOwner(userID: string | null, previous: string | null) {
	const owner = readLocalStorage(OWNER);
	const tab = readSessionStorage(OWNER);
	const deviceOwner = owner ?? previous ?? tab;
	if (!userID || (deviceOwner && deviceOwner !== userID)) {
		clearDeviceData(false);
	} else if (tab && tab !== userID) {
		clearDeviceData(true);
	}
	if (userID) {
		writeLocalStorage(OWNER, userID);
		writeSessionStorage(OWNER, userID);
	}
}

/** Another tab already cleared shared storage. Only this tab can clear its session storage. */
export function watchDeviceOwner(onChange: () => void) {
	window.addEventListener('storage', (event) => {
		if (event.key !== OWNER || event.storageArea !== window.localStorage) return;
		const tab = readSessionStorage(OWNER);
		if (!tab || tab === readLocalStorage(OWNER)) return;
		clearDeviceData(true);
		onChange();
	});
}
