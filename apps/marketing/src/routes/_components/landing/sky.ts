/** A long exposure of the night sky: every star leaves an arc around the same still point. */
const INKS = ['#fff4e0', '#fff4e0', '#ffd2a3', '#b9cdf2'];
const WEIGHTS = [0.8, 1.1, 1.6];
/** Radians per second. One turn takes about seven minutes. */
const TURN = 0.015;
/** How far each star travels during the exposure, in radians. */
const EXPOSURE = 0.3;

/** The top edge of the engraved cliffs, left to right, as a share of the artwork's height. */
const SKYLINE = [
	0.38, 0.38, 0.384, 0.368, 0.366, 0.374, 0.38, 0.384, 0.381, 0.38, 0.386, 0.394, 0.448, 0.485,
	0.484, 0.485, 0.481, 0.483, 0.491, 0.497, 0.501, 0.496, 0.487, 0.484, 0.487, 0.497, 0.501, 0.504,
	0.505, 0.522, 0.569, 0.578, 0.575, 0.591, 0.6, 0.591, 0.605, 0.589, 0.636, 0.628, 0.646, 0.675,
	0.688, 0.693, 0.692, 0.712, 0.74, 0.745, 0.745, 0.745, 0.745, 0.745, 0.745, 0.745, 0.745, 0.745,
	0.745
];

export interface Star {
	/** Distance from the still point, as a share of the farthest corner. */
	radius: number;
	angle: number;
	/** Index into the batches that share one ink and one line weight. */
	batch: number;
	/** A few trails are longer than the rest. */
	stretch: number;
}

const random = (seed: number) => {
	const value = Math.sin(seed * 127.1 + 11.7) * 43758.5453;
	return value - Math.floor(value);
};

/** `count` stars, always the same ones, so a new star only adds a trail. */
export function createStars(count: number): Star[] {
	return Array.from({ length: count }, (_, index) => {
		const seed = index + 1;
		return {
			radius: 0.02 + 0.98 * Math.pow(random(seed), 0.62),
			angle: random(seed + 0.4) * Math.PI * 2,
			batch:
				Math.floor(random(seed + 0.2) * INKS.length) * WEIGHTS.length +
				Math.min(2, Math.floor(Math.pow(random(seed + 0.6), 2.2) * WEIGHTS.length)),
			stretch: 0.55 + random(seed + 0.8) * 0.75
		};
	});
}

export interface SkyView {
	/** Seconds. */
	time: number;
	/** 0 to 1: how far the exposure has run. */
	exposure: number;
	/** 0 to 1: the visitor's own star crossing the sky. */
	wish: number;
	/** The words over the sky, in canvas pixels. Trails dim behind them. */
	copy: { x: number; y: number; width: number; height: number };
	/** Where the artwork sits inside the canvas. */
	art: { top: number; height: number };
}

export function drawSky(
	context: CanvasRenderingContext2D,
	stars: Star[],
	{ time, exposure, wish, copy, art }: SkyView,
	width: number,
	height: number
) {
	context.clearRect(0, 0, width, height);
	const [poleX, poleY] = [width * 0.33, art.top + art.height * 0.2];
	const reach = Math.hypot(Math.max(poleX, width - poleX), height - poleY);
	context.lineCap = 'round';
	for (let batch = 0; batch < INKS.length * WEIGHTS.length; batch++) {
		context.beginPath();
		for (const star of stars) {
			if (star.batch !== batch) continue;
			const radius = star.radius * reach;
			const head = star.angle + time * TURN + exposure * EXPOSURE;
			const tail = head - Math.max(0.002, exposure * EXPOSURE * star.stretch);
			context.moveTo(poleX + Math.cos(tail) * radius, poleY + Math.sin(tail) * radius);
			context.arc(poleX, poleY, radius, tail, head);
		}
		context.strokeStyle = INKS[Math.floor(batch / WEIGHTS.length)] ?? '#fff';
		context.lineWidth = WEIGHTS[batch % WEIGHTS.length] ?? 1;
		context.globalAlpha = 0.34 + (batch % WEIGHTS.length) * 0.24;
		context.stroke();
	}
	if (wish > 0) {
		// The new star falls into place from beside the button, then stays lit.
		const [fromX, fromY] = [copy.x + copy.width * 0.1, copy.y + copy.height];
		const [toX, toY] = [width * 0.2, art.top + art.height * 0.16];
		const eased = 1 - Math.pow(1 - wish, 3);
		const at = (t: number): [number, number] => [
			fromX + (toX - fromX) * t,
			fromY + (toY - fromY) * t - Math.sin(t * Math.PI) * height * 0.1
		];
		const [x, y] = at(eased);
		const [tailX, tailY] = at(Math.max(0, eased - 0.22 * (1 - eased) - 0.02));
		const glow = context.createLinearGradient(tailX, tailY, x, y);
		glow.addColorStop(0, 'rgb(255 214 170 / 0)');
		glow.addColorStop(1, '#fff4e0');
		context.globalAlpha = 1;
		context.strokeStyle = glow;
		context.lineWidth = 2;
		context.beginPath();
		context.moveTo(tailX, tailY);
		context.lineTo(x, y);
		context.stroke();
		// Four engraved points.
		const arm = 5 + eased * 6;
		context.fillStyle = '#fff4e0';
		context.beginPath();
		for (let i = 0; i < 8; i++) {
			const angle = (i / 8) * Math.PI * 2;
			const length = i % 2 ? arm * 0.2 : arm;
			context.lineTo(x + Math.cos(angle) * length, y + Math.sin(angle) * length);
		}
		context.fill();
	}
	context.globalAlpha = 1;
	context.globalCompositeOperation = 'destination-out';
	// Keep the words readable.
	context.save();
	context.translate(copy.x + copy.width / 2, copy.y + copy.height / 2);
	context.scale(copy.width * 0.78, copy.height * 0.95);
	const shade = context.createRadialGradient(0, 0, 0.35, 0, 0, 1);
	shade.addColorStop(0, 'rgb(0 0 0 / 82%)');
	shade.addColorStop(1, 'rgb(0 0 0 / 0)');
	context.fillStyle = shade;
	context.fillRect(-1, -1, 2, 2);
	context.restore();
	// The cliffs and the sea stand in front of the sky.
	context.beginPath();
	context.moveTo(0, height);
	SKYLINE.forEach((share, index) =>
		context.lineTo((index / (SKYLINE.length - 1)) * width, art.top + share * art.height)
	);
	context.lineTo(width, height);
	context.closePath();
	context.fillStyle = '#000';
	context.fill();
	context.globalCompositeOperation = 'source-over';
}
