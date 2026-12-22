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
