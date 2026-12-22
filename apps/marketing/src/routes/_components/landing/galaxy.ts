/** A slow spiral galaxy of square dots, drawn at one pixel per cell. */
const INKS = ['#fff4e0', '#ffc56b', '#ff8a2a', '#c3a2ff', '#6ea8ff'];
const ARMS = 2;
/** Radians per second. One turn takes about two minutes. */
const TURN = 0.05;

interface Star {
	radius: number;
	angle: number;
	/** Height above the disc. */
	lift: number;
	ink: string;
	size: number;
	twinkle: number;
	/** Where the star flies in from. */
	fromX: number;
	fromY: number;
}

const random = (seed: number) => {
	const value = Math.sin(seed * 127.1 + 11.7) * 43758.5453;
	return value - Math.floor(value);
};
const bell = (seed: number) => (random(seed) + random(seed + 0.31) + random(seed + 0.67)) / 1.5 - 1;

/** `count` stars, always the same ones, so a new star only adds a dot. */
export function createStars(count: number): Star[] {
	return Array.from({ length: count }, (_, index) => {
		const seed = index + 1;
		const kind = random(seed);
		const core = kind < 0.24;
		const drifting = kind > 0.88;
		const radius = core
			? Math.abs(bell(seed + 0.1)) * 0.24
			: 0.12 + 0.88 * Math.pow(random(seed + 0.2), 0.72);
		const arm = ((index % ARMS) / ARMS) * Math.PI * 2;
		const angle =
			core || drifting
				? random(seed + 0.4) * Math.PI * 2
				: arm + Math.log(radius / 0.1) * 2.3 + bell(seed + 0.5) * (0.85 - radius * 0.3);
		const heat = Math.min(4, Math.floor(radius * 4.4 + random(seed + 0.6) * 1.5));
		const bright = random(seed + 0.8);
		return {
			radius,
			angle,
			lift: bell(seed + 0.9) * (core ? 0.1 : 0.025),
			ink: INKS[bright > 0.93 ? 0 : heat] ?? INKS[0] ?? '#fff',
			size: bright > 0.94 ? 3 : bright > 0.36 ? 2 : 1,
			twinkle: random(seed + 0.95) * 40,
			fromX: bell(seed + 1.3) * 2.2,
			fromY: bell(seed + 1.7) * 2.2
		};
	});
}

export interface GalaxyView {
	/** Seconds. */
	time: number;
	/** How many stars have arrived, as a share of all of them. */
	arrived: number;
	/** Pointer tilt, each from -1 to 1. */
	lean: [number, number];
	/** 0 to 1: the visitor's own star flying in from the button. */
	wish: number;
}

export function drawGalaxy(
	context: CanvasRenderingContext2D,
	stars: Star[],
	{ time, arrived, lean, wish }: GalaxyView
) {
	const { width, height } = context.canvas;
	context.clearRect(0, 0, width, height);
	const scale = Math.min(width * 0.54, height * 0.72);
	const [centerX, centerY] = [width * 0.5, height * 0.47];
	const flat = 0.44 + lean[1] * 0.1;
	const roll = -0.42 + lean[0] * 0.08;
	const [cos, sin] = [Math.cos(roll), Math.sin(roll)];
	const place = (radius: number, angle: number, lift: number): [number, number] => {
		const x = Math.cos(angle) * radius;
		const y = Math.sin(angle) * radius * flat - lift;
		return [x * cos - y * sin, x * sin + y * cos];
	};
	stars.forEach((star, index) => {
		// Stars arrive in the order they were given.
		const due = index / stars.length;
		const t = Math.min(1, Math.max(0, (arrived * 1.35 - due) / 0.35));
		if (t <= 0) return;
		const eased = 1 - Math.pow(1 - t, 3);
		let [x, y] = place(star.radius, star.angle - time * TURN, star.lift);
		x += (star.fromX - x) * (1 - eased);
		y += (star.fromY - y) * (1 - eased);
		// A few blink off for a moment, one cell at a time.
		const size =
			star.size > 1 && Math.sin(time * 1.4 + star.twinkle) > 0.94 ? star.size - 1 : star.size;
		context.fillStyle = star.ink;
		context.fillRect(Math.round(centerX + x * scale), Math.round(centerY + y * scale), size, size);
	});
	if (wish <= 0) return;
	const [x, y] = place(0.98, 2.5, 0);
	const [endX, endY] = [centerX + x * scale, centerY + y * scale];
	const [startX, startY] = [-width * 0.12, height * 0.62];
	context.fillStyle = INKS[0] ?? '#fff';
	for (let tail = 0; tail < 18; tail++) {
		const t = Math.max(0, wish - tail * 0.022);
		if (wish >= 1 && tail) break;
		const eased = 1 - Math.pow(1 - t, 2);
		const px = Math.round(startX + (endX - startX) * eased);
		const py = Math.round(
			startY + (endY - startY) * eased - Math.sin(eased * Math.PI) * height * 0.16
		);
		if (tail) {
			if (tail % 2) context.fillRect(px, py, 1, 1);
			continue;
		}
		const arm = wish >= 1 ? 4 + Math.round(1.5 + 1.5 * Math.sin(time * 5)) : 2;
		context.fillRect(px - arm, py, arm * 2 + 1, 1);
		context.fillRect(px, py - arm, 1, arm * 2 + 1);
		context.fillRect(px - 1, py - 1, 3, 3);
	}
}
