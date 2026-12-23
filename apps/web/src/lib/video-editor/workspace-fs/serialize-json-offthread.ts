/**
 * Offloads JSON serialization and UTF-8 encoding of large project documents
 * onto a dedicated worker so autosave does not block the page thread.
 */

import type { Project } from '../project/types';

interface WorkerReply {
	id: number;
	buffer?: ArrayBuffer;
	error?: string;
}

interface PendingJob {
	resolve: (bytes: Uint8Array<ArrayBuffer>) => void;
	reject: (error: Error) => void;
}

/** A worker that never answers, for example when its script does not load, must not hold a save. */
const WORKER_TIMEOUT_MS = 5000;

const textEncoder = new TextEncoder();
let serializerWorker: Worker | null = null;
let workerUnavailable = false;
let nextRequestId = 0;
const pending = new Map<number, PendingJob>();

function getWorker(): Worker | null {
	if (workerUnavailable || typeof Worker === 'undefined') return null;
	if (serializerWorker) return serializerWorker;
	try {
		const worker = new Worker(new URL('./json-serializer.worker.ts', import.meta.url), {
			type: 'module'
		});
		worker.onmessage = (event: MessageEvent<WorkerReply>) => {
			const job = pending.get(event.data.id);
			if (!job) return;
			pending.delete(event.data.id);
			if (event.data.buffer) {
				job.resolve(new Uint8Array(event.data.buffer));
			} else {
				job.reject(new Error(event.data.error ?? 'JSON serialization worker failed'));
			}
		};
		worker.onerror = () => abandonWorker('JSON serialization worker crashed');
		worker.onmessageerror = () => abandonWorker('JSON serialization worker reply was unreadable');
		serializerWorker = worker;
		return worker;
	} catch {
		workerUnavailable = true;
		return null;
	}
}

function abandonWorker(reason: string): void {
	workerUnavailable = true;
	serializerWorker?.terminate();
	serializerWorker = null;
	for (const job of pending.values()) job.reject(new Error(reason));
	pending.clear();
}

export async function serializeJsonOffthread(data: Project): Promise<Uint8Array<ArrayBuffer>> {
	const worker = getWorker();
	if (!worker) {
		return textEncoder.encode(JSON.stringify(data, null, '\t'));
	}
	const id = ++nextRequestId;
	const timeout = setTimeout(
		() => abandonWorker('JSON serialization worker timed out'),
		WORKER_TIMEOUT_MS
	);
	try {
		return await new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
			pending.set(id, { resolve, reject });
			worker.postMessage({ id, data });
		});
	} catch {
		return textEncoder.encode(JSON.stringify(data, null, '\t'));
	} finally {
		clearTimeout(timeout);
		pending.delete(id);
	}
}
