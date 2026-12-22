/**
 * Makes the engraved sea move. Rows of the engraving slide over each other like slow ripples, and
 * starlight runs along the dark water in the same engraved strokes. The rocks and the shore never move.
 */

/** The top of the canvas, as a share of the artwork's height. The horizon sits just below it. */
export const WATER_TOP = 0.745;
const HORIZON = 0.757;

type Point = readonly [x: number, y: number];
/** The open water, in shares of the artwork. It follows the shoreline from the horizon to the beach. */
const SEA: Point[] = [
	[0.812, 0.757],
	[1, 0.752],
	[1, 1],
	[0.245, 1],
	[0.232, 0.958],
	[0.262, 0.936],
	[0.306, 0.938],
	[0.39, 0.924],
	[0.43, 0.908],
	[0.418, 0.862],
	[0.408, 0.836],
	[0.524, 0.827],
	[0.655, 0.816],
	[0.738, 0.812],
	[0.79, 0.814],
	[0.8, 0.79]
];
/** The rocks that stand in it. */
const ROCKS: Point[] = [
	[0.424, 0.903],
	[0.43, 0.853],
	[0.446, 0.85],
	[0.478, 0.868],
	[0.508, 0.886],
	[0.516, 0.909],
	[0.47, 0.916]
];

/** Lines of starlight between the horizon and the bottom edge. */
const LINES = 40;
/** How finely each line is cut, in CSS pixels. */
const CUT = 4;

export interface Water {
	/** Fits the water to an artwork of this size, in CSS pixels. */
	resize(width: number, height: number, density: number): void;
	draw(time: number): void;
}

export function createWater(canvas: HTMLCanvasElement, art: HTMLImageElement): Water | undefined {
	const context = canvas.getContext('2d');
	if (!context) return;
	const still = document.createElement('canvas');
	const shore = document.createElement('canvas');
	let scale = 1;
	let artHeight = 0;

	const outline = (target: CanvasRenderingContext2D, points: Point[], width: number) => {
		target.beginPath();
		for (const [x, y] of points) target.lineTo(x * width, (y - WATER_TOP) * artHeight);
		target.closePath();
		target.fill();
	};

	return {
		resize(width, height, density) {
			scale = density;
			artHeight = height * density;
			canvas.width = still.width = shore.width = Math.round(width * density);
			canvas.height = still.height = shore.height = Math.round(height * (1 - WATER_TOP) * density);
			const copy = still.getContext('2d');
			const edge = shore.getContext('2d');
			if (!copy || !edge || !art.naturalWidth || !canvas.width || !canvas.height) return;
			copy.drawImage(art, 0, -WATER_TOP * artHeight, still.width, artHeight);
			edge.filter = `blur(${3 * density}px)`;
			outline(edge, SEA, shore.width);
			edge.globalCompositeOperation = 'destination-out';
			outline(edge, ROCKS, shore.width);
		},
		draw(time) {
			const { width, height } = canvas;
			if (!width || !height || !art.naturalWidth) return;
			context.globalCompositeOperation = 'source-over';
			context.globalAlpha = 1;
			context.fillStyle = '#0c0c0a';
			context.fillRect(0, 0, width, height);
			const top = Math.round((HORIZON - WATER_TOP) * artHeight);
			const row = Math.max(1, Math.round(scale));
			for (let y = top; y < height; y += row) {
				// Far water barely moves. Near water swings wider and slower.
				const near = (y - top) / (height - top);
				const swing = (0.6 + near * 5.5) * scale;
				const depth = y / scale / (3 + near * 9);
				const slide = Math.sin(depth * 1.9 + time * 1.15) * swing;
				const lift = Math.sin(depth * 1.1 - time * 0.9) * (0.4 + near * 2.6) * scale;
				const from = Math.min(height - row, Math.max(top, y + lift));
				context.drawImage(still, 0, from, width, row, slide, y, width, row);
			}
			starlight(context, time, width, height, top, scale);
			context.globalCompositeOperation = 'destination-in';
			context.drawImage(shore, 0, 0);
		}
	};
}

function starlight(
	context: CanvasRenderingContext2D,
	time: number,
	width: number,
	height: number,
	top: number,
	scale: number
) {
	const cut = CUT * scale;
	context.fillStyle = '#fff4e0';
	for (let line = 1; line < LINES; line++) {
		// Lines crowd together at the horizon and open up toward the viewer.
		const near = Math.pow(line / LINES, 1.7);
		const y = top + near * (height - top);
		const reach = 1 / (0.35 + near * 1.5);
		const phase = line * 2.399;
		const thick = (0.7 + near * 0.7) * scale;
		for (let x = Math.round((width * 0.42) / cut); x * cut < width; x++) {
			const at = (x * CUT) / 100;
			// Two swells cross. A stroke shows where both crest, so it grows, travels and breaks up.
			const swell =
				Math.sin(at * 5.1 * reach + phase - time * 0.55) +
				Math.sin(at * 2.3 * reach - phase * 1.7 + time * 0.38) +
				0.6 * Math.sin(at * 11.7 * reach + phase * 3.1 - time * 0.9);
			const shore = Math.min(1, Math.max(0, ((x * cut) / width - 0.42) * 2.6));
			const light = (swell - 0.8) * 0.8 * shore;
			if (light <= 0) continue;
			context.globalAlpha = Math.min(0.8, light) * (0.95 - near * 0.35);
			const bob = Math.sin(at * 3 + time * 0.8 + phase) * near * 1.6 * scale;
			context.fillRect(x * cut, y + bob, cut + 0.5, thick);
		}
	}
	context.globalAlpha = 1;
}
