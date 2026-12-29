import { m } from '#lib/paraglide/messages.js';
import type { ImageEncodeWorkerResponse } from './image-encode.worker';

export type EncodedImageType = 'image/png' | 'image/jpeg' | 'image/webp';

const ENCODE_WORKER_IDLE_MS = 10_000;

let encodeWorker: Worker | null = null;
let encodeWorkerIdleTimer: ReturnType<typeof setTimeout> | undefined;
let encodeRequestSeq = 0;
const pendingEncodeRequests = new Map<
	number,
	{ resolve: (blob: Blob) => void; reject: (error: Error) => void }
>();

function resetEncodeWorkerIdleTimer(): void {
	if (encodeWorkerIdleTimer) clearTimeout(encodeWorkerIdleTimer);
	if (!encodeWorker || pendingEncodeRequests.size > 0) return;
	encodeWorkerIdleTimer = setTimeout(() => {
		encodeWorkerIdleTimer = undefined;
		if (pendingEncodeRequests.size === 0 && encodeWorker) {
			encodeWorker.terminate();
			encodeWorker = null;
		}
	}, ENCODE_WORKER_IDLE_MS);
}

function getEncodeWorker(): Worker | null {
	if (
		typeof Worker === 'undefined' ||
		typeof OffscreenCanvas === 'undefined' ||
		typeof createImageBitmap !== 'function'
	) {
		return null;
	}
	if (encodeWorker) {
		if (encodeWorkerIdleTimer) {
			clearTimeout(encodeWorkerIdleTimer);
			encodeWorkerIdleTimer = undefined;
		}
		return encodeWorker;
	}
	try {
		const worker = new Worker(new URL('./image-encode.worker.ts', import.meta.url), {
			type: 'module'
		});
		worker.onmessage = (event: MessageEvent<ImageEncodeWorkerResponse>) => {
			const message = event.data;
			const pending = pendingEncodeRequests.get(message.id);
			if (!pending) return;
			pendingEncodeRequests.delete(message.id);
			resetEncodeWorkerIdleTimer();
			if (message.ok) pending.resolve(message.blob);
			else pending.reject(new Error(message.message));
		};
		worker.onerror = worker.onmessageerror = () => {
			if (encodeWorker !== worker) return;
			encodeWorker = null;
			worker.terminate();
			for (const [id, pending] of pendingEncodeRequests) {
				pendingEncodeRequests.delete(id);
				pending.reject(new Error('Image encode worker failed.'));
			}
		};
		encodeWorker = worker;
		return worker;
	} catch {
		return null;
	}
}

async function encodeImageCanvasInWorker(
	canvas: HTMLCanvasElement,
	type: EncodedImageType,
	quality: number,
	matteColor: string
): Promise<Blob | null> {
	const worker = getEncodeWorker();
	if (!worker) return null;
	let bitmap: ImageBitmap | null = null;
	try {
		bitmap = await createImageBitmap(canvas);
		// Another encode may have failed or retired the worker during the snapshot.
		if (encodeWorker !== worker) {
			bitmap.close();
			return null;
		}
		const id = ++encodeRequestSeq;
		const { promise, resolve, reject } = Promise.withResolvers<Blob>();
		worker.postMessage({ id, bitmap, type, quality, matteColor }, [bitmap]);
		pendingEncodeRequests.set(id, { resolve, reject });
		bitmap = null;
		return await promise;
	} catch {
		bitmap?.close();
		resetEncodeWorkerIdleTimer();
		return null;
	}
}

/** The Image Editor and network preparation share the same encoding and matte. */
export async function encodeImageCanvas(
	canvas: HTMLCanvasElement,
	type: EncodedImageType,
	quality: number,
	matteColor = '#ffffff'
): Promise<Blob> {
	const workerBlob = await encodeImageCanvasInWorker(canvas, type, quality, matteColor);
	if (workerBlob && workerBlob.type === type) return workerBlob;

	let output = canvas;
	if (type === 'image/jpeg') {
		output = document.createElement('canvas');
		output.width = canvas.width;
		output.height = canvas.height;
		const context = output.getContext('2d');
		if (!context) throw new Error(m.image_editor_page_render_failed());
		context.fillStyle = matteColor;
		context.fillRect(0, 0, output.width, output.height);
		context.drawImage(canvas, 0, 0);
	}
	try {
		const blob = await new Promise<Blob>((resolve, reject) =>
			output.toBlob(
				(result) =>
					result ? resolve(result) : reject(new Error(m.image_editor_page_render_failed())),
				type,
				quality
			)
		);
		if (blob.type !== type) throw new Error(m.image_editor_page_render_failed());
		return blob;
	} finally {
		if (output !== canvas) {
			output.width = 0;
			output.height = 0;
		}
	}
}
