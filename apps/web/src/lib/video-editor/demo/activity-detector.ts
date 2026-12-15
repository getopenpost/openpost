import type { DemoRegion } from '../project/types.ts';
export interface ActivityFrame {
	width: number;
	height: number;
	data: Uint8Array | Uint8ClampedArray;
	time?: number;
}
export interface Suggestion {
	id: string;
	start: number;
	end: number;
	region: DemoRegion;
	confidence: 'high' | 'medium';
	reason: 'persistent' | 'cluster';
}
interface Burst {
	first: number;
	last: number;
	region: DemoRegion;
	count: number;
	stable: boolean;
}
const tile = 8;
function median(hist: Uint32Array, count: number) {
	let total = 0;
	for (let i = 0; i < hist.length; i++) {
		total += hist[i];
		if (total >= count / 2) return i;
	}
	return 0;
}
function difference(a: ActivityFrame, b: ActivityFrame) {
	const n = a.width * a.height,
		rgba = a.data.length === 4 * n;
	const diffs = new Uint8Array(n),
		hist = new Uint32Array(256);
	for (let i = 0; i < n; i++) {
		let diff: number;
		if (rgba) {
			const j = 4 * i,
				r = a.data[j] - b.data[j],
				g = a.data[j + 1] - b.data[j + 1],
				blue = a.data[j + 2] - b.data[j + 2];
			diff = Math.max(
				Math.abs(0.299 * r + 0.587 * g + 0.114 * blue),
				Math.abs(r - g) * 0.5,
				Math.abs(blue - g) * 0.5
			);
		} else diff = Math.abs(a.data[i] - b.data[i]);
		hist[(diffs[i] = Math.round(diff))]++;
	}
	const mid = median(hist, n),
		deviation = new Uint32Array(256);
	for (let i = 0; i < hist.length; i++) deviation[Math.abs(i - mid)] += hist[i];
	return { diffs, threshold: Math.max(12, mid + 4 * median(deviation, n)) };
}
// Vote with textured, changed tiles only. Flat backgrounds otherwise swamp a scroll.
function scrolling(a: ActivityFrame, b: ActivityFrame, tiles: Uint8Array, cols: number) {
	const { width: w, height: h } = a,
		stride = a.data.length / (w * h);
	const votes = new Map<number, number>();
	let reliable = 0;
	for (let i = 0; i < tiles.length && reliable < 64; i++) {
		if (tiles[i] < 4) continue;
		const x = (i % cols) * tile,
			y = Math.floor(i / cols) * tile;
		if (x + tile > w || y + tile > h) continue;
		let low = 255,
			high = 0;
		for (let j = 0; j < 64; j += 3) {
			const v = b.data[((y + (j >> 3)) * w + x + (j % 8)) * stride];
			low = Math.min(low, v);
			high = Math.max(high, v);
		}
		if (high - low < 28) continue;
		let best = Infinity,
			shift = 0;
		for (let d = -24; d <= 24; d++)
			for (const dx of [0, d]) {
				const dy = dx ? 0 : d;
				if (x + dx < 0 || y + dy < 0 || x + dx + tile > w || y + dy + tile > h) continue;
				let error = 0;
				for (let j = 0; j < 64 && error < best; j += 3) {
					const k = ((y + (j >> 3)) * w + x + (j % 8)) * stride;
					error += Math.abs(a.data[k + (dy * w + dx) * stride] - b.data[k]);
				}
				if (error < best) {
					best = error;
					shift = dy * w + dx;
				}
			}
		if (best > 22 * 10) continue;
		reliable++;
		if (shift) votes.set(shift, (votes.get(shift) ?? 0) + 1);
	}
	return reliable >= 4 && Math.max(0, ...votes.values()) >= reliable * 0.6;
}
function components(tiles: Uint8Array, cols: number, rows: number, w: number, h: number) {
	const regions: DemoRegion[] = [];
	for (let i = 0; i < tiles.length; i++) {
		if (tiles[i] < 4) continue;
		const queue = [i];
		tiles[i] = 0;
		let l = cols,
			r = 0,
			t = rows,
			b = 0;
		while (queue.length) {
			const k = queue.pop()!,
				x = k % cols,
				y = Math.floor(k / cols);
			l = Math.min(l, x);
			r = Math.max(r, x + 1);
			t = Math.min(t, y);
			b = Math.max(b, y + 1);
			for (let dx = -1; dx <= 1; dx++)
				for (let dy = -1; dy <= 1; dy++) {
					const j = k + dx + dy * cols;
					if (x + dx >= 0 && x + dx < cols && tiles[j] >= 4) {
						tiles[j] = 0;
						queue.push(j);
					}
				}
		}
		const x = (l * tile) / w,
			y = (t * tile) / h;
		regions.push({
			x,
			y,
			width: Math.min(1, (r * tile) / w) - x,
			height: Math.min(1, (b * tile) / h) - y
		});
	}
	return regions;
}
function gap(a: DemoRegion, b: DemoRegion) {
	return Math.hypot(
		Math.max(0, a.x - b.x - b.width, b.x - a.x - a.width),
		Math.max(0, a.y - b.y - b.height, b.y - a.y - a.height)
	);
}
function combine(a: DemoRegion, b: DemoRegion) {
	const x = Math.min(a.x, b.x),
		y = Math.min(a.y, b.y);
	return {
		x,
		y,
		width: Math.max(a.x + a.width, b.x + b.width) - x,
		height: Math.max(a.y + a.height, b.y + b.height) - y
	};
}
export function activityDetector() {
	let previous: ActivityFrame | undefined,
		index = 0,
		start = 0,
		end = 0,
		settle = -1;
	const bursts: Burst[] = [];
	function push(frame: ActivityFrame) {
		const time = frame.time ?? index / 6;
		index++;
		end = time + 1 / 6;
		const a = previous;
		previous = frame;
		if (!a) {
			start = time;
			return;
		}
		const { width: w, height: h } = frame,
			cols = Math.ceil(w / tile),
			rows = Math.ceil(h / tile);
		const { diffs, threshold } = difference(a, frame);
		const tiles = new Uint8Array(cols * rows);
		let changed = 0,
			active = 0;
		for (let i = 0; i < diffs.length; i++) {
			if (diffs[i] <= threshold) continue;
			changed++;
			if (++tiles[Math.floor(i / (w * tile)) * cols + Math.floor((i % w) / tile)] === 4) active++;
		}
		if (changed > w * h * 0.35 || active > tiles.length * 0.6 || scrolling(a, frame, tiles, cols)) {
			settle = time + 0.33;
			return;
		}
		if (time < settle) return;
		const regions = components(tiles, cols, rows, w, h);
		for (const burst of bursts) {
			if (
				time > burst.last &&
				time - burst.last < 0.5 &&
				!regions.some((r) => gap(r, burst.region) < 0.06)
			)
				burst.stable = true;
		}
		for (const region of regions) {
			if (region.width * region.height < 0.001 || region.width > 0.85 || region.height > 0.9)
				continue;
			const prior = bursts.findLast((b) => time - b.last <= 0.65 && gap(region, b.region) < 0.06);
			if (prior) {
				prior.last = time;
				prior.count++;
				prior.region = combine(prior.region, region);
			} else bursts.push({ first: time, last: time, region, count: 1, stable: false });
		}
	}
	function finish(limit = end): Suggestion[] {
		const results: Suggestion[] = [];
		for (const burst of bursts) {
			const { region: r, first, last, count, stable } = burst;
			const corner = (r.x < 0.08 || r.x + r.width > 0.92) && (r.y < 0.08 || r.y + r.height > 0.92);
			if (
				!stable ||
				count >= (corner ? 3 : 5) ||
				last - first > 2.8 ||
				(count > 1 && last - first < 0.2) ||
				r.width * r.height > 0.42
			)
				continue;
			if (
				bursts.some((b) => b !== burst && Math.abs(b.first - first) < 2 && gap(r, b.region) === 0)
			)
				continue;
			const from = Math.max(start, Math.min(first - 0.25, limit - 1.2)),
				to = Math.min(limit, from + 4, Math.max(from + 1.2, last + 0.6));
			if (to - from < 1.199 || from < (results.at(-1)?.end ?? -1)) continue;
			results.push({
				id: String(results.length),
				start: from,
				end: to,
				region: r,
				confidence: count === 1 && r.width * r.height > 0.01 ? 'high' : 'medium',
				reason: count === 1 ? 'persistent' : 'cluster'
			});
		}
		return results;
	}
	return { push, finish };
}
export function analyzeActivityFrames(frames: Iterable<ActivityFrame>) {
	const detector = activityDetector();
	for (const frame of frames) detector.push(frame);
	return detector.finish();
}
