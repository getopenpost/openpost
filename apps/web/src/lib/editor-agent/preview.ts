import { EditorAgentOperationError } from './browser-relay';

export const PREVIEW_MAX_EDGE = 640;
export const PREVIEW_QUALITY = 0.78;
/** Contact sheets carry many small frames, so they give up quality before size. */
const SHEET_QUALITIES = [0.8, 0.68, 0.55, 0.4];
const PREVIEW_MAX_BYTES = 768 * 1024;
export const AUDIO_PREVIEW_MAX_BYTES = 1024 * 1024;

export function encodeBase64(bytes: Uint8Array): string {
	let binary = '';
	for (let start = 0; start < bytes.length; start += 8192) {
		binary += String.fromCharCode(...bytes.subarray(start, start + 8192));
	}
	return btoa(binary);
}

interface EncodedPreview {
	mime_type: string;
	width_px: number;
	height_px: number;
	image_base64: string;
}

/** Encodes at the first quality that fits the relay's image limit. */
async function encodeEditorCanvas(
	canvas: OffscreenCanvas,
	qualities: readonly number[]
): Promise<EncodedPreview> {
	for (const quality of qualities) {
		const encoded = await canvas.convertToBlob({ type: 'image/jpeg', quality });
		if (encoded.size > PREVIEW_MAX_BYTES) continue;
		return {
			mime_type: 'image/jpeg',
			width_px: canvas.width,
			height_px: canvas.height,
			image_base64: encodeBase64(new Uint8Array(await encoded.arrayBuffer()))
		};
	}
	throw new EditorAgentOperationError(
		'preview_too_large',
		'Preview exceeds the safe response limit'
	);
}

export function encodeEditorSheet(canvas: OffscreenCanvas): Promise<EncodedPreview> {
	return encodeEditorCanvas(canvas, SHEET_QUALITIES);
}

/** Encode an already-bounded preview canvas directly as JPEG without a PNG round-trip. */
export function encodeEditorPreviewCanvas(canvas: OffscreenCanvas): Promise<EncodedPreview> {
	return encodeEditorCanvas(canvas, [PREVIEW_QUALITY]);
}

/** Wrap an already-encoded bounded JPEG blob directly for the relay without re-decoding it. */
export async function encodeEditorJpegPreview(
	blob: Blob,
	width: number,
	height: number
): Promise<EncodedPreview> {
	if (blob.size > PREVIEW_MAX_BYTES) {
		throw new EditorAgentOperationError(
			'preview_too_large',
			'Preview exceeds the safe response limit'
		);
	}
	return {
		mime_type: 'image/jpeg',
		width_px: width,
		height_px: height,
		image_base64: encodeBase64(new Uint8Array(await blob.arrayBuffer()))
	};
}

export async function encodeEditorPreview(blob: Blob): Promise<EncodedPreview> {
	const bitmap = await createImageBitmap(blob);
	try {
		const scale = Math.min(1, PREVIEW_MAX_EDGE / Math.max(bitmap.width, bitmap.height));
		const width = Math.max(1, Math.round(bitmap.width * scale));
		const height = Math.max(1, Math.round(bitmap.height * scale));
		const canvas = new OffscreenCanvas(width, height);
		const context = canvas.getContext('2d');
		if (!context)
			throw new EditorAgentOperationError('render_unavailable', 'Preview canvas is unavailable');
		context.drawImage(bitmap, 0, 0, width, height);
		return await encodeEditorCanvas(canvas, [PREVIEW_QUALITY]);
	} finally {
		bitmap.close();
	}
}

export interface EncodedAudioPreview {
	mime_type: string;
	audio_base64: string;
	byte_count: number;
}

export async function encodeEditorAudioPreview(blob: Blob): Promise<EncodedAudioPreview> {
	const bytes = new Uint8Array(await blob.arrayBuffer());
	return encodeEditorAudioBytes(bytes, blob.type || 'audio/wav');
}

export function encodeEditorAudioBytes(bytes: Uint8Array, mimeType: string): EncodedAudioPreview {
	if (bytes.length > AUDIO_PREVIEW_MAX_BYTES)
		throw new EditorAgentOperationError(
			'preview_too_large',
			'Audio preview exceeds the response limit'
		);
	if (mimeType === 'audio/wav') {
		if (bytes.length < 44)
			throw new EditorAgentOperationError(
				'render_unavailable',
				'Audio renderer did not produce WAV data'
			);
		const header = new TextDecoder('ascii').decode(bytes.subarray(0, 12));
		if (!header.startsWith('RIFF') || header.slice(8, 12) !== 'WAVE')
			throw new EditorAgentOperationError(
				'render_unavailable',
				'Audio renderer did not produce WAV data'
			);
	} else if (mimeType === 'audio/aac') {
		if (bytes.length < 7 || bytes[0] !== 0xff || (bytes[1]! & 0xf0) !== 0xf0)
			throw new EditorAgentOperationError(
				'render_unavailable',
				'Audio renderer did not produce AAC ADTS data'
			);
	} else {
		throw new EditorAgentOperationError(
			'unsupported',
			`Unsupported preview audio type ${mimeType}`
		);
	}
	return { mime_type: mimeType, audio_base64: encodeBase64(bytes), byte_count: bytes.length };
}
