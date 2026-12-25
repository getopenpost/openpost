/**
 * Main-thread client for the media probe worker pool.
 *
 * Uses a bounded pool of reusable workers so multi-file imports probe in
 * parallel instead of queueing behind a single worker.
 */

import type { MediaProbeResult } from './probe.worker';

interface ProbeJob {
	id: number;
	file: File;
	resolve: (result: MediaProbeResult) => void;
	reject: (error: Error) => void;
}

interface ProbeWorkerSlot {
	worker: Worker;
	activeJob: ProbeJob | null;
}

const MAX_PROBE_WORKERS = 4;
const IDLE_TERMINATE_MS = 30_000;

let nextId = 1;
const slots: ProbeWorkerSlot[] = [];
const queue: ProbeJob[] = [];
let idleTimer: ReturnType<typeof setTimeout> | null = null;

function maxPoolSize(): number {
	const cores = globalThis.navigator?.hardwareConcurrency ?? 4;
	return Math.max(2, Math.min(MAX_PROBE_WORKERS, Math.floor(cores / 2)));
}

function clearIdleTimer(): void {
	if (idleTimer !== null) {
		clearTimeout(idleTimer);
		idleTimer = null;
	}
}

function scheduleIdleCleanup(): void {
	clearIdleTimer();
	if (queue.length > 0 || slots.some((slot) => slot.activeJob !== null)) return;
	if (slots.length <= 1) return;
	idleTimer = setTimeout(() => {
		idleTimer = null;
		// Keep one warm worker ready for the next single-file import; release extras.
		while (slots.length > 1) {
			const idx = slots.findIndex((slot) => slot.activeJob === null);
			if (idx < 0) break;
			const [removed] = slots.splice(idx, 1);
			removed?.worker.terminate();
		}
	}, IDLE_TERMINATE_MS);
}

function createSlot(): ProbeWorkerSlot {
	const worker = new Worker(new URL('./probe.worker.ts', import.meta.url), { type: 'module' });
	const slot: ProbeWorkerSlot = { worker, activeJob: null };
	worker.onmessage = (
		event: MessageEvent<{ id: number; ok: boolean; result?: MediaProbeResult; error?: string }>
	) => {
		const job = slot.activeJob;
		if (!job || job.id !== event.data.id) return;
		slot.activeJob = null;
		if (event.data.ok && event.data.result) job.resolve(event.data.result);
		else job.reject(new Error(event.data.error ?? 'Media probe failed'));
		pump();
	};
	worker.onerror = (event) => {
		const job = slot.activeJob;
		slot.activeJob = null;
		const index = slots.indexOf(slot);
		if (index >= 0) slots.splice(index, 1);
		worker.terminate();
		job?.reject(new Error(event.message || 'Media probe worker failed'));
		pump();
	};
	slots.push(slot);
	return slot;
}

function pump(): void {
	clearIdleTimer();
	while (queue.length > 0) {
		let slot = slots.find((candidate) => candidate.activeJob === null);
		if (!slot) {
			if (slots.length >= maxPoolSize()) return;
			slot = createSlot();
		}
		const job = queue.shift()!;
		slot.activeJob = job;
		slot.worker.postMessage({ id: job.id, file: job.file });
	}
	scheduleIdleCleanup();
}

export function probeMediaFile(file: File): Promise<MediaProbeResult> {
	const id = nextId++;
	return new Promise((resolve, reject) => {
		queue.push({ id, file, resolve, reject });
		pump();
	});
}
