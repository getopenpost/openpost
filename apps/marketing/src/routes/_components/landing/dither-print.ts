import { BAYER_8 } from '@openpost/dither/engine';

/** One printed cell, in CSS pixels. */
export const PRINT_CELL = 2;
/** Dark, middle and light. Every tone in between is a mix of two of them. */
const INKS = [
	[24, 42, 33],
	[222, 104, 48],
	[252, 239, 222]
] as const;

export interface DitherPrint {
	/** Shows the first `progress` (0 to 1) of the print, so it develops cell by cell. */
	draw(progress: number): void;
}

/** Prints a photo in three inks with an ordered dither, cropped the way `object-fit: cover` crops it. */
export function createDitherPrint(
	canvas: HTMLCanvasElement,
	image: HTMLImageElement,
	/** Where the crop sits, from 0 (left) to 1 (right). */
	across: number
): DitherPrint | undefined {
	const columns = Math.ceil(canvas.clientWidth / PRINT_CELL);
	const rows = Math.ceil(canvas.clientHeight / PRINT_CELL);
	const context = canvas.getContext('2d', { willReadFrequently: true });
	if (!context || !columns || !rows || !image.naturalWidth) return;
	canvas.width = columns;
	canvas.height = rows;
	const scale = Math.max(columns / image.naturalWidth, rows / image.naturalHeight);
	const [width, height] = [image.naturalWidth * scale, image.naturalHeight * scale];
	context.drawImage(image, (columns - width) * across, (rows - height) / 2, width, height);
	const photo = context.getImageData(0, 0, columns, rows);
	const print = new ImageData(columns, rows);
	/** The progress at which each cell appears. The print runs down the page with a broken edge. */
	const order = new Float32Array(columns * rows);
	for (let index = 0; index < order.length; index++) {
		const [x, y] = [index % columns, Math.floor(index / columns)];
		const at = index * 4;
		const [r = 0, g = 0, b = 0] = photo.data.subarray(at, at + 3);
		const light = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
		const tone = Math.min(0.999, Math.max(0, (light - 0.13) * 1.32)) * (INKS.length - 1);
		const threshold = BAYER_8.thresholds[(y % 8) * 8 + (x % 8)] ?? 0.5;
		const ink = INKS[Math.floor(tone) + (tone % 1 > threshold ? 1 : 0)] ?? INKS[0];
		print.data.set([...ink, 255], at);
		order[index] = (y / rows) * 0.62 + threshold * 0.38;
	}
	const shown = new ImageData(columns, rows);
	const source = new Uint32Array(print.data.buffer);
	const target = new Uint32Array(shown.data.buffer);
	return {
		draw(progress) {
			for (let index = 0; index < target.length; index++)
				target[index] = (order[index] ?? 0) < progress ? (source[index] ?? 0) : 0;
			context.putImageData(shown, 0, 0);
		}
	};
}
