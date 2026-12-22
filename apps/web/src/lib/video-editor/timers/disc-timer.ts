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

function circle(context: TextRasterContext, x: number, y: number, radius: number): void {
	context.beginPath();
	context.arc(x, y, radius, 0, TAU);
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
	context.save();
	circle(context, x, y, size / 2);
	context.fillStyle = timer.progressColor ?? DISC_COLORS.ring;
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

	context.fillStyle = timer.bodyColor ?? DISC_COLORS.body;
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

	const { activeFrames } = timerTiming(timer, duration, fps);
	const elapsed = Math.max(0, Math.min(activeFrames, localFrame));
	const seconds = (timer.direction === 'down' ? elapsed - activeFrames : elapsed) / fps;
	const angle = seconds * KNOB_RADIANS_PER_SECOND - Math.PI / 2;
	const knobX = x + Math.cos(angle) * size * KNOB_ORBIT;
	const knobY = y + Math.sin(angle) * size * KNOB_ORBIT;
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
	context.fillStyle = timer.accentColor ?? DISC_COLORS.knob;
	circle(context, knobX, knobY, radius);
	context.fill();
	const sheen = context.createLinearGradient(knobX - radius, knobY, knobX + radius, knobY);
	sheen.addColorStop(0, 'rgba(0, 0, 0, 0.1)');
	sheen.addColorStop(0.55, 'rgba(255, 255, 255, 0.35)');
	sheen.addColorStop(1, 'rgba(0, 0, 0, 0.06)');
	context.fillStyle = sheen;
	context.fill();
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
	fps: number
): LaidOutLine[] {
	const timer = item.timer!;
	const text = item.text ?? '';
	const style = resolveSpanStyles(item)[0];
	if (!text || !style) return [];
	const at = (frame: number) => timerValue(timer, frame, item.durationInFrames, fps).text;
	const last = timerTiming(timer, item.durationInFrames, fps).activeFrames - 1;
	const widest = [text, at(0), at(last)].toSorted((a, b) => b.length - a.length)[0]!;

	context.save();
	context.font = style.cssFont;
	applyCanvasLetterSpacing(context, 0);
	const digitCell = Math.max(
		...Array.from('0123456789', (digit) => context.measureText(digit).width)
	);
	const zero = context.measureText('0');
	const cells = (value: string) =>
		Array.from(value, (character) =>
			/\d/.test(character) ? digitCell : context.measureText(character).width
		);
	const total = (value: string) =>
		cells(value).reduce((sum, cell) => sum + cell, 0) +
		style.letterSpacing * (Array.from(value).length - 1);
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
	const runs = Array.from(text, (value, index): LaidOutRun => {
		const cell = cells(value)[0]!;
		const character = plainZero && value === '0' ? 'O' : value;
		const advance = context.measureText(character).width;
		const run = {
			text: character,
			cssFont,
			fontSize,
			letterSpacing: 0,
			color: style.color,
			underline: style.underline,
			offsetX: (cursor + (cell - advance) / 2) * scale,
			width: advance * scale
		};
		cursor += cell + (index < text.length - 1 ? style.letterSpacing : 0);
		return run;
	});
	context.restore();
	const lineHeightPx = fontSize * resolveTextStyle(item).lineHeight;
	return [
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
}
