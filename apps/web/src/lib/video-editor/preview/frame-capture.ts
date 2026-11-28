/**
 * Save or copy the composited program frame under the playhead, the frame
 * capture Quick Cut offered on its preview.
 */
import type { Project } from '../project/types';
import { renderTimelineFrame } from '../media/render-export';
import { buildFrameFileName } from './playback-settings';

export type FrameCaptureFormat = 'png' | 'jpeg';

const JPEG_QUALITY = 0.92;

async function toJpeg(png: Blob): Promise<Blob> {
	const bitmap = await createImageBitmap(png);
	try {
		const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
		const context = canvas.getContext('2d');
		if (!context) throw new Error('Frame capture is unavailable in this browser.');
		// JPEG has no alpha: composite transparent areas over black like the player does.
		context.fillStyle = '#000';
		context.fillRect(0, 0, canvas.width, canvas.height);
		context.drawImage(bitmap, 0, 0);
		return await canvas.convertToBlob({
			type: 'image/jpeg',
			quality: JPEG_QUALITY
		});
	} finally {
		bitmap.close();
	}
}

/** Render one timeline frame as a PNG or JPEG file named after its timecode. */
export async function captureTimelineFrame(
	project: Project,
	frame: number,
	format: FrameCaptureFormat,
	totalFrames: number
): Promise<File> {
	const png = await renderTimelineFrame(project, frame);
	const blob = format === 'jpeg' ? await toJpeg(png) : png;
	const name = buildFrameFileName(frame, project.metadata.fps, totalFrames);
	return new File([blob], format === 'jpeg' ? name.replace(/\.png$/u, '.jpg') : name, {
		type: blob.type
	});
}

/** Put a frame on the clipboard. Browsers accept PNG images only. */
export async function copyFrameToClipboard(png: Blob): Promise<void> {
	const clipboard = globalThis.navigator?.clipboard;
	if (!clipboard?.write || !('ClipboardItem' in globalThis)) {
		throw new Error('Clipboard images are unavailable in this browser.');
	}
	await clipboard.write([new ClipboardItem({ 'image/png': png })]);
}

export function downloadFile(file: Blob, fileName: string): void {
	const url = URL.createObjectURL(file);
	const anchor = document.createElement('a');
	anchor.href = url;
	anchor.download = fileName;
	document.body.appendChild(anchor);
	anchor.click();
	anchor.remove();
	setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
