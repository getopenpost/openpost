import * as m from '#lib/paraglide/messages.js';

export interface BackgroundRemovalProgress {
	stage: string;
	progress: number;
}

export const BACKGROUND_REMOVAL_MAX_INPUT_BYTES = 25 * 1024 * 1024;
export const BACKGROUND_REMOVAL_MAX_OUTPUT_PIXELS = 40_000_000;
export const BACKGROUND_REMOVAL_MAX_OUTPUT_DIMENSION = 8192;

export interface BackgroundRemovalOptions {
	optimizeLarge?: boolean;
}

type BackgroundRemovalErrorCode = 'preparation_failed' | 'prepare_failed';

type BackgroundRemovalWorkerResponse =
	| { type: 'progress'; key: string; progress: number }
	| { type: 'complete'; result: Blob }
	| { type: 'error'; message: string; code?: BackgroundRemovalErrorCode };

function formatBackgroundRemovalWorkerError(
	message: string,
	code?: BackgroundRemovalErrorCode
): string {
	if (code === 'preparation_failed') {
		return m.image_editor_background_preparation_failed();
	}
	if (code === 'prepare_failed') {
		return m.image_editor_background_prepare_failed();
	}
	return message;
}

function resolveBackgroundRemovalPublicPath(publicPath: string, currentLocation: string): string {
	return new URL(publicPath.endsWith('/') ? publicPath : `${publicPath}/`, currentLocation).href;
}

export class ImageEditorBackgroundRemoval {
	private worker: Worker | null = null;
	private pendingReject: ((reason?: Error | DOMException) => void) | null = null;
	private pending = false;
	private abortController: AbortController | null = null;

	async remove(
		image: Blob,
		publicPath = '/image-editor-models/',
		onProgress?: (progress: BackgroundRemovalProgress) => void,
		options?: BackgroundRemovalOptions
	): Promise<Blob> {
		if (this.pending) {
			throw new Error('Background removal is already running.');
		}
		if (image.size > BACKGROUND_REMOVAL_MAX_INPUT_BYTES) {
			throw new Error('Choose an image smaller than 25 MB.');
		}
		this.pending = true;
		const abortController = new AbortController();
		this.abortController = abortController;
		try {
			return await this.runWorker(
				image,
				publicPath,
				onProgress,
				abortController.signal,
				Boolean(options?.optimizeLarge)
			);
		} finally {
			if (this.abortController === abortController) this.abortController = null;
			this.pending = false;
			this.pendingReject = null;
		}
	}

	private async runWorker(
		image: Blob,
		publicPath: string,
		onProgress: ((progress: BackgroundRemovalProgress) => void) | undefined,
		signal: AbortSignal,
		optimizeLarge: boolean
	): Promise<Blob> {
		const worker = this.ensureWorker();
		const resolvedPublicPath = resolveBackgroundRemovalPublicPath(publicPath, window.location.href);
		return await new Promise<Blob>((resolve, reject) => {
			this.pendingReject = reject;
			worker.onmessage = (event: MessageEvent<BackgroundRemovalWorkerResponse>) => {
				const message = event.data;
				if (message.type === 'progress') {
					onProgress?.({ stage: message.key, progress: message.progress });
				}
				if (message.type === 'complete') {
					resolve(message.result);
				}
				if (message.type === 'error') {
					reject(new Error(formatBackgroundRemovalWorkerError(message.message, message.code)));
				}
			};
			worker.onerror = (event) => {
				this.worker = null;
				worker.terminate();
				reject(new Error(event.message || 'Background removal worker failed.'));
			};
			signal.addEventListener(
				'abort',
				() => reject(new DOMException('Background removal was canceled.', 'AbortError')),
				{ once: true }
			);
			worker.postMessage({
				type: 'remove',
				image,
				publicPath: resolvedPublicPath,
				preferGPU: 'gpu' in navigator,
				optimizeLarge
			});
		});
	}

	private ensureWorker(): Worker {
		if (!this.worker) {
			this.worker = new Worker(new URL('./background-removal.worker.ts', import.meta.url), {
				type: 'module'
			});
		}
		return this.worker;
	}

	cancel(): void {
		this.abortController?.abort();
		this.pendingReject?.(new DOMException('Background removal was canceled.', 'AbortError'));
		this.worker?.terminate();
		this.worker = null;
		this.pendingReject = null;
	}

	dispose(): void {
		this.cancel();
	}
}
