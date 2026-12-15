import type {
	DemoCursor,
	PointerSample,
	PointerTrack,
	PointerButton,
	DemoPoint
} from '../project/types.ts';
import { floorIndex, interpolate } from './cursor-import.ts';
import { still, stepPoint, preset } from './spring.ts';
import { type Viewport, toSlot, unit } from './focus-geometry.ts';

export const cursorDefaults: DemoCursor = {
	mode: 'pointer',
	size: 1.5,
	smoothing: 'smooth',
	halo: false,
	clickRing: true,
	color: '#ffffff'
};

const distance = (a: DemoPoint, b: DemoPoint) => Math.hypot(a.x - b.x, a.y - b.y);

export function rejectShake(points: PointerSample[], events: PointerButton[]) {
	const result: PointerSample[] = [];
	for (let i = 0; i < points.length; i++) {
		const a = result[result.length - 1];
		const b = points[i];
		const c = points[i + 1];
		if (
			a &&
			c &&
			c.time - a.time <= 0.1 &&
			distance(a, b) < 0.015 &&
			distance(a, c) < distance(a, b) * 0.5
		) {
			const last = events[floorIndex(events, c.time)];
			if (!last || (!last.down && last.time < a.time)) continue;
		}
		result.push(b);
	}
	return result;
}

export function cursorSpring(drag: boolean, click: boolean) {
	return drag
		? { k: 1000, c: 40, m: 1 }
		: click
			? { k: 530, c: 40, m: 1 }
			: { k: 300, c: 32, m: 1 };
}

class CursorBuffer {
	length = 0;
	times: Float64Array;
	xs: Float32Array;
	ys: Float32Array;

	constructor(capacity = 64) {
		const cap = Math.max(16, capacity);
		this.times = new Float64Array(cap);
		this.xs = new Float32Array(cap);
		this.ys = new Float32Array(cap);
	}

	push(time: number, x: number, y: number) {
		const i = this.length;
		if (i === this.times.length) {
			const nextCap = i * 2;
			const nextT = new Float64Array(nextCap);
			nextT.set(this.times);
			const nextX = new Float32Array(nextCap);
			nextX.set(this.xs);
			const nextY = new Float32Array(nextCap);
			nextY.set(this.ys);
			this.times = nextT;
			this.xs = nextX;
			this.ys = nextY;
		}
		this.times[i] = time;
		this.xs[i] = x;
		this.ys[i] = y;
		this.length = i + 1;
	}

	sample(time: number, maxGap: number): DemoPoint {
		const len = this.length;
		let lo = -1;
		let hi = len;
		while (lo + 1 < hi) {
			const mid = (lo + hi) >> 1;
			if (this.times[mid] <= time) lo = mid;
			else hi = mid;
		}
		const i = Math.max(0, lo);
		const j = i + 1;
		if (j >= len || time <= this.times[i] || this.times[j] - this.times[i] > maxGap) {
			return { x: this.xs[i], y: this.ys[i] };
		}
		const u = (time - this.times[i]) / (this.times[j] - this.times[i]);
		return {
			x: this.xs[i] + (this.xs[j] - this.xs[i]) * u,
			y: this.ys[i] + (this.ys[j] - this.ys[i]) * u
		};
	}
}

function build(cursor: DemoCursor, track?: PointerTrack) {
	const manual = cursor.points ?? [];
	const buttons: PointerButton[] = [
		...(track?.buttons ?? []),
		...manual
			.filter((p) => p.click)
			.flatMap((p) => [
				{ ...p, button: 0, down: true },
				{ ...p, button: 0, down: false, time: p.time + 0.05 }
			])
	].sort((a, b) => a.time - b.time);
	const clicks = buttons.filter((b) => b.down);
	const raw = [...(track?.samples ?? []), ...manual, ...buttons].sort((a, b) => a.time - b.time);
	// Manual points are keyframes. Imported move gaps are idle intervals.
	const maxGap = track?.samples.length ? 0.25 : Infinity;
	const smoothing = cursor.smoothing;

	if (!raw.length) {
		return { raw, buffer: new CursorBuffer(0), clicks, maxGap };
	}
	if (smoothing === 'off') {
		const buffer = new CursorBuffer(raw.length);
		for (let i = 0; i < raw.length; i++) buffer.push(raw[i].time, raw[i].x, raw[i].y);
		return { raw, buffer, clicks, maxGap };
	}

	const points = rejectShake(raw, buttons);
	const buffer = new CursorBuffer(points.length);
	let state = { x: still(points[0].x), y: still(points[0].y) };
	let lead = 0;
	let previous = points[0].time;
	let buttonIdx = -1;

	for (let pIdx = 0; pIdx < points.length; pIdx++) {
		const p = points[pIdx];
		// Skip long stationary stretches without allocating a dense, multi-hour track.
		if (!track && p.time - previous > 1) {
			previous = p.time - 0.5;
			const at = interpolate(raw, previous, maxGap);
			state = { x: still(at.x), y: still(at.y) };
			buffer.push(at.time, at.x, at.y);
		} else if (p.time - previous > 1) {
			previous = p.time;
			state = { x: still(p.x), y: still(p.y) };
			lead = 0;
		}
		do {
			const time = Math.min(p.time, previous + 1 / 60);
			while (buttonIdx + 1 < buttons.length && buttons[buttonIdx + 1].time <= time) {
				buttonIdx++;
			}
			const last = buttonIdx >= 0 ? buttons[buttonIdx] : undefined;
			const next = buttons[buttonIdx + 1];
			const click = Boolean(next?.down && next.time - time <= 0.175);
			const spring = preset(cursorSpring(Boolean(last?.down), click), smoothing);
			lead += 0.12 * (spring.c / spring.k - lead);
			const target = interpolate(points, Math.min(time + lead, next?.time ?? Infinity), maxGap);
			state =
				last?.down && last.time === time
					? { x: still(last.x), y: still(last.y) }
					: stepPoint(state, target, time - previous, spring);
			buffer.push(time, unit(state.x.value), unit(state.y.value));
			previous = time;
		} while (previous < p.time);
	}
	return { raw, buffer, clicks, maxGap };
}

const cache = new WeakMap<DemoCursor, { track?: PointerTrack; path: ReturnType<typeof build> }>();

export function cursorAt(
	cursor: DemoCursor,
	track: PointerTrack | undefined,
	time: number,
	view: Viewport,
	shortSide: number
) {
	if (cursor.mode === 'hidden') return;
	let entry = cache.get(cursor);
	if (!entry || entry.track !== track) {
		entry = { track, path: build(cursor, track) };
		cache.set(cursor, entry);
	}
	const { raw, buffer, clicks, maxGap } = entry.path;
	if (!buffer.length || time < buffer.times[0]) return;
	const click = clicks[floorIndex(clicks, time)];
	const rawIndex = Math.max(0, floorIndex(raw, time));
	return {
		...toSlot(view, buffer.sample(time, maxGap)),
		glyph: raw[rawIndex]?.glyph ?? 'arrow',
		size: shortSide * 0.032 * cursor.size,
		cursor,
		ring:
			cursor.clickRing && click && time - click.time < 0.3
				? { ...toSlot(view, click), progress: (time - click.time) / 0.3 }
				: undefined
	};
}

export type CursorPose = NonNullable<ReturnType<typeof cursorAt>>;
