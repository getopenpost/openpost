/**
 * The page as the person sees it, for a feedback report: captured before the
 * dialog opens, kept in the browser, and sent only if they keep it.
 * `page-picture.ts` says what is left out.
 */
import { drawPage } from './page-picture.ts';

/** A rectangle in CSS pixels of the viewport the shot was taken from. */
export interface FeedbackArea {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface FeedbackShot {
	canvas: HTMLCanvasElement;
	/** Shown under the marking layer at the viewport's CSS size. */
	url: string;
	width: number;
	height: number;
}

/** Smaller than this on either side is a click, not an area. */
export const SMALLEST_AREA_SIDE = 8;
// Sharp enough to read text on a laptop screen; the byte budget shrinks it further.
const LONGEST_SIDE = 2400;
const CAPTURE_TIMEOUT_MS = 10_000;

/** The rectangle between two pointer positions, clamped to the viewport. */
export function areaBetween(
	start: { x: number; y: number },
	end: { x: number; y: number },
	bounds: { width: number; height: number }
): FeedbackArea {
	const clampX = (value: number) => Math.max(0, Math.min(bounds.width, value));
	const clampY = (value: number) => Math.max(0, Math.min(bounds.height, value));
	const left = clampX(Math.min(start.x, end.x));
	const top = clampY(Math.min(start.y, end.y));
	return {
		x: left,
		y: top,
		width: clampX(Math.max(start.x, end.x)) - left,
		height: clampY(Math.max(start.y, end.y)) - top
	};
}

export function isMarkableArea(area: FeedbackArea) {
	return area.width >= SMALLEST_AREA_SIDE && area.height >= SMALLEST_AREA_SIDE;
}

/** The viewport as a canvas; null when it cannot be drawn in time. */
export async function captureViewport(): Promise<FeedbackShot | null> {
	const width = window.innerWidth;
	const height = window.innerHeight;
	const ratio = Math.min(window.devicePixelRatio || 1, 2, LONGEST_SIDE / Math.max(width, height));
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const late = new Promise<null>((resolve) => {
			timer = setTimeout(() => resolve(null), CAPTURE_TIMEOUT_MS);
		});
		const canvas = await Promise.race([drawPage(ratio), late]);
		if (!canvas) return null;
		return { canvas, url: canvas.toDataURL('image/jpeg', 0.9), width, height };
	} catch {
		return null;
	} finally {
		clearTimeout(timer);
	}
}

/**
 * The shot with everything outside `area` dimmed and the area outlined, or the
 * shot unchanged when nothing was marked.
 */
export function markShot(shot: FeedbackShot, area: FeedbackArea | null): HTMLCanvasElement {
	if (!area) return shot.canvas;
	const scale = shot.canvas.width / shot.width;
	const marked = document.createElement('canvas');
	marked.width = shot.canvas.width;
	marked.height = shot.canvas.height;
	const context = marked.getContext('2d');
	if (!context) return shot.canvas;
	const box = {
		x: area.x * scale,
		y: area.y * scale,
		width: area.width * scale,
		height: area.height * scale
	};
	context.drawImage(shot.canvas, 0, 0);
	context.fillStyle = 'rgba(0, 0, 0, 0.45)';
	context.beginPath();
	context.rect(0, 0, marked.width, marked.height);
	context.rect(box.x, box.y, box.width, box.height);
	context.fill('evenodd');
	context.strokeStyle = '#e5484d';
	context.strokeStyle = highlightColor();
	context.lineWidth = Math.max(2, 3 * scale);
	context.strokeRect(box.x, box.y, box.width, box.height);
	return marked;
}

/** A JPEG data URL within `maxBytes`, shrinking the image once if needed. */
export function encodeShot(
	canvas: HTMLCanvasElement,
	maxBytes: number
): { dataURL: string; bytes: number } | null {
	let dataURL = canvas.toDataURL('image/jpeg', 0.78);
	let bytes = encodedDataURLBytes(dataURL);
	if (bytes > maxBytes) {
		const scale = Math.sqrt(maxBytes / bytes) * 0.9;
		const resized = document.createElement('canvas');
		resized.width = Math.max(1, Math.floor(canvas.width * scale));
		resized.height = Math.max(1, Math.floor(canvas.height * scale));
		resized.getContext('2d')?.drawImage(canvas, 0, 0, resized.width, resized.height);
		dataURL = resized.toDataURL('image/jpeg', 0.68);
		bytes = encodedDataURLBytes(dataURL);
	}
	return bytes > maxBytes ? null : { dataURL, bytes };
}

function encodedDataURLBytes(dataURL: string) {
	const encoded = dataURL.split(',', 2)[1] ?? '';
	return Math.floor((encoded.length * 3) / 4);
}

function highlightColor() {
	return (
		getComputedStyle(document.documentElement).getPropertyValue('--destructive').trim() || '#e5484d'
	);
}
