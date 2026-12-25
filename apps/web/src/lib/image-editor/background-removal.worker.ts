/// <reference lib="webworker" />

const BACKGROUND_REMOVAL_MAX_INPUT_BYTES = 25 * 1024 * 1024;
const BACKGROUND_REMOVAL_MAX_OUTPUT_PIXELS = 40_000_000;
const BACKGROUND_REMOVAL_MAX_OUTPUT_DIMENSION = 8192;
const BACKGROUND_REMOVAL_PROCESSING_MAX_DIMENSION = 4096;
const BACKGROUND_REMOVAL_OPTIMIZED_MAX_DIMENSION = 3072;
const BACKGROUND_REMOVAL_OPTIMIZED_MAX_PIXELS = 12_000_000;

type BackgroundRemovalErrorCode = 'preparation_failed' | 'prepare_failed';

class BackgroundRemovalWorkerError extends Error {
	code: BackgroundRemovalErrorCode;

	constructor(code: BackgroundRemovalErrorCode, message: string) {
		super(message);
		this.code = code;
	}
}

interface RemoveRequest {
	type: 'remove';
	image: Blob;
	publicPath: string;
	preferGPU: boolean;
	optimizeLarge?: boolean;
}

async function prepareInputInWorker(
	image: Blob,
	optimizeLarge: boolean
): Promise<{ processingImage: Blob; restoreOriginal: boolean }> {
	if (image.size > BACKGROUND_REMOVAL_MAX_INPUT_BYTES) {
		throw new Error('Choose an image smaller than 25 MB.');
	}
	const bitmap = await createImageBitmap(image);
	const pixels = bitmap.width * bitmap.height;
	if (
		pixels > BACKGROUND_REMOVAL_MAX_OUTPUT_PIXELS ||
		bitmap.width > BACKGROUND_REMOVAL_MAX_OUTPUT_DIMENSION ||
		bitmap.height > BACKGROUND_REMOVAL_MAX_OUTPUT_DIMENSION
	) {
		bitmap.close();
		throw new Error('Choose an image no larger than 40 megapixels or 8192 pixels on one side.');
	}
	if (optimizeLarge) {
		const scale = Math.min(
			1,
			BACKGROUND_REMOVAL_OPTIMIZED_MAX_DIMENSION / Math.max(bitmap.width, bitmap.height),
			Math.sqrt(BACKGROUND_REMOVAL_OPTIMIZED_MAX_PIXELS / Math.max(1, pixels))
		);
		if (scale < 1) {
			self.postMessage({
				type: 'progress',
				key: 'Preparing an optimized processing copy',
				current: 0,
				total: 1,
				progress: 0
			});
			const canvas = new OffscreenCanvas(
				Math.max(1, Math.round(bitmap.width * scale)),
				Math.max(1, Math.round(bitmap.height * scale))
			);
			const context = canvas.getContext('2d');
			if (!context) {
				bitmap.close();
				throw new BackgroundRemovalWorkerError(
					'preparation_failed',
					'This browser could not prepare the image for background removal.'
				);
			}
			context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
			bitmap.close();
			let processingImage: Blob;
			try {
				processingImage = await canvas.convertToBlob({ type: 'image/png' });
			} catch {
				canvas.width = canvas.height = 0;
				throw new BackgroundRemovalWorkerError('prepare_failed', 'Could not prepare the image.');
			}
			canvas.width = canvas.height = 0;
			self.postMessage({
				type: 'progress',
				key: 'Preparing an optimized processing copy',
				current: 1,
				total: 1,
				progress: 1
			});
			return { processingImage, restoreOriginal: false };
		}
		bitmap.close();
		return { processingImage: image, restoreOriginal: false };
	}
	if (
		bitmap.width <= BACKGROUND_REMOVAL_PROCESSING_MAX_DIMENSION &&
		bitmap.height <= BACKGROUND_REMOVAL_PROCESSING_MAX_DIMENSION
	) {
		bitmap.close();
		return { processingImage: image, restoreOriginal: false };
	}
	self.postMessage({
		type: 'progress',
		key: 'Preparing an optimized processing copy',
		current: 0,
		total: 1,
		progress: 0
	});
	const scale = Math.min(
		BACKGROUND_REMOVAL_PROCESSING_MAX_DIMENSION / bitmap.width,
		BACKGROUND_REMOVAL_PROCESSING_MAX_DIMENSION / bitmap.height
	);
	const canvas = new OffscreenCanvas(
		Math.max(1, Math.round(bitmap.width * scale)),
		Math.max(1, Math.round(bitmap.height * scale))
	);
	const context = canvas.getContext('2d');
	if (!context) {
		bitmap.close();
		throw new BackgroundRemovalWorkerError(
			'preparation_failed',
			'This browser could not prepare the image for background removal.'
		);
	}
	context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
	bitmap.close();
	let processingImage: Blob;
	try {
		processingImage = await canvas.convertToBlob({ type: 'image/png' });
	} catch {
		canvas.width = canvas.height = 0;
		throw new BackgroundRemovalWorkerError('prepare_failed', 'Could not prepare the image.');
	}
	canvas.width = canvas.height = 0;
	self.postMessage({
		type: 'progress',
		key: 'Preparing an optimized processing copy',
		current: 1,
		total: 1,
		progress: 1
	});
	return { processingImage, restoreOriginal: true };
}

async function restoreOriginalResolutionInWorker(original: Blob, processed: Blob): Promise<Blob> {
	self.postMessage({
		type: 'progress',
		key: 'Restoring original resolution',
		current: 0,
		total: 1,
		progress: 0
	});
	const [originalResult, processedResult] = await Promise.allSettled([
		createImageBitmap(original),
		createImageBitmap(processed)
	]);
	if (originalResult.status === 'rejected') {
		if (processedResult.status === 'fulfilled') processedResult.value.close();
		throw originalResult.reason;
	}
	if (processedResult.status === 'rejected') {
		originalResult.value.close();
		throw processedResult.reason;
	}
	const originalBitmap = originalResult.value;
	const processedBitmap = processedResult.value;
	const canvas = new OffscreenCanvas(originalBitmap.width, originalBitmap.height);
	try {
		const context = canvas.getContext('2d');
		if (!context) throw new Error('This browser cannot restore the original image resolution.');
		context.drawImage(originalBitmap, 0, 0);
		context.globalCompositeOperation = 'destination-in';
		context.imageSmoothingEnabled = true;
		context.imageSmoothingQuality = 'high';
		context.drawImage(processedBitmap, 0, 0, canvas.width, canvas.height);
		const result = await canvas.convertToBlob({ type: 'image/png' });
		self.postMessage({
			type: 'progress',
			key: 'Restoring original resolution',
			current: 1,
			total: 1,
			progress: 1
		});
		return result;
	} finally {
		originalBitmap.close();
		processedBitmap.close();
		canvas.width = canvas.height = 0;
	}
}

self.onmessage = async (event: MessageEvent<RemoveRequest>) => {
	if (event.data.type !== 'remove') return;
	try {
		const prepared = await prepareInputInWorker(
			event.data.image,
			Boolean(event.data.optimizeLarge)
		);
		const { removeBackground } = await import('@imgly/background-removal');
		const run = (device: 'gpu' | 'cpu') =>
			removeBackground(prepared.processingImage, {
				publicPath: event.data.publicPath,
				device,
				model: 'isnet_quint8',
				proxyToWorker: false,
				output: { format: 'image/png', quality: 1 },
				progress(key: string, current: number, total: number) {
					self.postMessage({
						type: 'progress',
						key,
						current,
						total,
						progress: total > 0 ? current / total : 0
					});
				}
			});
		let result: Blob;
		if (event.data.preferGPU) {
			try {
				result = await run('gpu');
			} catch {
				self.postMessage({ type: 'progress', key: 'Using CPU fallback', current: 0, total: 1 });
				result = await run('cpu');
			}
		} else {
			result = await run('cpu');
		}
		if (prepared.restoreOriginal) {
			result = await restoreOriginalResolutionInWorker(event.data.image, result);
		}
		self.postMessage({ type: 'complete', result });
	} catch (error) {
		self.postMessage({
			type: 'error',
			code: error instanceof BackgroundRemovalWorkerError ? error.code : undefined,
			message: error instanceof Error ? error.message : 'Background removal failed.'
		});
	}
};

export {};
