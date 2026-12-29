import { buildCurvesLut } from './curves';
import type { EditorColorRenderEffect } from './rendering';

const SUPPORTED_EFFECTS = new Set([
	'gpu-brightness',
	'gpu-exposure',
	'gpu-contrast',
	'gpu-saturation',
	'gpu-vibrance',
	'gpu-hue-shift',
	'gpu-temperature',
	'gpu-color-wheels',
	'gpu-curves'
]);

function numberParam(effect: EditorColorRenderEffect, name: string, fallback: number): number {
	const value = Number(effect.params[name] ?? fallback);
	return Number.isFinite(value) ? value : fallback;
}

/** Exact Canvas2D fallback for the shared grade effects used by still images. */
export function renderColorEffectsWithCanvas2D(
	canvas: HTMLCanvasElement,
	source: TexImageSource,
	width: number,
	height: number,
	effects: readonly EditorColorRenderEffect[]
): boolean {
	if (effects.some((effect) => !SUPPORTED_EFFECTS.has(effect.effectId))) return false;
	if (canvas.width !== width) canvas.width = width;
	if (canvas.height !== height) canvas.height = height;
	const context = canvas.getContext('2d', { willReadFrequently: true });
	if (!context) return false;
	context.clearRect(0, 0, width, height);
	try {
		if (source instanceof ImageData) {
			if (source.width === width && source.height === height) {
				if (effects.length === 0) {
					context.putImageData(source, 0, 0);
					return true;
				}
				const copy = new ImageData(new Uint8ClampedArray(source.data), width, height);
				applyColorEffectsToPixels(copy.data, effects);
				context.putImageData(copy, 0, 0);
				return true;
			}
			const sourceCanvas = document.createElement('canvas');
			sourceCanvas.width = source.width;
			sourceCanvas.height = source.height;
			try {
				const sourceContext = sourceCanvas.getContext('2d');
				if (!sourceContext) return false;
				sourceContext.putImageData(source, 0, 0);
				context.drawImage(sourceCanvas, 0, 0, width, height);
			} finally {
				sourceCanvas.width = sourceCanvas.height = 0;
			}
		} else {
			context.drawImage(source, 0, 0, width, height);
		}
		if (effects.length === 0) return true;
		const frame = context.getImageData(0, 0, width, height);
		applyColorEffectsToPixels(frame.data, effects);
		context.putImageData(frame, 0, 0);
		return true;
	} catch {
		return false;
	}
}

/**
 * CPU implementation of the canonical effect parameters.
 *
 * Channels are quantized after each effect, matching the inline GPU color batch.
 */
export function applyColorEffectsToPixels(
	pixels: Uint8ClampedArray,
	effects: readonly EditorColorRenderEffect[]
): void {
	if (effects.length === 0) return;
	let lutR: Uint8Array | null = null;
	let lutG: Uint8Array | null = null;
	let lutB: Uint8Array | null = null;
	for (const effect of effects) {
		if (CHANNEL_EFFECTS.has(effect.effectId)) {
			const transform = prepareColorTransform(effect);
			if (!transform) continue;
			// Each channel starts as a byte and is quantized after every effect.
			// Compose those exact byte mappings before touching the full image.
			const prevR = lutR;
			const prevG = lutG;
			const prevB = lutB;
			lutR = new Uint8Array(256);
			lutG = new Uint8Array(256);
			lutB = new Uint8Array(256);
			for (let value = 0; value < 256; value++) {
				const [red, green, blue] = transform(
					(prevR ? prevR[value] : value) / 255,
					(prevG ? prevG[value] : value) / 255,
					(prevB ? prevB[value] : value) / 255
				);
				lutR[value] = quantize(red);
				lutG[value] = quantize(green);
				lutB[value] = quantize(blue);
			}
			continue;
		}
		if (!SUPPORTED_EFFECTS.has(effect.effectId)) continue;
		if (lutR && lutG && lutB) {
			applyChannelLookup(pixels, lutR, lutG, lutB);
			lutR = lutG = lutB = null;
		}
		applyCrossChannelEffect(pixels, effect);
	}
	if (lutR && lutG && lutB) applyChannelLookup(pixels, lutR, lutG, lutB);
}

const CHANNEL_EFFECTS = new Set([
	'gpu-brightness',
	'gpu-exposure',
	'gpu-contrast',
	'gpu-temperature',
	'gpu-curves'
]);

/** True when every effect in the chain transforms R, G and B independently (1D LUT exact). */
export function areChannelOnlyColorEffects(effects: readonly EditorColorRenderEffect[]): boolean {
	return effects.every((effect) => CHANNEL_EFFECTS.has(effect.effectId));
}

type ColorTransform = (
	red: number,
	green: number,
	blue: number
) => readonly [number, number, number];

function applyChannelLookup(
	pixels: Uint8ClampedArray,
	lutR: Uint8Array,
	lutG: Uint8Array,
	lutB: Uint8Array
): void {
	for (let index = 0; index < pixels.length; index += 4) {
		pixels[index] = lutR[pixels[index]];
		pixels[index + 1] = lutG[pixels[index + 1]];
		pixels[index + 2] = lutB[pixels[index + 2]];
	}
}

function applyCrossChannelEffect(pixels: Uint8ClampedArray, effect: EditorColorRenderEffect): void {
	const inv255 = 1 / 255;
	switch (effect.effectId) {
		case 'gpu-saturation': {
			const amount = numberParam(effect, 'amount', 1);
			for (let index = 0; index < pixels.length; index += 4) {
				const red = pixels[index] * inv255;
				const green = pixels[index + 1] * inv255;
				const blue = pixels[index + 2] * inv255;
				const gray = red * 0.299 + green * 0.587 + blue * 0.114;
				pixels[index] = quantize(gray + (red - gray) * amount);
				pixels[index + 1] = quantize(gray + (green - gray) * amount);
				pixels[index + 2] = quantize(gray + (blue - gray) * amount);
			}
			return;
		}
		case 'gpu-vibrance': {
			const amount = numberParam(effect, 'amount', 0);
			for (let index = 0; index < pixels.length; index += 4) {
				const red = pixels[index] * inv255;
				const green = pixels[index + 1] * inv255;
				const blue = pixels[index + 2] * inv255;
				const maximum = red > green ? (red > blue ? red : blue) : green > blue ? green : blue;
				const minimum = red < green ? (red < blue ? red : blue) : green < blue ? green : blue;
				const factor = 1 + amount * (1 - (maximum - minimum) / (maximum + 0.001));
				const gray = red * 0.299 + green * 0.587 + blue * 0.114;
				pixels[index] = quantize(gray + (red - gray) * factor);
				pixels[index + 1] = quantize(gray + (green - gray) * factor);
				pixels[index + 2] = quantize(gray + (blue - gray) * factor);
			}
			return;
		}
		case 'gpu-hue-shift': {
			const shift = numberParam(effect, 'shift', 0);
			for (let index = 0; index < pixels.length; index += 4) {
				const red = pixels[index] * inv255;
				const green = pixels[index + 1] * inv255;
				const blue = pixels[index + 2] * inv255;
				const maximum = red > green ? (red > blue ? red : blue) : green > blue ? green : blue;
				const minimum = red < green ? (red < blue ? red : blue) : green < blue ? green : blue;
				const delta = maximum - minimum;
				let hue = 0;
				if (delta > 0) {
					if (maximum === red) hue = ((green - blue) / delta) % 6;
					else if (maximum === green) hue = (blue - red) / delta + 2;
					else hue = (red - green) / delta + 4;
					hue /= 6;
				}
				const saturation = maximum === 0 ? 0 : delta / maximum;
				const shifted = (((hue + shift) % 1) + 1) % 1;
				const scaled = shifted * 6;
				const sector = Math.floor(scaled);
				const fraction = scaled - sector;
				const low = maximum * (1 - saturation);
				const falling = maximum * (1 - fraction * saturation);
				const rising = maximum * (1 - (1 - fraction) * saturation);
				let outR: number;
				let outG: number;
				let outB: number;
				switch (sector % 6) {
					case 0:
						outR = maximum;
						outG = rising;
						outB = low;
						break;
					case 1:
						outR = falling;
						outG = maximum;
						outB = low;
						break;
					case 2:
						outR = low;
						outG = maximum;
						outB = rising;
						break;
					case 3:
						outR = low;
						outG = falling;
						outB = maximum;
						break;
					case 4:
						outR = rising;
						outG = low;
						outB = maximum;
						break;
					default:
						outR = maximum;
						outG = low;
						outB = falling;
						break;
				}
				pixels[index] = quantize(outR);
				pixels[index + 1] = quantize(outG);
				pixels[index + 2] = quantize(outB);
			}
			return;
		}
		case 'gpu-color-wheels': {
			applyColorWheelsPixels(pixels, effect);
			return;
		}
		default:
			return;
	}
}

function applyColorWheelsPixels(pixels: Uint8ClampedArray, effect: EditorColorRenderEffect): void {
	const inv255 = 1 / 255;
	const bands = (['shadows', 'midtones', 'highlights', 'offset'] as const).flatMap((band) => {
		const amount = numberParam(effect, `${band}Amount`, 0);
		if (amount < 0.001) return [];
		const tint = hsvToRgb(numberParam(effect, `${band}Hue`, 0) / 360, 1, 1);
		return [
			{
				kind: band === 'shadows' ? 0 : band === 'midtones' ? 1 : band === 'highlights' ? 2 : 3,
				red: (tint[0] - 1) * amount,
				green: (tint[1] - 1) * amount,
				blue: (tint[2] - 1) * amount
			}
		];
	});
	const lift = numberParam(effect, 'lift', 0) + numberParam(effect, 'offset', 0);
	const gain = numberParam(effect, 'gain', 1);
	const exponent = 1 / Math.max(0.05, numberParam(effect, 'gamma', 1));
	const shadows = numberParam(effect, 'shadows', 0) / 100;
	const highlights = numberParam(effect, 'highlights', 0) / 100;
	const hasExponent = exponent !== 1;
	const hasBands = bands.length > 0;
	for (let index = 0; index < pixels.length; index += 4) {
		let red = pixels[index] * inv255;
		let green = pixels[index + 1] * inv255;
		let blue = pixels[index + 2] * inv255;
		const luma = red * 0.299 + green * 0.587 + blue * 0.114;
		const shadowT = luma <= 0 ? 0 : luma >= 0.5 ? 1 : luma * 2;
		const shadowMask = 1 - shadowT * shadowT * (3 - 2 * shadowT);
		const highlightT = luma <= 0.5 ? 0 : luma >= 1 ? 1 : (luma - 0.5) * 2;
		const highlightMask = highlightT * highlightT * (3 - 2 * highlightT);
		if (hasBands) {
			const midtoneMask = 1 - shadowMask - highlightMask;
			for (let b = 0; b < bands.length; b++) {
				const tint = bands[b];
				const mask =
					tint.kind === 0
						? shadowMask
						: tint.kind === 1
							? midtoneMask
							: tint.kind === 2
								? highlightMask
								: 1;
				red *= 1 + tint.red * mask;
				green *= 1 + tint.green * mask;
				blue *= 1 + tint.blue * mask;
			}
		}
		const adjustment = shadows * shadowMask + highlights * highlightMask;
		red = (red + lift) * gain;
		green = (green + lift) * gain;
		blue = (blue + lift) * gain;
		if (red < 0) red = 0;
		if (green < 0) green = 0;
		if (blue < 0) blue = 0;
		if (hasExponent) {
			red **= exponent;
			green **= exponent;
			blue **= exponent;
		}
		pixels[index] = quantize(red + adjustment);
		pixels[index + 1] = quantize(green + adjustment);
		pixels[index + 2] = quantize(blue + adjustment);
	}
}

function prepareColorTransform(effect: EditorColorRenderEffect): ColorTransform | null {
	switch (effect.effectId) {
		case 'gpu-brightness': {
			const amount = numberParam(effect, 'amount', 0);
			return (red, green, blue) => [red + amount, green + amount, blue + amount];
		}
		case 'gpu-exposure': {
			const multiplier = 2 ** numberParam(effect, 'exposure', 0);
			const offset = numberParam(effect, 'offset', 0);
			const exponent = 1 / Math.max(0.05, numberParam(effect, 'gamma', 1));
			return (red, green, blue) => [
				Math.max(0, red * multiplier + offset) ** exponent,
				Math.max(0, green * multiplier + offset) ** exponent,
				Math.max(0, blue * multiplier + offset) ** exponent
			];
		}
		case 'gpu-contrast': {
			const amount = numberParam(effect, 'amount', 1);
			return (red, green, blue) => [
				(red - 0.5) * amount + 0.5,
				(green - 0.5) * amount + 0.5,
				(blue - 0.5) * amount + 0.5
			];
		}
		case 'gpu-temperature': {
			const temperature = numberParam(effect, 'temperature', 0);
			const tint = numberParam(effect, 'tint', 0);
			return (red, green, blue) => [
				red + (temperature * 0.1 + tint * 0.05),
				green - tint * 0.1,
				blue + (-temperature * 0.1 + tint * 0.05)
			];
		}
		case 'gpu-curves': {
			const lookup = buildCurvesLut(effect.params);
			return (red, green, blue) => [
				lookup[quantize(red) * 4] / 255,
				lookup[quantize(green) * 4 + 1] / 255,
				lookup[quantize(blue) * 4 + 2] / 255
			];
		}
		default:
			return null;
	}
}

function hsvToRgb(hue: number, saturation: number, value: number) {
	const sector = Math.floor(hue * 6);
	const fraction = hue * 6 - sector;
	const low = value * (1 - saturation);
	const falling = value * (1 - fraction * saturation);
	const rising = value * (1 - (1 - fraction) * saturation);
	switch (sector % 6) {
		case 0:
			return [value, rising, low] as const;
		case 1:
			return [falling, value, low] as const;
		case 2:
			return [low, value, rising] as const;
		case 3:
			return [low, falling, value] as const;
		case 4:
			return [rising, low, value] as const;
		default:
			return [value, low, falling] as const;
	}
}

function quantize(value: number): number {
	return Math.round(Math.max(0, Math.min(1, value)) * 255);
}
