/// <reference lib="webworker" />

export type EncodedImageType = 'image/png' | 'image/jpeg' | 'image/webp';

export interface ImageEncodeWorkerRequest {
	id: number;
	bitmap: ImageBitmap;
	type: EncodedImageType;
	quality: number;
	matteColor: string;
}

export type ImageEncodeWorkerResponse =
	| { id: number; ok: true; blob: Blob }
	| { id: number; ok: false; message: string };

self.onmessage = async (event: MessageEvent<ImageEncodeWorkerRequest>) => {
	const { id, bitmap, type, quality, matteColor } = event.data;
	let canvas: OffscreenCanvas | null = null;
	try {
		canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
		const context = canvas.getContext('2d');
		if (!context) throw new Error('OffscreenCanvas 2D context unavailable.');
		if (type === 'image/jpeg') {
			context.fillStyle = matteColor;
			context.fillRect(0, 0, canvas.width, canvas.height);
		}
		context.drawImage(bitmap, 0, 0);
		const blob = await canvas.convertToBlob({ type, quality });
		if (blob.type !== type) {
			throw new Error(`Unexpected encoded MIME type: ${blob.type}`);
		}
		const response: ImageEncodeWorkerResponse = { id, ok: true, blob };
		self.postMessage(response);
	} catch (cause) {
		const response: ImageEncodeWorkerResponse = {
			id,
			ok: false,
			message: cause instanceof Error ? cause.message : 'Image encoding failed.'
		};
		self.postMessage(response);
	} finally {
		bitmap.close();
		if (canvas) {
			canvas.width = 0;
			canvas.height = 0;
		}
	}
};

export {};
