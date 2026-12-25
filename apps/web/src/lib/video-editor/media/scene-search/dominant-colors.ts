// Ported from FreeCut (MIT).
/**
 * Cheap dominant-color extractor that turns a scene thumbnail into
 * either a short English phrase ("warm orange, teal, near black")
 * for embedding context, or a structural Lab palette for exact
 * color-query ranking - we run one pass and emit both.
 *
 * Runs in ~5-15 ms per thumbnail on a downsampled 64×64 grid - much
 * cheaper than k-means. Quantizes each pixel into a 4×4×4 RGB bucket
 * (64 bins total), takes the most populated ones, and reports either
 * a label string or the Lab + weight tuple. Lab coordinates use
 * D65 sRGB as the source and are the canonical input for ∆E queries.
 */

import { rgbToLab } from './lab-color';

const SAMPLE_SIZE = 64;
const TOP_COLOR_COUNT = 4; // one more than the phrase variant - palette ranking benefits from extra context
const MIN_BIN_FRACTION = 0.04; // ignore colors that cover <4% of the frame

/**
 * Structural entry in a scene's dominant color palette. Stored
 * per-caption and queried at rank time via ∆E 2000 against user
 * color terms.
 */
export interface PaletteEntry {
	/** CIELAB components; `l` ∈ [0, 100], `a`/`b` ≈ [-128, 128]. */
	l: number;
	a: number;
	b: number;
	/** 0–1 fraction of thumbnail pixels assigned to this bin. */
	weight: number;
}

interface BinEntry {
	count: number;
	rSum: number;
	gSum: number;
	bSum: number;
}

export interface HslColor {
	h: number;
	s: number;
	l: number;
}

function rgbToHsl(r: number, g: number, b: number): HslColor {
	const rf = r / 255;
	const gf = g / 255;
	const bf = b / 255;
	const max = Math.max(rf, gf, bf);
	const min = Math.min(rf, gf, bf);
	const l = (max + min) / 2;
	let h = 0;
	let s = 0;
	if (max !== min) {
		const delta = max - min;
		s = l > 0.5 ? delta / (2 - max - min) : delta / (max + min);
		switch (max) {
			case rf:
				h = (gf - bf) / delta + (gf < bf ? 6 : 0);
				break;
			case gf:
				h = (bf - rf) / delta + 2;
				break;
			default:
				h = (rf - gf) / delta + 4;
				break;
		}
		h *= 60;
	}
	return { h, s: s * 100, l: l * 100 };
}

function hueLabel(hue: number): string {
	// 8-way hue wheel - generic enough that a query like "orange sky"
	// reliably hits thumbs with warm sunset tones, specific enough that
	// "green" doesn't collapse into "yellow-green".
	if (hue < 15 || hue >= 345) return 'red';
	if (hue < 40) return 'orange';
	if (hue < 65) return 'yellow';
	if (hue < 95) return 'yellow green';
	if (hue < 165) return 'green';
	if (hue < 200) return 'teal';
	if (hue < 255) return 'blue';
	if (hue < 285) return 'purple';
	if (hue < 345) return 'pink';
	return 'red';
}

function colorLabel(r: number, g: number, b: number): string {
	const { h, s, l } = rgbToHsl(r, g, b);
	if (l < 12) return 'near black';
	if (l > 92) return 'near white';
	if (s < 12) {
		if (l < 35) return 'dark gray';
		if (l < 65) return 'gray';
		return 'light gray';
	}
	const hue = hueLabel(h);
	if (l < 25) return `dark ${hue}`;
	if (l > 75) return `light ${hue}`;
	if (l < 45 && s > 40) return `deep ${hue}`;
	if (s > 70 && l > 50 && (hue === 'orange' || hue === 'red' || hue === 'yellow')) {
		return `warm ${hue}`;
	}
	return hue;
}

interface ExtractedColors {
	/** Human-readable phrase for the embedding input. */
	phrase: string;
	/** Lab+weight entries ranked by coverage, ready to ∆E against. */
	palette: PaletteEntry[];
}

let sampleCanvas: OffscreenCanvas | null = null;
let sampleContext: OffscreenCanvasRenderingContext2D | null = null;

function getSampleContext(): OffscreenCanvasRenderingContext2D | null {
	if (!sampleContext) {
		sampleCanvas = new OffscreenCanvas(SAMPLE_SIZE, SAMPLE_SIZE);
		sampleContext = sampleCanvas.getContext('2d', { willReadFrequently: true });
	}
	return sampleContext;
}

function labToSrgbByte(linear: number): number {
	const clamped = Math.min(1, Math.max(0, linear));
	const gamma = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
	return Math.round(Math.min(255, Math.max(0, gamma * 255)));
}

function labInvF(t: number): number {
	const t3 = t * t * t;
	return t3 > 216 / 24389 ? t3 : (116 * t - 16) / (24389 / 27);
}

/** Rebuild a human-readable color phrase from a saved Lab palette without re-decoding JPEGs. */
export function paletteToColorPhrase(palette: readonly PaletteEntry[]): string {
	const labels: string[] = [];
	const seen = new Set<string>();
	for (const entry of palette) {
		const fy = (entry.l + 16) / 116;
		const fx = fy + entry.a / 500;
		const fz = fy - entry.b / 200;
		const x = 0.95047 * labInvF(fx);
		const y = 1.0 * labInvF(fy);
		const z = 1.08883 * labInvF(fz);
		const r = labToSrgbByte(x * 3.2404542 - y * 1.5371385 - z * 0.4985314);
		const g = labToSrgbByte(-x * 0.969266 + y * 1.8760108 + z * 0.041556);
		const b = labToSrgbByte(x * 0.0556434 - y * 0.2040259 + z * 1.0572252);
		const label = colorLabel(r, g, b);
		if (!seen.has(label)) {
			seen.add(label);
			labels.push(label);
		}
	}
	return labels.join(', ');
}

/** Extract dominant colors directly from a canvas or bitmap without a JPEG round-trip. */
export function extractDominantColorsFromImageSource(source: CanvasImageSource): ExtractedColors {
	const context = getSampleContext();
	if (!context) return { phrase: '', palette: [] };
	context.drawImage(source, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
	const { data } = context.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);

	const bins = new Map<number, BinEntry>();
	const totalPixels = data.length / 4;
	for (let i = 0; i < data.length; i += 4) {
		const r = data[i]!;
		const g = data[i + 1]!;
		const b = data[i + 2]!;
		const key = ((r >> 6) << 4) | ((g >> 6) << 2) | (b >> 6);
		const bin = bins.get(key);
		if (bin) {
			bin.count += 1;
			bin.rSum += r;
			bin.gSum += g;
			bin.bSum += b;
		} else {
			bins.set(key, { count: 1, rSum: r, gSum: g, bSum: b });
		}
	}

	const ranked = [...bins.values()]
		.filter((bin) => bin.count / totalPixels >= MIN_BIN_FRACTION)
		.sort((a, b) => b.count - a.count)
		.slice(0, TOP_COLOR_COUNT);

	const labels: string[] = [];
	const seenLabels = new Set<string>();
	const palette: PaletteEntry[] = [];

	for (const bin of ranked) {
		const r = Math.round(bin.rSum / bin.count);
		const g = Math.round(bin.gSum / bin.count);
		const b = Math.round(bin.bSum / bin.count);

		const label = colorLabel(r, g, b);
		if (!seenLabels.has(label)) {
			seenLabels.add(label);
			labels.push(label);
		}

		const lab = rgbToLab(r, g, b);
		palette.push({
			l: Number(lab.l.toFixed(2)),
			a: Number(lab.a.toFixed(2)),
			b: Number(lab.b.toFixed(2)),
			weight: Number((bin.count / totalPixels).toFixed(3))
		});
	}

	return { phrase: labels.join(', '), palette };
}

/**
 * One-pass dominant-color extraction. Returns both the labeled
 * phrase (for the transformer-visible COLORS: line) and the
 * structural Lab palette (for ∆E color-query ranking).
 */
export async function extractDominantColors(blob: Blob): Promise<ExtractedColors> {
	let bitmap: ImageBitmap | null = null;
	try {
		bitmap = await createImageBitmap(blob);
	} catch {
		return { phrase: '', palette: [] };
	}
	try {
		return extractDominantColorsFromImageSource(bitmap);
	} finally {
		bitmap.close();
	}
}
