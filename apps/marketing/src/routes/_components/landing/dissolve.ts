import { BAYER_8 } from '@openpost/dither/engine';

/**
 * The landing page's one dithered edge. The artwork breaks into square cells and gives way to the
 * page colour. `progress` moves the edge up through the band, from resting (0) to gone (1).
 */
export const DISSOLVE_CELL = 2;

const smooth = (t: number) => t * t * (3 - 2 * t);
const hash = (x: number, y: number) => {
	const value = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
	return value - Math.floor(value);
};

/** Soft value noise in 0 to 1, so the edge wanders instead of running level. */
function noise(x: number, y: number): number {
	const left = Math.floor(x);
	const top = Math.floor(y);
	const u = smooth(x - left);
	const v = smooth(y - top);
	const upper = hash(left, top) * (1 - u) + hash(left + 1, top) * u;
	const lower = hash(left, top + 1) * (1 - u) + hash(left + 1, top + 1) * u;
	return upper * (1 - v) + lower * v;
}

/**
 * The order for any shape. `cover` says how much of the picture is gone at a place, from 0 to 1, with
 * both coordinates running from 0 to 1.
 */
export function fieldOrder(
	columns: number,
	rows: number,
	cover: (across: number, down: number) => number
): Float32Array {
	const order = new Float32Array(columns * rows);
	for (let y = 0; y < rows; y++) {
		for (let x = 0; x < columns; x++) {
			const wander = noise(x / 70, y / 40) - 0.5;
			const amount = cover((x + 0.5) / columns + wander * 0.14, (y + 0.5) / rows + wander * 0.12);
			order[y * columns + x] = BAYER_8.thresholds[(y % 8) * 8 + (x % 8)] * 0.98 + 0.01 - amount;
		}
	}
	return order;
}

/** For each cell, the progress at which the page colour covers it. Computed once per size. */
export function dissolveOrder(columns: number, rows: number): Float32Array {
	const order = new Float32Array(columns * rows);
	for (let y = 0; y < rows; y++) {
		for (let x = 0; x < columns; x++) {
			const wander = noise(x / 90, y / 34) * 0.68 + noise(x / 26, y / 12) * 0.32;
			const depth = (y + 0.5) / rows + (wander - 0.5) * 0.62;
			const threshold = BAYER_8.thresholds[(y % 8) * 8 + (x % 8)];
			// Covered once depth + progress passes the cell's own threshold, over a 0.55 wide ramp.
			order[y * columns + x] = 0.42 + threshold * 0.55 - depth;
		}
	}
	return order;
}

/**
 * The same order for land: the page colour climbs the slopes in the picture instead of a level line.
 * `crest` gives, from left to right, how far down the band each slope starts to give way. Dark
 * strokes of the picture hold on longer than the light between them, so its shapes stay readable
 * while they break up. `light` is the picture's brightness for each cell, from 0 to 1.
 */
export function slopeOrder(
	columns: number,
	rows: number,
	crest: (across: number) => number,
	light?: Float32Array
): Float32Array {
	const order = new Float32Array(columns * rows);
	for (let x = 0; x < columns; x++) {
		const start = crest((x + 0.5) / columns);
		for (let y = 0; y < rows; y++) {
			const wander = noise(x / 70, y / 26) - 0.5;
			const depth = ((y + 0.5) / rows - start + wander * 0.16) / Math.max(0.12, 0.94 - start);
			const threshold = BAYER_8.thresholds[(y % 8) * 8 + (x % 8)];
			const index = y * columns + x;
			const hold = light ? (0.62 - (light[index] ?? 0.62)) * 0.42 : 0;
			// Every cell gives way before the last row, so the land meets the solid colour without a seam.
			const end = Math.min(1, Math.max(0, (y / rows - 0.8 + wander * 0.16) / 0.14));
			order[index] = depth <= 0 ? 2 : threshold * 0.96 + hold * (1 - end) - depth - end;
		}
	}
	return order;
}

/** The colour as packed canvas bytes, whatever notation the theme writes it in. */
export function packColor(color: string): number {
	const probe = document.createElement('canvas').getContext('2d');
	if (!probe) return 0;
	probe.fillStyle = color;
	probe.fillRect(0, 0, 1, 1);
	return new Uint32Array(probe.getImageData(0, 0, 1, 1).data.buffer)[0];
}

export function paintDissolve(
	context: CanvasRenderingContext2D,
	order: Float32Array,
	color: number,
	progress: number
) {
	const image = context.createImageData(context.canvas.width, context.canvas.height);
	const cells = new Uint32Array(image.data.buffer);
	const reach = progress * 1.25;
	for (let index = 0; index < cells.length; index++) {
		if (order[index] <= reach) cells[index] = color;
	}
	context.putImageData(image, 0, 0);
}

/**
 * Keeps a still edge painted in the canvas's own text colour, at every size. Call `repaint` when the
 * theme changes.
 */
export function watchEdge(
	canvas: HTMLCanvasElement,
	order: (columns: number, rows: number) => Float32Array,
	onPaint: () => void
) {
	const context = canvas.getContext('2d');
	const repaint = () => {
		canvas.width = Math.ceil(canvas.clientWidth / DISSOLVE_CELL);
		canvas.height = Math.ceil(canvas.clientHeight / DISSOLVE_CELL);
		if (!context || !canvas.width || !canvas.height) return;
		const color = packColor(getComputedStyle(canvas).color);
		paintDissolve(context, order(canvas.width, canvas.height), color, 0);
		onPaint();
	};
	const resized = new ResizeObserver(repaint);
	resized.observe(canvas);
	return { repaint, destroy: () => resized.disconnect() };
}
