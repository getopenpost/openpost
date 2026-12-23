/**
 * Recordings that are not text yet, kept in this browser. Sound is written as it arrives, so a
 * crash, a reload or a failed download costs nothing. A recording goes when its text is saved.
 */
import { hasKeptRecordings, rememberKeptRecordings, VOICE_DATABASE } from './device-data.ts';

export interface KeptRecording {
	id: string;
	/** Actor and Workspace. Nobody else is offered the recording. */
	owner: string;
	mimeType: string;
	startedAt: number;
	seconds: number;
	/** Set once it is written down, until the text is saved. */
	text?: string;
}

export interface RecordingStore {
	add: (recording: KeptRecording) => Promise<void>;
	append: (id: string, chunk: Blob) => Promise<void>;
	update: (id: string, change: Partial<KeptRecording>) => Promise<void>;
	audio: (recording: KeptRecording) => Promise<Blob>;
	/** Recordings nobody is working on, oldest first. */
	waiting: (owner: string) => Promise<KeptRecording[]>;
	remove: (id: string) => Promise<void>;
	/** Marks a recording as in use in this tab, so another tab does not offer it. */
	hold: (id: string) => () => void;
}

const RECORDINGS = 'recordings';
const CHUNKS = 'chunks';
const lockName = (id: string) => `openpost-voice:${id}`;

function done<T>(request: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

function open(): Promise<IDBDatabase> {
	const request = indexedDB.open(VOICE_DATABASE, 1);
	request.onupgradeneeded = () => {
		request.result.createObjectStore(RECORDINGS, { keyPath: 'id' });
		request.result.createObjectStore(CHUNKS, { autoIncrement: true }).createIndex('id', 'id');
	};
	return done(request);
}

async function run<T>(
	mode: IDBTransactionMode,
	work: (recordings: IDBObjectStore, chunks: IDBObjectStore) => Promise<T>
): Promise<T> {
	const database = await open();
	try {
		const transaction = database.transaction([RECORDINGS, CHUNKS], mode);
		const finished = new Promise<void>((resolve, reject) => {
			transaction.oncomplete = () => resolve();
			transaction.onabort = () => reject(transaction.error);
			transaction.onerror = () => reject(transaction.error);
		});
		const [result] = await Promise.all([
			work(transaction.objectStore(RECORDINGS), transaction.objectStore(CHUNKS)),
			finished
		]);
		return result;
	} finally {
		database.close();
	}
}

async function heldElsewhere(): Promise<Set<string>> {
	const locks = await navigator.locks?.query().catch(() => undefined);
	return new Set(locks?.held?.flatMap((lock) => lock.name ?? []));
}

export const recordingStore: RecordingStore = {
	async add(recording) {
		await run('readwrite', (recordings) => done(recordings.put(recording)));
		rememberKeptRecordings(true);
	},
	async append(id, chunk) {
		// Safari cannot keep a Blob here in a private window. Bytes work everywhere.
		const bytes = await chunk.arrayBuffer();
		await run('readwrite', (_, chunks) => done(chunks.add({ id, bytes })));
	},
	async update(id, change) {
		await run('readwrite', async (recordings) => {
			const current: KeptRecording | undefined = await done(recordings.get(id));
			if (current) await done(recordings.put({ ...current, ...change }));
		});
	},
	async audio({ id, mimeType }) {
		const chunks: { bytes: ArrayBuffer }[] = await run('readonly', (_, store) =>
			done(store.index('id').getAll(id))
		);
		return new Blob(
			chunks.map((chunk) => chunk.bytes),
			{ type: mimeType }
		);
	},
	async waiting(owner) {
		if (!hasKeptRecordings()) return [];
		const all: KeptRecording[] = await run('readonly', (recordings) => done(recordings.getAll()));
		if (!all.length) rememberKeptRecordings(false);
		const held = await heldElsewhere();
		return all
			.filter((recording) => recording.owner === owner && !held.has(lockName(recording.id)))
			.toSorted((left, right) => left.startedAt - right.startedAt);
	},
	async remove(id) {
		const left = await run('readwrite', async (recordings, chunks) => {
			await done(recordings.delete(id));
			for (const key of await done(chunks.index('id').getAllKeys(id)))
				await done(chunks.delete(key));
			return done(recordings.count());
		});
		if (!left) rememberKeptRecordings(false);
	},
	hold(id) {
		let release = () => {};
		const held = new Promise<void>((resolve) => (release = resolve));
		void navigator.locks?.request(lockName(id), () => held).catch(() => undefined);
		return release;
	}
};
