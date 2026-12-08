import { downloadBlob } from '@openpost/editor-shared/download-blob';

export function downloadScreenshot(blob: Blob, title: string, extension = 'png'): void {
	downloadBlob(blob, screenshotFilename(title).replace(/\.png$/, `.${extension}`));
}
export function screenshotFilename(title: string): string {
	return `${
		title
			.trim()
			.replace(/[^\p{L}\p{N}_. -]/gu, '')
			.slice(0, 100) || 'template'
	}.png`;
}
