import type { TimelineItem } from '../project/types';
import type { LaidOutLine, LaidOutRun } from '../typography/text-block-layout';
import { applyCanvasLetterSpacing } from '../typography/text-measurer';
import { resolveSpanStyles, resolveTextStyle } from '../typography/text-style';
import {
	DISC_COLORS,
	timerTiming,
	timerValue,
	type TextRasterContext,
	type TimerSettings
} from './timer';

const TAU = Math.PI * 2;
/** Like a second hand: a full turn takes a minute, and a countdown ends at 12 o'clock. */
const KNOB_RADIANS_PER_SECOND = TAU / 60;
/** Radii and widths as fractions of the disc's diameter. */
const BEZEL_RADIUS = 0.452;
const BODY_RADIUS = 0.432;
const KNOB_ORBIT = 0.462;
const KNOB_RADIUS = 0.066;
const DIGITS_WIDTH = 0.68;

const STATIC_CACHE_LIMIT = 8;
const DIGIT_LAYOUT_CACHE_LIMIT = 32;

type SpriteCanvas = OffscreenCanvas | HTMLCanvasElement;

interface DiscFaceEntry {
	canvas: SpriteCanvas;
	size: number;
}

interface KnobSpriteEntry {
	canvas: SpriteCanvas;
	centerOffset: number;
}

const discFaceCache = new Map<string, DiscFaceEntry>();
const knobSpriteCache = new Map<string, KnobSpriteEntry>();
const discDigitLayoutCache = new Map<string, LaidOutLine[]>();

function createSpriteCanvas(width: number, height: number): SpriteCanvas | null {
	if (typeof OffscreenCanvas === 'function') return new OffscreenCanvas(width, height);
	if (typeof document !== 'undefined') {
		const canvas = document.createElement('canvas');
		canvas.width = width;
		canvas.height = height;
		return canvas;
	}
	return null;
}

export function spriteContext(canvas: SpriteCanvas): TextRasterContext | null {
	return canvas instanceof OffscreenCanvas ? canvas.getContext('2d') : canvas.getContext('2d');
}

/**
 * Exports draw timers in memory, where a sprite on the GPU would be read back at every draw. The
 * sprite is painted like in the preview and read back once: the two smooth round edges differently.
 */
export function finishedSprite(canvas: SpriteCanvas): SpriteCanvas {
	if (typeof document !== 'undefined') return canvas;
	const copy = new OffscreenCanvas(canvas.width, canvas.height);
	const context = copy.getContext('2d', { willReadFrequently: true });
	if (!context) return canvas;
	context.drawImage(canvas, 0, 0);
	return copy;
}

function setBoundedCache<K, V>(cache: Map<K, V>, key: K, value: V, limit: number): void {
	if (cache.has(key)) cache.delete(key);
	cache.set(key, value);
	if (cache.size > limit) {
		const oldest = cache.keys().next().value;
		if (oldest !== undefined) cache.delete(oldest);
	}
}

function circle(context: TextRasterContext, x: number, y: number, radius: number): void {
	context.beginPath();
	context.arc(x, y, radius, 0, TAU);
}

function paintDiscFaceGeometry(
	context: TextRasterContext,
	ringColor: string,
	bodyColor: string,
	x: number,
	y: number,
	size: number
): void {
	context.save();
	circle(context, x, y, size / 2);
	context.fillStyle = ringColor;
	context.fill();
	circle(context, x, y, size / 2);
	context.clip();

	// The raised face throws a soft shadow onto the ring, down and to the right.
	const drop = size * 0.02;
	const shade = context.createRadialGradient(
		x + drop,
		y + drop,
		size * (BEZEL_RADIUS - 0.012),
		x + drop,
		y + drop,
		size * 0.488
	);
	shade.addColorStop(0, 'rgba(0, 0, 0, 0.5)');
	shade.addColorStop(1, 'rgba(0, 0, 0, 0)');
	context.fillStyle = shade;
	context.fillRect(x - size / 2, y - size / 2, size, size);

	const bezel = context.createLinearGradient(
		x - size * 0.32,
		y - size * 0.32,
		x + size * 0.32,
		y + size * 0.32
	);
	bezel.addColorStop(0, '#8f8f8f');
	bezel.addColorStop(0.35, '#d2d2d2');
	bezel.addColorStop(0.6, '#a2a2a2');
	bezel.addColorStop(1, '#757575');
	context.fillStyle = bezel;
	circle(context, x, y, size * BEZEL_RADIUS);
	context.fill();

	context.fillStyle = bodyColor;
	circle(context, x, y, size * BODY_RADIUS);
	context.fill();
	const recess = context.createRadialGradient(
		x,
		y,
		size * (BODY_RADIUS - 0.03),
		x,
		y,
		size * BODY_RADIUS
	);
	recess.addColorStop(0, 'rgba(0, 0, 0, 0)');
	recess.addColorStop(1, 'rgba(0, 0, 0, 0.16)');
	context.fillStyle = recess;
	context.fill();
	context.restore();
}

function getCachedDiscFace(
	size: number,
	ringColor: string,
	bodyColor: string
): DiscFaceEntry | null {
	const pixelSize = Math.max(1, Math.ceil(size));
	const key = `${pixelSize}|${ringColor}|${bodyColor}`;
	const cached = discFaceCache.get(key);
	if (cached) return cached;
	const canvas = createSpriteCanvas(pixelSize, pixelSize);
	const ctx = canvas && spriteContext(canvas);
	if (!canvas || !ctx) return null;
	paintDiscFaceGeometry(ctx, ringColor, bodyColor, pixelSize / 2, pixelSize / 2, pixelSize);
	const entry = { canvas: finishedSprite(canvas), size: pixelSize };
	setBoundedCache(discFaceCache, key, entry, STATIC_CACHE_LIMIT);
	return entry;
}

function getCachedKnobSprite(size: number, accentColor: string): KnobSpriteEntry | null {
	const pixelSize = Math.max(1, Math.ceil(size));
	const key = `${pixelSize}|${accentColor}`;
	const cached = knobSpriteCache.get(key);
	if (cached) return cached;
	const drop = pixelSize * 0.02;
	const radius = pixelSize * KNOB_RADIUS;
	const margin = Math.ceil(radius * 1.25 + drop * 0.4 + 2);
	const spriteSize = Math.max(2, margin * 2);
	const canvas = createSpriteCanvas(spriteSize, spriteSize);
	const ctx = canvas && spriteContext(canvas);
	if (!canvas || !ctx) return null;
	const cx = margin;
	const cy = margin;
	const knobShadow = ctx.createRadialGradient(
		cx + drop * 0.4,
		cy + drop * 0.4,
		radius * 0.8,
		cx + drop * 0.4,
		cy + drop * 0.4,
		radius * 1.25
	);
	knobShadow.addColorStop(0, 'rgba(0, 0, 0, 0.4)');
	knobShadow.addColorStop(1, 'rgba(0, 0, 0, 0)');
	ctx.fillStyle = knobShadow;
	circle(ctx, cx + drop * 0.4, cy + drop * 0.4, radius * 1.25);
	ctx.fill();
	ctx.fillStyle = accentColor;
	circle(ctx, cx, cy, radius);
	ctx.fill();
	const sheen = ctx.createLinearGradient(cx - radius, cy, cx + radius, cy);
	sheen.addColorStop(0, 'rgba(0, 0, 0, 0.1)');
	sheen.addColorStop(0.55, 'rgba(255, 255, 255, 0.35)');
	sheen.addColorStop(1, 'rgba(0, 0, 0, 0.06)');
	ctx.fillStyle = sheen;
	ctx.fill();
	const entry = { canvas: finishedSprite(canvas), centerOffset: margin };
	setBoundedCache(knobSpriteCache, key, entry, STATIC_CACHE_LIMIT);
	return entry;
}

function discKnobCenter(
	timer: TimerSettings,
	localFrame: number,
	duration: number,
	fps: number,
	x: number,
	y: number,
	size: number
): [number, number] {
	const { activeFrames } = timerTiming(timer, duration, fps);
	const elapsed = Math.max(0, Math.min(activeFrames, localFrame));
	const seconds = (timer.direction === 'down' ? elapsed - activeFrames : elapsed) / fps;
	const angle = seconds * KNOB_RADIANS_PER_SECOND - Math.PI / 2;
	return [x + Math.cos(angle) * size * KNOB_ORBIT, y + Math.sin(angle) * size * KNOB_ORBIT];
}

/** The part of the disc that looks different in two frames which show the same digits. */
export function discChange(
	timer: TimerSettings,
	localFrames: readonly [number, number],
	duration: number,
	fps: number,
	x: number,
	y: number,
	size: number
) {
	const [first, second] = localFrames.map((frame) =>
		discKnobCenter(timer, frame, duration, fps, x, y, size)
	);
	// The knob, its shadow and the pixels their edges are smoothed over.
	const reach = size * (KNOB_RADIUS * 1.25 + 0.02) + 4;
	const left = Math.floor(Math.min(first![0], second![0]) - reach);
	const top = Math.floor(Math.min(first![1], second![1]) - reach);
	return {
		x: left,
		y: top,
		width: Math.ceil(Math.max(first![0], second![0]) + reach) - left,
		height: Math.ceil(Math.max(first![1], second![1]) + reach) - top
	};
}

export function paintDiscTimer(
	context: TextRasterContext,
	timer: TimerSettings,
	localFrame: number,
	duration: number,
	fps: number,
	x: number,
	y: number,
	size: number
): void {
	const ringColor = timer.progressColor ?? DISC_COLORS.ring;
	const bodyColor = timer.bodyColor ?? DISC_COLORS.body;
	const accentColor = timer.accentColor ?? DISC_COLORS.knob;

	context.save();
	const face = getCachedDiscFace(size, ringColor, bodyColor);
	if (face) {
		context.drawImage(face.canvas, x - size / 2, y - size / 2, size, size);
		circle(context, x, y, size / 2);
		context.clip();
	} else {
		paintDiscFaceGeometry(context, ringColor, bodyColor, x, y, size);
		circle(context, x, y, size / 2);
		context.clip();
	}

	const [knobX, knobY] = discKnobCenter(timer, localFrame, duration, fps, x, y, size);

	const knobSprite = getCachedKnobSprite(size, accentColor);
	if (knobSprite) {
		const scale = size / Math.max(1, Math.ceil(size));
		const drawSize = knobSprite.canvas.width * scale;
		const offset = knobSprite.centerOffset * scale;
		context.drawImage(knobSprite.canvas, knobX - offset, knobY - offset, drawSize, drawSize);
	} else {
		const drop = size * 0.02;
		const radius = size * KNOB_RADIUS;
		const knobShadow = context.createRadialGradient(
			knobX + drop * 0.4,
			knobY + drop * 0.4,
			radius * 0.8,
			knobX + drop * 0.4,
			knobY + drop * 0.4,
			radius * 1.25
		);
		knobShadow.addColorStop(0, 'rgba(0, 0, 0, 0.4)');
		knobShadow.addColorStop(1, 'rgba(0, 0, 0, 0)');
		context.fillStyle = knobShadow;
		circle(context, knobX + drop * 0.4, knobY + drop * 0.4, radius * 1.25);
		context.fill();
		context.fillStyle = accentColor;
		circle(context, knobX, knobY, radius);
		context.fill();
		const sheen = context.createLinearGradient(knobX - radius, knobY, knobX + radius, knobY);
		sheen.addColorStop(0, 'rgba(0, 0, 0, 0.1)');
		sheen.addColorStop(0.55, 'rgba(255, 255, 255, 0.35)');
		sheen.addColorStop(1, 'rgba(0, 0, 0, 0.06)');
		context.fillStyle = sheen;
		context.fill();
	}
	context.restore();
}

/**
 * One centred line whose digits sit in equal cells, so nothing moves sideways as the value counts.
 * The size is fitted to the widest value the timer shows, which keeps it steady from 100 to 99.
 */
export function layoutDiscDigits(
	context: TextRasterContext,
	item: TimelineItem,
	width: number,
	height: number,
	fps: number,
	fontKey = ''
): LaidOutLine[] {
	const timer = item.timer!;
	const text = item.text ?? '';
	const style = resolveSpanStyles(item)[0];
	if (!text || !style) return [];
	const at = (frame: number) => timerValue(timer, frame, item.durationInFrames, fps).text;
	const last = timerTiming(timer, item.durationInFrames, fps).activeFrames - 1;
	const firstText = at(0);
	const lastText = at(last);
	let widest = text;
	if (firstText.length > widest.length) widest = firstText;
	if (lastText.length > widest.length) widest = lastText;
	const lineHeight = resolveTextStyle(item).lineHeight;

	const cacheKey = `${fontKey}|${text}|${widest}|${style.cssFont}|${style.color}|${style.letterSpacing}|${style.underline ? 1 : 0}|${style.fontFamily}|${width}|${height}|${lineHeight}`;
	const cached = discDigitLayoutCache.get(cacheKey);
	if (cached) return cached;

	context.save();
	context.font = style.cssFont;
	applyCanvasLetterSpacing(context, 0);
	let digitCell = 0;
	for (let d = 0; d <= 9; d++) {
		const w = context.measureText(String(d)).width;
		if (w > digitCell) digitCell = w;
	}
	const zero = context.measureText('0');
	const charWidth = (character: string) =>
		/\d/.test(character) ? digitCell : context.measureText(character).width;
	const total = (value: string) => {
		const chars = Array.from(value);
		let sum = 0;
		for (const ch of chars) sum += charWidth(ch);
		return sum + style.letterSpacing * (chars.length - 1);
	};
	const available = Math.min(width, height) * DIGITS_WIDTH;
	const scale = Math.min(1, available / total(widest));
	// An italic leans past its advance box, so the ink of a zero marks the visual centre.
	const lean = (zero.actualBoundingBoxRight - zero.actualBoundingBoxLeft - zero.width) / 2;
	const rise = (zero.actualBoundingBoxAscent - zero.actualBoundingBoxDescent) / 2;

	const fontSize = style.fontSize * scale;
	const cssFont = style.cssFont.replace(/[\d.]+px/, `${fontSize}px`);
	const lineWidth = total(text) * scale;
	let cursor = 0;
	// Orbitron slashes its zero, which reads as an 8 at a glance; its capital O is the same shape.
	const plainZero = /^Orbitron\b/.test(style.fontFamily);
	const textChars = Array.from(text);
	const runs: LaidOutRun[] = textChars.map((value, index) => {
		const cell = charWidth(value);
		const character = plainZero && value === '0' ? 'O' : value;
		const advance = context.measureText(character).width;
		const run: LaidOutRun = {
			text: character,
			cssFont,
			fontSize,
			letterSpacing: 0,
			color: style.color,
			underline: style.underline,
			offsetX: (cursor + (cell - advance) / 2) * scale,
			width: advance * scale
		};
		cursor += cell + (index < textChars.length - 1 ? style.letterSpacing : 0);
		return run;
	});
	context.restore();
	const lineHeightPx = fontSize * lineHeight;
	const result: LaidOutLine[] = [
		{
			text,
			cssFont,
			fontSize,
			color: style.color,
			letterSpacing: 0,
			underline: style.underline,
			width: lineWidth,
			top: (height - lineHeightPx) / 2,
			baselineY: height / 2 + rise * scale,
			startX: (width - lineWidth) / 2 - lean * scale,
			lineHeightPx,
			runs
		}
	];
	setBoundedCache(discDigitLayoutCache, cacheKey, result, DIGIT_LAYOUT_CACHE_LIMIT);
	return result;
}
