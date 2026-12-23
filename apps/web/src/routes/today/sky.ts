import { ditherThreshold } from '@openpost/dither';

export type SkyPhase = 'night' | 'dawn' | 'day' | 'dusk';

const SUNRISE = 6.5 * 60;
const SUNSET = 19 * 60;

export interface Sky {
	phase: SkyPhase;
	/** How far the sun or the moon is along its way, from 0 to 1. */
	along: number;
}

export function skyAt(minutes: number): Sky {
	const up = minutes >= SUNRISE && minutes < SUNSET;
	if (up) {
		const along = (minutes - SUNRISE) / (SUNSET - SUNRISE);
		return { phase: along < 0.16 ? 'dawn' : along > 0.84 ? 'dusk' : 'day', along };
	}
	const night = 24 * 60 - SUNSET + SUNRISE;
	const since = (minutes - SUNSET + 24 * 60) % (24 * 60);
	return { phase: 'night', along: since / night };
}

export type Greeting = 'morning' | 'afternoon' | 'evening';

export function greetingAt(minutes: number): Greeting {
	if (minutes >= 5 * 60 && minutes < 12 * 60) return 'morning';
	return minutes >= 12 * 60 && minutes < 18 * 60 ? 'afternoon' : 'evening';
}

/** Where the sun or the moon stands, as fractions of the band. It keeps to the end the words leave free. */
export function lightAt({ phase, along }: Sky, narrow: boolean) {
	const from = narrow ? 0.62 : 0.5;
	const height = Math.sin(Math.PI * along);
	return {
		x: from + (0.94 - from) * along,
		y: phase === 'night' ? 0.66 - 0.34 * height : 0.86 - 0.5 * height
	};
}

export type Ink = readonly [number, number, number];

export interface SkyInks {
	/** The sun, and the warmth around it. */
	light: Ink;
	/** The air. */
	air: Ink;
	/** The moon and the stars. */
	star: Ink;
}

const smooth = (from: number, to: number, value: number) => {
	const t = Math.min(1, Math.max(0, (value - from) / (to - from)));
	return t * t * (3 - 2 * t);
};

/** A fixed scatter, so the stars stay where they are from one minute to the next. */
const scatter = (x: number, y: number) => {
	const value = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
	return value - Math.floor(value);
};

/**
 * Paints the band into cells. `words` is the box of the greeting in cells: no ink falls there,
 * so the text always stands on the page's own colour.
 */
export function paintSky(
	pixels: Uint8ClampedArray,
	width: number,
	height: number,
	sky: Sky,
	inks: SkyInks,
	words: { right: number; top: number; bottom: number }
): void {
	const light = lightAt(sky, width < 320);
	const lightX = light.x * width;
	const lightY = light.y * height;
	const radius = Math.max(8, height * 0.17);
	const low = sky.phase === 'dawn' || sky.phase === 'dusk';
	const night = sky.phase === 'night';
	for (let y = 0; y < height; y++) {
		const v = y / height;
		for (let x = 0; x < width; x++) {
			const beside = Math.max(0, x - words.right);
			const above = Math.max(0, words.top - y, y - words.bottom);
			const clear = smooth(4, 70, Math.hypot(beside, above * 2.4));
			if (!clear) continue;
			const distance = Math.hypot(x - lightX, y - lightY);
			const threshold = ditherThreshold(x, y);
			let ink: Ink | undefined;
			if (distance <= radius) {
				// The moon is a crescent: a second disc takes a bite out of it.
				const bitten =
					night &&
					Math.hypot(x - lightX + radius * 0.5, y - lightY + radius * 0.28) < radius * 0.86;
				if (!bitten) ink = night ? inks.star : inks.light;
			}
			if (!ink && night && v < 0.86 && clear > 0.6 && scatter(x, y) > 0.9975) ink = inks.star;
			if (!ink) {
				const halo = Math.exp(-(distance - radius) / (height * (low ? 0.62 : 0.24)));
				const horizon = low ? v ** 2.2 * 0.62 * Math.exp(-Math.abs(x - lightX) / (width * 0.3)) : 0;
				const warm = night ? 0 : Math.min(0.85, halo * (low ? 0.62 : 0.5) + horizon);
				if (warm * clear > threshold) ink = inks.light;
				else {
					const air = night ? 0.05 + 0.23 * (1 - v) : low ? 0.26 * (1 - v) : 0.04 + 0.19 * (1 - v);
					// A second reading of the pattern keeps the two inks from landing on the same cells.
					if (air * clear > ditherThreshold(x + 2, y + 1)) ink = inks.air;
				}
			}
			if (!ink) continue;
			const at = (y * width + x) * 4;
			pixels[at] = ink[0];
			pixels[at + 1] = ink[1];
			pixels[at + 2] = ink[2];
			pixels[at + 3] = 255;
		}
	}
}

function hue([r, g, b]: Ink) {
	const max = Math.max(r, g, b);
	const min = Math.min(r, g, b);
	const strength = max - min;
	if (!strength) return { angle: 0, strength };
	const sector =
		max === r
			? ((g - b) / strength + 6) % 6
			: max === g
				? (b - r) / strength + 2
				: (r - g) / strength + 4;
	return { angle: sector * 60, strength };
}

/** The theme's own colour closest to what the sky needs. */
export function nearestInk(inks: readonly Ink[], angle: number): Ink {
	const away = (ink: Ink) => {
		const own = hue(ink);
		const turn = Math.abs(own.angle - angle);
		return own.strength < 24 ? 400 : Math.min(turn, 360 - turn);
	};
	return [...inks].sort((a, b) => away(a) - away(b))[0] ?? [128, 128, 128];
}
