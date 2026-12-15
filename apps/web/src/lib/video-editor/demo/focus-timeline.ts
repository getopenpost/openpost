import type {
	FocusZoom,
	TimelineItem,
	DemoPoint,
	PointerTrack,
	ManualPointerPoint
} from '../project/types.ts';
import {
	sourceSecondsToTimelinePosition,
	getItemSourceSpanSeconds
} from '../timeline/utils/media-item-frames.ts';
import { timelineOffsetToSourceFrame, hasVariableSpeed } from '../timeline/source-time-map.ts';
import { type Geometry, travel, viewport, unit } from './focus-geometry.ts';
import { step, stepPoint, still, preset, amountSpring, centerSpring } from './spring.ts';
import { buildAutoClusters, collectCursorSamples } from './auto-zoom.ts';

export function sourceBoundary(item: TimelineItem, offset: number, fps: number) {
	const span = getItemSourceSpanSeconds(item, fps)!;
	if (hasVariableSpeed(item))
		return (
			(timelineOffsetToSourceFrame(item, offset, fps) + (item.isReversed ? 1 : 0)) /
			(item.sourceFps ?? fps)
		);
	if (offset <= 0) return item.isReversed ? span.end : span.start;
	if (offset >= item.durationInFrames) return item.isReversed ? span.start : span.end;
	const elapsed = (offset * (item.speed ?? 1)) / fps;
	return item.isReversed ? span.end - elapsed : span.start + elapsed;
}

export function localTime(item: TimelineItem, seconds: number, fps: number) {
	return (sourceSecondsToTimelinePosition(item, seconds, fps) - item.from) / fps;
}

export function focusInterval(item: TimelineItem, z: FocusZoom, fps: number) {
	const a = localTime(item, z.start, fps);
	const b = localTime(item, z.end, fps);
	return {
		start: Math.max(0, Math.min(a, b)),
		end: Math.min(item.durationInFrames / fps, Math.max(a, b))
	};
}

export function trimFocus(item: TimelineItem, fps: number): TimelineItem {
	if (item.demo?.role !== 'screen' || !item.demo.focus?.length) return item;
	const span = getItemSourceSpanSeconds(item, fps)!;
	const focus = item.demo.focus
		.map((z) => ({ ...z, start: Math.max(z.start, span.start), end: Math.min(z.end, span.end) }))
		.filter((z) => z.start < z.end);
	return { ...item, demo: { ...item.demo, focus } };
}

export interface FocusPose {
	amount: number;
	center: DemoPoint;
	activity: number;
}

const initial: FocusPose = { amount: 1, center: { x: 0.5, y: 0.5 }, activity: 0 };

class SampleBuffer {
	length = 0;
	times = new Float64Array(64);
	amounts = new Float32Array(64);
	activities = new Float32Array(64);
	centerXs = new Float32Array(64);
	centerYs = new Float32Array(64);
	cuts = new Uint8Array(64);

	push(time: number, amount: number, activity: number, cx: number, cy: number, cut: boolean) {
		const i = this.length;
		if (i === this.times.length) {
			const nextCap = i * 2;
			const grow64 = (src: Float64Array) => {
				const dst = new Float64Array(nextCap);
				dst.set(src);
				return dst;
			};
			const grow32 = (src: Float32Array) => {
				const dst = new Float32Array(nextCap);
				dst.set(src);
				return dst;
			};
			const grow8 = (src: Uint8Array) => {
				const dst = new Uint8Array(nextCap);
				dst.set(src);
				return dst;
			};
			this.times = grow64(this.times);
			this.amounts = grow32(this.amounts);
			this.activities = grow32(this.activities);
			this.centerXs = grow32(this.centerXs);
			this.centerYs = grow32(this.centerYs);
			this.cuts = grow8(this.cuts);
		}
		this.times[i] = time;
		this.amounts[i] = amount;
		this.activities[i] = activity;
		this.centerXs[i] = cx;
		this.centerYs[i] = cy;
		this.cuts[i] = cut ? 1 : 0;
		this.length = i + 1;
	}

	sample(time: number): FocusPose {
		const len = this.length;
		if (len === 0) return initial;
		let lo = 0;
		let hi = len;
		while (lo + 1 < hi) {
			const mid = (lo + hi) >> 1;
			if (this.times[mid] <= time) lo = mid;
			else hi = mid;
		}
		if (hi >= len || this.cuts[hi] === 1) {
			return {
				amount: this.amounts[lo],
				activity: this.activities[lo],
				center: { x: this.centerXs[lo], y: this.centerYs[lo] }
			};
		}
		const ta = this.times[lo];
		const tb = this.times[hi];
		const u = tb > ta ? unit((time - ta) / (tb - ta)) : 0;
		return {
			amount: this.amounts[lo] + (this.amounts[hi] - this.amounts[lo]) * u,
			activity: this.activities[lo] + (this.activities[hi] - this.activities[lo]) * u,
			center: {
				x: this.centerXs[lo] + (this.centerXs[hi] - this.centerXs[lo]) * u,
				y: this.centerYs[lo] + (this.centerYs[hi] - this.centerYs[lo]) * u
			}
		};
	}
}

interface FocusCacheEntry {
	fps: number;
	sourceStart: number | undefined;
	sourceEnd: number | undefined;
	durationInFrames: number;
	speed: number | undefined;
	speedRamp: TimelineItem['speedRamp'];
	sourceFps: number | undefined;
	isReversed: boolean | undefined;
	width: number;
	height: number;
	sourceWidth: number;
	sourceHeight: number;
	cropX: number;
	cropY: number;
	cropW: number;
	cropH: number;
	framing: Geometry['framing'];
	track: PointerTrack | undefined;
	points: ManualPointerPoint[] | undefined;
	buffer: SampleBuffer;
}

const cache = new WeakMap<FocusZoom[], FocusCacheEntry[]>();

function matchesEntry(
	entry: FocusCacheEntry,
	item: TimelineItem,
	fps: number,
	g: Geometry,
	track: PointerTrack | undefined,
	points: ManualPointerPoint[] | undefined
) {
	return (
		entry.fps === fps &&
		entry.sourceStart === item.sourceStart &&
		entry.sourceEnd === item.sourceEnd &&
		entry.durationInFrames === item.durationInFrames &&
		entry.speed === item.speed &&
		entry.speedRamp === item.speedRamp &&
		entry.sourceFps === item.sourceFps &&
		entry.isReversed === item.isReversed &&
		entry.width === g.width &&
		entry.height === g.height &&
		entry.sourceWidth === g.sourceWidth &&
		entry.sourceHeight === g.sourceHeight &&
		entry.cropX === g.crop.x &&
		entry.cropY === g.crop.y &&
		entry.cropW === g.crop.width &&
		entry.cropH === g.crop.height &&
		entry.framing === g.framing &&
		entry.track === track &&
		entry.points === points
	);
}

export function focusAt(
	item: TimelineItem,
	fps: number,
	seconds: number,
	g: Geometry,
	track?: PointerTrack
): FocusPose {
	const list = item.demo?.role === 'screen' ? item.demo.focus : undefined;
	if (!list?.length) return initial;
	const points = item.demo?.role === 'screen' ? item.demo.cursor?.points : undefined;
	let entries = cache.get(list);
	if (!entries) {
		entries = [];
		cache.set(list, entries);
	}
	for (let i = 0; i < entries.length; i++) {
		const entry = entries[i];
		if (matchesEntry(entry, item, fps, g, track, points)) {
			return entry.buffer.sample(seconds);
		}
	}
	const buffer = buildFocus(item, list, fps, g, track);
	if (entries.length >= 4) entries.shift();
	entries.push({
		fps,
		sourceStart: item.sourceStart,
		sourceEnd: item.sourceEnd,
		durationInFrames: item.durationInFrames,
		speed: item.speed,
		speedRamp: item.speedRamp,
		sourceFps: item.sourceFps,
		isReversed: item.isReversed,
		width: g.width,
		height: g.height,
		sourceWidth: g.sourceWidth,
		sourceHeight: g.sourceHeight,
		cropX: g.crop.x,
		cropY: g.crop.y,
		cropW: g.crop.width,
		cropH: g.crop.height,
		framing: g.framing,
		track,
		points,
		buffer
	});
	return buffer.sample(seconds);
}

interface TimelineTargetStep {
	start: number;
	end: number;
	aim: DemoPoint;
}

function buildAutoTargetSteps(
	item: TimelineItem,
	z: FocusZoom,
	segStart: number,
	segEnd: number,
	fps: number,
	g: Geometry,
	cursorSamples: readonly { time: number; x: number; y: number }[]
): TimelineTargetStep[] {
	const fallbackAim = travel(g, z.target, z.zoom);
	if (z.mode !== 'auto' || !cursorSamples.length) {
		return [{ start: segStart, end: segEnd, aim: fallbackAim }];
	}
	const clusters = buildAutoClusters(
		cursorSamples,
		z.start,
		z.end,
		z.zoom,
		g.crop,
		z.edgeSnapRatio
	);
	if (!clusters.length) {
		return [{ start: segStart, end: segEnd, aim: fallbackAim }];
	}
	// Map cluster transition timestamps into ascending timeline seconds within [segStart, segEnd].
	const mapped = clusters
		.map((c) => ({
			time: Math.max(segStart, Math.min(segEnd, localTime(item, c.startTime, fps))),
			aim: { x: c.x, y: c.y }
		}))
		.sort((a, b) => a.time - b.time);

	const steps: TimelineTargetStep[] = [];
	for (let i = 0; i < mapped.length; i++) {
		const cur = mapped[i];
		const stepStart = i === 0 ? segStart : cur.time;
		const stepEnd = i + 1 < mapped.length ? mapped[i + 1].time : segEnd;
		if (stepEnd <= stepStart + 1e-9) continue;
		const prev = steps[steps.length - 1];
		if (
			prev &&
			Math.abs(prev.aim.x - cur.aim.x) < 1e-6 &&
			Math.abs(prev.aim.y - cur.aim.y) < 1e-6
		) {
			prev.end = stepEnd;
		} else {
			steps.push({ start: stepStart, end: stepEnd, aim: cur.aim });
		}
	}
	return steps.length ? steps : [{ start: segStart, end: segEnd, aim: fallbackAim }];
}

function buildFocus(
	item: TimelineItem,
	list: FocusZoom[],
	fps: number,
	g: Geometry,
	track?: PointerTrack
) {
	const segments = list
		.map((z) => ({ ...z, ...focusInterval(item, z, fps) }))
		.filter((z) => z.end > z.start)
		.sort((a, b) => a.start - b.start);

	const hasAuto = segments.some((z) => z.mode === 'auto');
	const cursorSamples =
		hasAuto && item.demo?.role === 'screen' ? collectCursorSamples(item.demo.cursor, track) : [];

	let amount = still(1);
	let activity = still(0);
	let center = { x: still(0.5), y: still(0.5) };
	const { preAimX, preAimY } = viewport(g, 1, initial.center);
	const buffer = new SampleBuffer();

	function record(time: number, cut = false) {
		buffer.push(
			time,
			amount.value,
			unit(activity.value),
			unit(center.x.value),
			unit(center.y.value),
			cut
		);
	}
	record(0);

	function runSpan(
		start: number,
		end: number,
		targetAmount: number,
		targetActivity: number,
		aim: DemoPoint,
		motion: FocusZoom['motion'],
		active: boolean,
		allowPreAim: boolean
	) {
		if (motion === 'instant') {
			amount = still(targetAmount);
			activity = still(targetActivity);
			center = { x: still(aim.x), y: still(aim.y) };
			record(start, true);
			return;
		}
		if (active && allowPreAim && amount.value <= 1.0005) {
			if (preAimX) center.x = still(aim.x);
			if (preAimY) center.y = still(aim.y);
		}
		if (!active) {
			center = { x: still(center.x.value), y: still(center.y.value) };
		}
		record(start, true);
		const zoomSpring = preset(amountSpring, motion);
		const aimSpring = preset(centerSpring, motion);
		// Constant targets skip the settled tail, even for an hour-long hold.
		let t = start;
		for (let tick = 1; t < end; tick++) {
			const next = Math.min(end, start + tick * 0.008);
			const dt = next - t;
			amount = step(amount, targetAmount, dt, zoomSpring);
			activity = step(activity, targetActivity, dt, zoomSpring);
			if (amount.value < 1) amount = still(1);
			if (active) center = stepPoint(center, aim, dt, aimSpring);
			t = next;
			record(t);
			if (
				amount.value === targetAmount &&
				activity.value === targetActivity &&
				(!active || (center.x.value === aim.x && center.y.value === aim.y)) &&
				!amount.velocity &&
				!activity.velocity &&
				!center.x.velocity &&
				!center.y.velocity
			) {
				break;
			}
		}
	}

	const clipDuration = item.durationInFrames / fps;
	for (let i = 0; i < segments.length; i++) {
		const z = segments[i];
		const next = segments[i + 1]?.start ?? clipDuration;
		const segEnd = Math.min(z.end, next);
		const targetSteps = buildAutoTargetSteps(item, z, z.start, segEnd, fps, g, cursorSamples);
		for (let j = 0; j < targetSteps.length; j++) {
			const s = targetSteps[j];
			runSpan(s.start, s.end, z.zoom, 1, s.aim, z.motion, true, j === 0);
		}
		if (next > segEnd + 1e-9) {
			const lastAim = targetSteps[targetSteps.length - 1]?.aim ?? travel(g, z.target, z.zoom);
			runSpan(segEnd, next, 1, 0, lastAim, z.motion, false, false);
		}
	}
	return buffer;
}
