import type { LibraryEntry } from './types';
const DATABASE = 'openpost-video-library';
const STORE = 'entries';

async function database(): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const request = indexedDB.open(DATABASE, 1);
		request.onupgradeneeded = () => {
			request.result.createObjectStore(STORE, { keyPath: 'id' }).createIndex('scope', 'scope');
		};
		request.onerror = () => reject(request.error);
		request.onsuccess = () => resolve(request.result);
		request.onblocked = () => reject(new Error('Close other editor tabs and try again.'));
	});
}

async function transact<T>(
	mode: IDBTransactionMode,
	operation: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
	const db = await database();
	try {
		return await new Promise<T>((resolve, reject) => {
			const tx = db.transaction(STORE, mode);
			const request = operation(tx.objectStore(STORE));
			tx.oncomplete = () => resolve(request.result);
			tx.onerror = () => reject(tx.error ?? request.error);
			tx.onabort = () => reject(tx.error ?? new Error('Library save was interrupted.'));
		});
	} finally {
		db.close();
	}
}

// Array keys share the existing store without colliding with pre-account string keys.
// Keep the original ID in the recipe because the server uses it for favorites.
function stored(entry: LibraryEntry, owner: string) {
	return { ...entry, owner, id: [owner, entry.id], scope: [owner, entry.scope] };
}

type StoredEntry = ReturnType<typeof stored>;

function unpack(entry: StoredEntry): LibraryEntry {
	return { ...entry, id: entry.id[1], scope: entry.scope[1] };
}

export async function listLibraryEntries(scope: string, owner: string): Promise<LibraryEntry[]> {
	// Claim old items in the same transaction that reads them. Two tabs cannot both claim one.
	const claimed: StoredEntry[] = [];
	const rows: StoredEntry[] = await transact('readwrite', (store) => {
		const index = store.index('scope');
		const legacy: IDBRequest<LibraryEntry[]> = index.getAll(scope);
		const result: IDBRequest<StoredEntry[]> = index.getAll([owner, scope]);
		legacy.onsuccess = () => {
			if (!owner) return;
			for (const entry of legacy.result) {
				const row = stored(entry, owner);
				store.add(row);
				claimed.push(row);
				store.delete(entry.id);
			}
		};
		return result;
	});
	return [...rows, ...claimed].map(unpack);
}

export async function putLibraryEntry(entry: LibraryEntry, owner: string): Promise<void> {
	await transact('readwrite', (store) => store.put(stored(entry, owner)));
}
export async function deleteLibraryEntry(id: string, owner: string): Promise<void> {
	await transact('readwrite', (store) => store.delete([owner, id]));
}

export async function patchLibraryEntry(
	id: string,
	owner: string,
	patch: Partial<
		Pick<
			LibraryEntry,
			'favorite' | 'favoriteOwnerID' | 'name' | 'collection' | 'position' | 'lastUsed'
		>
	>
): Promise<LibraryEntry | undefined> {
	const db = await database();
	try {
		return await new Promise((resolve, reject) => {
			const tx = db.transaction(STORE, 'readwrite');
			const store = tx.objectStore(STORE);
			const request: IDBRequest<StoredEntry | undefined> = store.get([owner, id]);
			let next: LibraryEntry | undefined;
			request.onsuccess = () => {
				if (!request.result) return;
				next = { ...unpack(request.result), ...patch };
				store.put(stored(next, owner));
			};
			tx.oncomplete = () => resolve(next);
			tx.onerror = () => reject(tx.error ?? request.error);
			tx.onabort = () => reject(tx.error ?? new Error('Library save was interrupted.'));
		});
	} finally {
		db.close();
	}
}
