import { z } from 'zod';
import type { PointerSample, PointerTrack, PointerButton } from '../project/types.ts';

export const POINTER_BUDGET = 2 * 1024 * 1024;
const MAX_TIME_SECONDS = 86400;

export function checkPointerBudget(tracks: PointerTrack[]) {
	if (new TextEncoder().encode(JSON.stringify(tracks)).length > POINTER_BUDGET)
		throw new RangeError('Pointer budget');
}

const rawEventSchema = z.object({
	time: z.number().optional(),
	time_ms: z.number().optional(),
	timeMs: z.number().optional(),
	process_time_ms: z.number().optional(),
	processTimeMs: z.number().optional(),
	timestampMs: z.number().optional(),
	x: z.number().optional(),
	y: z.number().optional(),
	glyph: z.string().optional(),
	cursor_id: z.union([z.number(), z.string()]).optional(),
	cursorId: z.union([z.number(), z.string()]).optional(),
	button: z.number().optional(),
	cursor_num: z.number().optional(),
	cursorNum: z.number().optional(),
	down: z.boolean().optional(),
	cursor_down: z.boolean().optional(),
	cursorDown: z.boolean().optional()
});

const rawSidecarSchema = z.object({
	samples: z.array(rawEventSchema).max(500000).optional(),
	moves: z.array(rawEventSchema).max(500000).optional(),
	buttons: z.array(rawEventSchema).max(500000).optional(),
	clicks: z.array(rawEventSchema).max(500000).optional(),
	width: z.number().positive().default(1),
	height: z.number().positive().default(1),
	units: z.enum(['pixels', 'normalized']).optional(),
	offsetSeconds: z.number().finite().default(0)
});

type RawEvent = z.infer<typeof rawEventSchema>;

const sampleSchema = z.object({
	time: z.number().min(0).max(MAX_TIME_SECONDS),
	x: z.number().min(0).max(1),
	y: z.number().min(0).max(1),
	glyph: z.enum(['arrow', 'hand', 'text']).optional()
});

export const pointerTracksSchema = z.array(
	z.object({
		id: z.string().min(1),
		samples: z.array(sampleSchema),
		buttons: z.array(
			sampleSchema.extend({ button: z.number().int().nonnegative(), down: z.boolean() })
		)
	})
);

export function floorIndex(samples: readonly { time: number }[], time: number) {
	let lo = -1;
	let hi = samples.length;
	while (lo + 1 < hi) {
		const mid = (lo + hi) >> 1;
		if (samples[mid].time <= time) lo = mid;
		else hi = mid;
	}
	return lo;
}

export function interpolate(
	samples: readonly PointerSample[],
	time: number,
	maxGap = 0.25
): PointerSample {
	const i = Math.max(0, floorIndex(samples, time));
	const a = samples[i];
	const b = samples[i + 1];
	if (!b || time <= a.time || b.time - a.time > maxGap) return { ...a, time };
	const t = (time - a.time) / (b.time - a.time);
	return { ...a, time, x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

function round4(value: number) {
	return Math.round(value * 10000) / 10000;
}

function resolveGlyph(raw: string | number | undefined): PointerSample['glyph'] {
	if (raw === undefined || raw === null) return undefined;
	const text = String(raw).toLowerCase();
	if (text === 'hand' || text.includes('pointing') || text.includes('hand')) return 'hand';
	if (text === 'text' || text.includes('ibeam') || text.includes('i-beam')) return 'text';
	return undefined;
}

function resolveSeconds(event: RawEvent, offsetSeconds: number) {
	const rawMs =
		event.time_ms ??
		event.timeMs ??
		event.process_time_ms ??
		event.processTimeMs ??
		event.timestampMs;
	const seconds =
		event.time !== undefined
			? event.time + offsetSeconds
			: rawMs !== undefined
				? rawMs / 1000 + offsetSeconds
				: NaN;
	if (!Number.isFinite(seconds) || seconds < 0 || seconds > MAX_TIME_SECONDS) {
		throw new TypeError('Invalid pointer timestamp');
	}
	return seconds;
}

function resolveCoord(value: number | undefined, divisor: number) {
	if (value === undefined || !Number.isFinite(value)) {
		throw new TypeError('Invalid pointer coordinate');
	}
	const normalized = value / divisor;
	if (!Number.isFinite(normalized) || normalized < 0 || normalized > 1) {
		throw new TypeError('Pointer coordinate out of range');
	}
	return normalized;
}

function resolveButton(event: RawEvent) {
	const value = event.button ?? event.cursor_num ?? event.cursorNum ?? 0;
	if (!Number.isInteger(value) || value < 0 || value > 31) {
		throw new TypeError('Invalid pointer button');
	}
	return value;
}

// OpenPost uses normalized x/y and seconds. Cap uses time_ms/process_time_ms, cursor_num, and moves/clicks.
export function parseCursor(
	json: string,
	existing: PointerTrack[] = [],
	id = crypto.randomUUID()
): PointerTrack {
	if (json.length > 16 * POINTER_BUDGET) throw new RangeError('Pointer input');
	const raw = rawSidecarSchema.parse(JSON.parse(json));
	const moves = raw.samples ?? raw.moves;
	const buttons = raw.buttons ?? raw.clicks ?? [];
	if (!moves?.length) throw new TypeError('Invalid pointer track');

	const pixel =
		raw.units === 'pixels' ||
		(raw.units === undefined && moves.some((p) => (p.x ?? 0) > 1 || (p.y ?? 0) > 1));
	const widthDivisor = pixel ? raw.width : 1;
	const heightDivisor = pixel ? raw.height : 1;

	const ordered: PointerSample[] = new Array(moves.length);
	let alreadySorted = true;
	let prevTime = -Infinity;
	for (let i = 0; i < moves.length; i++) {
		const p = moves[i];
		const t = resolveSeconds(p, raw.offsetSeconds);
		if (t < prevTime) alreadySorted = false;
		prevTime = t;
		const glyph = resolveGlyph(p.glyph ?? p.cursor_id ?? p.cursorId);
		ordered[i] = {
			time: round4(t),
			x: round4(resolveCoord(p.x, widthDivisor)),
			y: round4(resolveCoord(p.y, heightDivisor)),
			...(glyph ? { glyph } : undefined)
		};
	}
	if (!alreadySorted) ordered.sort((a, b) => a.time - b.time);

	const events: PointerButton[] = new Array(buttons.length);
	let buttonsSorted = true;
	let prevBtnTime = -Infinity;
	for (let i = 0; i < buttons.length; i++) {
		const p = buttons[i];
		const down = p.down ?? p.cursor_down ?? p.cursorDown;
		if (down !== true && down !== false) throw new TypeError('Invalid pointer button state');
		const t = resolveSeconds(p, raw.offsetSeconds);
		if (t < prevBtnTime) buttonsSorted = false;
		prevBtnTime = t;
		const glyph = resolveGlyph(p.glyph ?? p.cursor_id ?? p.cursorId);
		const pos =
			p.x === undefined && p.y === undefined
				? interpolate(ordered, t)
				: {
						time: round4(t),
						x: round4(resolveCoord(p.x, widthDivisor)),
						y: round4(resolveCoord(p.y, heightDivisor)),
						...(glyph ? { glyph } : undefined)
					};
		events[i] = {
			time: round4(pos.time),
			x: round4(pos.x),
			y: round4(pos.y),
			...(pos.glyph ? { glyph: pos.glyph } : undefined),
			down,
			button: resolveButton(p)
		};
	}
	if (!buttonsSorted) events.sort((a, b) => a.time - b.time);

	const samples: PointerSample[] = [];
	const lastIndex = ordered.length - 1;
	const minDist = 1 / 1920;
	for (let i = 0; i < ordered.length; i++) {
		const point = ordered[i];
		const last = samples[samples.length - 1];
		if (last && last.time === point.time) {
			samples[samples.length - 1] = point;
			continue;
		}
		if (last && i !== lastIndex && point.glyph === last.glyph) {
			if (point.time - last.time < 1 / 60 - 1e-8) continue;
			const next = ordered[i + 1];
			// Skip interior samples of stationary stretches while keeping start/end anchors.
			if (
				Math.abs(point.x - last.x) < minDist &&
				Math.abs(point.y - last.y) < minDist &&
				next &&
				next.glyph === point.glyph &&
				Math.abs(next.x - last.x) < minDist &&
				Math.abs(next.y - last.y) < minDist
			) {
				continue;
			}
		}
		samples.push(point);
	}

	const track: PointerTrack = { id, samples, buttons: events };
	checkPointerBudget([...existing, track]);
	return track;
}
