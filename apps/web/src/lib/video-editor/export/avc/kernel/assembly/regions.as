/**
 * Which parts of a group of pictures matter when some macroblocks of it are replaced. Works on 4x4
 * blocks, one bit per `ras` in 16 bits per macroblock, or on whole macroblocks with a byte each.
 */
import { dependencies } from './deblock';
import { AVAILABLE_LEFT, AVAILABLE_TOP, AVAILABLE_TOP_LEFT, AVAILABLE_TOP_RIGHT } from './intra';
import {
	I_16X16,
	I_4X4,
	I_8X8,
	I_PCM,
	P_16X16,
	P_16X8,
	P_8X16,
	P_8X8,
	Picture,
	SLICE_REFS,
	SUB_4X4,
	SUB_4X8,
	SUB_8X4
} from './layout';
import { intraNeighbours } from './reconstruct';

const ALL_BLOCKS = 0xffff;
/** Macroblocks around the needed ones that the filter reaches them through. */
const FILTER_ROOM = 2;

/** `PicturePlan` of required-macroblocks.ts. */
@unmanaged
export class Plan {
	/** Macroblocks that are drawn over. */
	cover: usize;
	/** Per 4x4 block in raster order of the picture: how much of a change is expected there. */
	influence: usize;
	/** Macroblocks where any is, and the samples around them, `right` and `bottom` not included. */
	changes: usize;
	left: i32;
	top: i32;
	right: i32;
	bottom: i32;
	/** Macroblocks that must come out exact. */
	needed: usize;
	reconstruct: usize;
	filter: usize;
	known: usize;
	/** What to give the output before drawing on it: `needed` with room for the filter. */
	drawn: usize;
	/** The macroblocks around `filter`. */
	filterLeft: i32;
	filterTop: i32;
	filterRight: i32;
	filterBottom: i32;
}

/** The 4x4 blocks in columns or rows `from` to `to`. */
// @ts-ignore: decorator
@inline
function columns(from: i32, to: i32): i32 {
	return ((15 << from) & (15 >> (3 - to))) * 0x1111;
}
// @ts-ignore: decorator
@inline
function rows(from: i32, to: i32): i32 {
	return (ALL_BLOCKS << (from * 4)) & (ALL_BLOCKS >> (12 - to * 4));
}

// @ts-ignore: decorator
@inline
function clamp(value: i32, last: i32): i32 {
	return min(max(value, 0), last);
}

/**
 * Whether any 4x4 block inside a rectangle of samples is set in `marks`, after changing the bits in
 * `flip`. Samples outside the picture are its border's.
 */
export function overlaps(
	marks: usize,
	flip: i32,
	mbWidth: i32,
	mbHeight: i32,
	left: i32,
	top: i32,
	right: i32,
	bottom: i32
): bool {
	const x0 = clamp(left >> 2, mbWidth * 4 - 1);
	const x1 = clamp(right >> 2, mbWidth * 4 - 1);
	const y0 = clamp(top >> 2, mbHeight * 4 - 1);
	const y1 = clamp(bottom >> 2, mbHeight * 4 - 1);
	for (let my = y0 >> 2; my <= y1 >> 2; my++) {
		const inRows = rows(my == y0 >> 2 ? y0 & 3 : 0, my == y1 >> 2 ? y1 & 3 : 3);
		for (let mx = x0 >> 2; mx <= x1 >> 2; mx++) {
			const set = <i32>load<u16>(marks + ((my * mbWidth + mx) << 1)) ^ flip;
			if ((set & inRows) == 0) continue;
			if ((set & inRows & columns(mx == x0 >> 2 ? x0 & 3 : 0, mx == x1 >> 2 ? x1 & 3 : 3)) != 0)
				return true;
		}
	}
	return false;
}

function mark(
	marks: usize,
	mbWidth: i32,
	mbHeight: i32,
	left: i32,
	top: i32,
	right: i32,
	bottom: i32
): void {
	const x0 = clamp(left >> 2, mbWidth * 4 - 1);
	const x1 = clamp(right >> 2, mbWidth * 4 - 1);
	const y0 = clamp(top >> 2, mbHeight * 4 - 1);
	const y1 = clamp(bottom >> 2, mbHeight * 4 - 1);
	for (let my = y0 >> 2; my <= y1 >> 2; my++) {
		const inRows = rows(my == y0 >> 2 ? y0 & 3 : 0, my == y1 >> 2 ? y1 & 3 : 3);
		for (let mx = x0 >> 2; mx <= x1 >> 2; mx++) {
			const at = marks + ((my * mbWidth + mx) << 1);
			const blocks = inRows & columns(mx == x0 >> 2 ? x0 & 3 : 0, mx == x1 >> 2 ? x1 & 3 : 3);
			store<u16>(at, <i32>load<u16>(at) | blocks);
		}
	}
}

/**
 * Mark, or without `marking` look up, what the blocks `own` of an inter macroblock predict from.
 * `lists` has the marks of each reference picture of the slice, or 0 for those to leave out.
 */
export function followMotion(p: Picture, mb: i32, own: i32, lists: usize, marking: bool): bool {
	const width = p.mbWidth;
	const height = p.mbHeight;
	const kind = <i32>load<u8>(p.kind + mb);
	const x = (mb % width) * 16;
	const y = (mb / width) * 16;
	const partWidth = kind <= P_16X16 || kind == P_16X8 ? 4 : 2;
	const partHeight = kind <= P_16X16 || kind == P_8X16 ? 4 : 2;
	for (let py = 0; py < 4; py += partHeight) {
		for (let px = 0; px < 4; px += partWidth) {
			const b8 = (mb << 2) + (py >> 1) * 2 + (px >> 1);
			const target = load<usize>(lists + (<usize>load<u8>(p.ref + b8) << 2));
			if (target == 0) continue;
			const sub = kind == P_8X8 ? <i32>load<u8>(p.sub + b8) : 0;
			const w = sub == SUB_4X8 || sub == SUB_4X4 ? 1 : partWidth;
			const h = sub == SUB_8X4 || sub == SUB_4X4 ? 1 : partHeight;
			for (let by = py; by < py + partHeight; by += h) {
				for (let bx = px; bx < px + partWidth; bx += w) {
					const part = own & columns(bx, bx + w - 1) & rows(by, by + h - 1);
					if (part == 0) continue;
					// Only the rows and columns that are asked for.
					const across = (part | (part >> 4) | (part >> 8) | (part >> 12)) & 15;
					const x0 = ctz(across);
					const x1 = 31 - clz(across);
					const y0 = ctz(part) >> 2;
					const y1 = (31 - clz(part)) >> 2;
					const at = p.mv + ((mb * 16 + by * 4 + bx) << 2);
					const mvx = <i32>load<i16>(at);
					const mvy = <i32>load<i16>(at, 2);
					const left = x + x0 * 4 + (mvx >> 2) - (mvx & 3 ? 2 : 0);
					const right = x + x1 * 4 + 3 + (mvx >> 2) + (mvx & 7 ? 3 : 0);
					const top = y + y0 * 4 + (mvy >> 2) - (mvy & 3 ? 2 : 0);
					const bottom = y + y1 * 4 + 3 + (mvy >> 2) + (mvy & 7 ? 3 : 0);
					if (marking) mark(target, width, height, left, top, right, bottom);
					else if (overlaps(target, 0, width, height, left, top, right, bottom)) return true;
				}
			}
		}
	}
	return false;
}

/** A cheap test, for macroblocks with one vector, whether they can read a sample inside a box. */
export function mayReach(p: Picture, mb: i32, left: i32, top: i32, right: i32, bottom: i32): bool {
	const vector = p.mv + (mb << 6);
	const x = (mb % p.mbWidth) * 16 + (<i32>load<i16>(vector) >> 2);
	const y = (mb / p.mbWidth) * 16 + (<i32>load<i16>(vector, 2) >> 2);
	return (
		max(x + 18, 0) >= left &&
		min(x - 2, p.mbWidth * 16 - 1) < right &&
		max(y + 18, 0) >= top &&
		min(y - 2, p.mbHeight * 16 - 1) < bottom
	);
}

/** One row of macroblocks with room around it, and one after growing. Rows have at most 1024. */
const lines: usize = memory.data(1024 + 64, 16);
const grown: usize = memory.data(1024 + 16, 16);

/** Grow the set macroblocks of `map` by `steps` in all eight directions. `out` gets 0 or 1. */
export function dilate(map: usize, out: usize, mbWidth: i32, mbHeight: i32, steps: i32): void {
	const zero = i8x16.splat(0);
	const one = i8x16.splat(1);
	const pad: usize = (steps + 15) & ~15;
	const scratch = lines;
	memory.fill(scratch, 0, pad * 2 + mbWidth + 16);
	memory.fill(out, 0, mbWidth * mbHeight);
	for (let y = 0; y < mbHeight; y++) {
		const row = map + y * mbWidth;
		let any = zero;
		memory.copy(scratch + pad, row, mbWidth);
		for (let x = 0; x < mbWidth; x += 16) any = v128.or(any, v128.load(scratch + pad + x));
		if (!v128.any_true(any)) continue;
		for (let x = 0; x < mbWidth; x += 16) {
			const at = scratch + pad + x;
			let sum = v128.load(at);
			for (let i = 1; i <= steps; i++)
				sum = v128.or(sum, v128.or(v128.load(at - i), v128.load(at + i)));
			v128.store(grown + x, v128.and(i8x16.ne(sum, zero), one));
		}
		for (let to = max(0, y - steps); to <= min(mbHeight - 1, y + steps); to++) {
			const target = out + to * mbWidth;
			let x = 0;
			for (; x + 16 <= mbWidth; x += 16)
				v128.store(target + x, v128.or(v128.load(target + x), v128.load(grown + x)));
			for (; x < mbWidth; x++) store<u8>(target + x, load<u8>(target + x) | load<u8>(grown + x));
		}
	}
}
/** The least number of steps `map` must grow by to hold everything in `other`, up to `most`. */
export function stepsToCover(
	map: usize,
	other: usize,
	mbWidth: i32,
	mbHeight: i32,
	most: i32,
	scratch: usize
): i32 {
	const count = mbWidth * mbHeight;
	for (let steps = 0; steps < most; steps++) {
		dilate(map, scratch, mbWidth, mbHeight, steps);
		let missing = 0;
		for (let mb = 0; mb < count; mb++)
			missing |= (load<u8>(other + mb) != 0 ? 1 : 0) & (load<u8>(scratch + mb) ^ 1);
		if (missing == 0) return steps;
	}
	return most;
}

/** Influence of a covered block, and the most that a change outside the covers keeps. */
const COVERED = 255;
const FOLLOWED = 51;
/** Below this, a small difference is lost in rounding. */
const LOST = 13;

// @ts-ignore: decorator
@inline
function planOf(lists: usize, slice: i32, ref: i32): Plan {
	return changetype<Plan>(load<usize>(lists + ((slice * SLICE_REFS + ref) << 2)));
}

/**
 * Guess which macroblocks a decoder will show differently when the ones in `cover` are replaced.
 * Changes travel along the motion and fade where a block takes only a little of them. A guess is
 * enough: whoever follows the changes notices when it was too small. `lists` has the plans of the
 * reference pictures by slice, 0 for a slice without any.
 */
export function expectChanges(p: Picture, plan: Plan, lists: usize): void {
	const width = p.mbWidth;
	const count = p.mbCount;
	const cover = plan.cover;
	const changes = plan.changes;
	const influence = plan.influence;
	const stride = width * 4;
	const lastX = stride - 1;
	const lastY = p.mbHeight * 4 - 1;
	memory.fill(influence, 0, count * 16);
	memory.fill(changes, 0, count);
	let left = width;
	let right = -1;
	let top = -1;
	let bottom = -1;
	let mbX = -1;
	let mbY = 0;
	for (let mb = 0; mb < count; mb++) {
		if (++mbX == width) {
			mbX = 0;
			mbY++;
		}
		const at = influence + (mbY * 4 * stride + mbX * 4);
		const kind = <i32>load<u8>(p.kind + mb);
		const slice = <i32>load<u8>(p.slice + mb);
		let value = 0;
		if (load<u8>(cover + mb) != 0) value = COVERED;
		else if (kind >= I_4X4) {
			// In I slices the neighbours of a cover are coded exactly.
			if (load<usize>(lists + ((slice * SLICE_REFS) << 2)) == 0) continue;
			if (
				(mbX > 0 && load<u8>(changes + mb - 1) != 0) ||
				(mbY > 0 && load<u8>(changes + mb - width) != 0)
			)
				value = FOLLOWED;
			else continue;
		}
		if (value != 0) {
			const four = value * 0x01010101;
			for (let y = 0; y < 4; y++) store<u32>(at + y * stride, four);
		} else {
			const refs = p.ref + (mb << 2);
			if (kind <= P_16X16) {
				const from = planOf(lists, slice, load<u8>(refs));
				if (!mayReach(p, mb, from.left, from.top, from.right, from.bottom)) continue;
			}
			let any = false;
			for (let ras = 0; ras < 16; ras++) {
				const from = planOf(lists, slice, load<u8>(refs + (ras >> 3) * 2 + ((ras & 3) >> 1))).influence;
				const vector = p.mv + ((mb * 16 + ras) << 2);
				const x = (mbX * 4 + (ras & 3)) * 4 + (<i32>load<i16>(vector) >> 2);
				const y = (mbY * 4 + (ras >> 2)) * 4 + (<i32>load<i16>(vector, 2) >> 2);
				const x0 = clamp(x >> 2, lastX);
				const x1 = clamp((x >> 2) + 1, lastX);
				const upper = from + clamp(y >> 2, lastY) * stride;
				const lower = from + clamp((y >> 2) + 1, lastY) * stride;
				const a = <i32>load<u8>(upper + x0);
				const b = <i32>load<u8>(upper + x1);
				const c = <i32>load<u8>(lower + x0);
				const d = <i32>load<u8>(lower + x1);
				if ((a | b | c | d) == 0) continue;
				let taken = FOLLOWED;
				if (max(max(a, b), max(c, d)) != COVERED) {
					const over = x & 3;
					const down = y & 3;
					taken = ((4 - down) * ((4 - over) * a + over * b) + down * ((4 - over) * c + over * d)) >> 4;
				}
				if (taken < LOST) continue;
				store<u8>(at + (ras >> 2) * stride + (ras & 3), min(taken, FOLLOWED));
				any = true;
			}
			if (!any) continue;
		}
		store<u8>(changes + mb, 1);
		left = min(left, mbX);
		right = max(right, mbX);
		bottom = mbY;
		if (top < 0) top = mbY;
	}
	plan.left = left * 16;
	plan.right = (right + 1) * 16;
	plan.top = top * 16;
	plan.bottom = (bottom + 1) * 16;
}

/** Samples each Intra4x4PredMode reads, as AVAILABLE_* bits. */
const INTRA_4X4_READS: usize = memory.data<u8>([2, 1, 3, 6, 11, 11, 11, 6, 1]);
/** Samples each Intra16x16PredMode and each intra_chroma_pred_mode reads. */
const INTRA_16X16_READS: usize = memory.data<u8>([2, 1, 3, 11]);
const INTRA_CHROMA_READS: usize = memory.data<u8>([3, 1, 2, 11]);

/** Neighbouring macroblocks an intra macroblock predicts from, before checking they exist. */
function intraReads(p: Picture, mb: i32): i32 {
	let reads = <i32>load<u8>(INTRA_CHROMA_READS + <usize>load<u8>(p.intraChromaMode + mb));
	const kind = <i32>load<u8>(p.kind + mb);
	if (kind == I_8X8) return AVAILABLE_LEFT | AVAILABLE_TOP | AVAILABLE_TOP_LEFT | AVAILABLE_TOP_RIGHT;
	if (kind == I_16X16) return reads | load<u8>(INTRA_16X16_READS + <usize>load<u8>(p.intra16Mode + mb));
	const modes = p.intraMode + (mb << 4);
	for (let i = 0; i < 4; i++) {
		const top = <i32>load<u8>(INTRA_4X4_READS + <usize>load<u8>(modes + i));
		if (top & (AVAILABLE_TOP | AVAILABLE_TOP_LEFT)) reads |= AVAILABLE_TOP;
		const left = <i32>load<u8>(INTRA_4X4_READS + <usize>load<u8>(modes + i * 4));
		if (left & (AVAILABLE_LEFT | AVAILABLE_TOP_LEFT)) reads |= AVAILABLE_LEFT;
		if (i == 0) reads |= top & AVAILABLE_TOP_LEFT;
		if (i == 3) reads |= top & AVAILABLE_TOP_RIGHT;
	}
	return reads;
}

// @ts-ignore: decorator
@inline
function addBlocks(marks: usize, mb: i32, blocks: i32): void {
	const at = marks + (mb << 1);
	store<u16>(at, <i32>load<u16>(at) | blocks);
}

/**
 * Find what to reconstruct and filter so that everything in `plan.known` comes out as a full decode
 * leaves it, and add what that predicts from to the marks in `lists`. `blocks` and `scratch` have
 * two bytes per macroblock. Go through the pictures backwards.
 */
export function requireSamples(p: Picture, plan: Plan, lists: usize, blocks: usize, scratch: usize): void {
	const count = p.mbCount;
	const width = p.mbWidth;
	const reconstruct = plan.reconstruct;
	const filter = plan.filter;
	memory.copy(blocks, plan.known, count << 1);
	dependencies(p, scratch, blocks);
	let left = width;
	let right = 0;
	let top = p.mbHeight;
	let bottom = 0;
	for (let y = 0; y < p.mbHeight; y++) {
		for (let x = 0; x < width; x++) {
			const mb = y * width + x;
			const wanted = load<u16>(blocks + (mb << 1)) != 0;
			store<u8>(filter + mb, wanted ? 1 : 0);
			if (!wanted) continue;
			left = min(left, x);
			right = max(right, x + 1);
			top = min(top, y);
			bottom = y + 1;
		}
	}
	plan.filterLeft = left;
	plan.filterTop = top;
	plan.filterRight = right;
	plan.filterBottom = bottom;
	for (let mb = count - 1; mb >= 0; mb--) {
		const own = <i32>load<u16>(blocks + (mb << 1));
		store<u8>(reconstruct + mb, own != 0 ? 1 : 0);
		if (own == 0) continue;
		const kind = <i32>load<u8>(p.kind + mb);
		if (kind < I_4X4) {
			followMotion(p, mb, own, lists + ((<usize>load<u8>(p.slice + mb) * SLICE_REFS) << 2), true);
		} else if (kind != I_PCM) {
			const reads = intraReads(p, mb) & intraNeighbours(p, mb);
			if (reads & AVAILABLE_LEFT) addBlocks(blocks, mb - 1, 0x8888);
			if (reads & AVAILABLE_TOP) addBlocks(blocks, mb - width, 0xf000);
			if (reads & AVAILABLE_TOP_LEFT) addBlocks(blocks, mb - width - 1, 0x8000);
			if (reads & AVAILABLE_TOP_RIGHT) addBlocks(blocks, mb - width + 1, 0x3000);
		}
	}
	const drawn = plan.drawn;
	dilate(plan.needed, drawn, width, p.mbHeight, FILTER_ROOM);
	for (let mb = 0; mb < count; mb++)
		store<u8>(drawn + mb, load<u8>(drawn + mb) & load<u8>(reconstruct + mb));
}

/**
 * Ask for the macroblocks in `plan.needed`, or with a `margin` from 0 on for those that are expected
 * to change and that many around them.
 */
export function startPlan(p: Picture, plan: Plan, margin: i32): void {
	if (margin >= 0) dilate(plan.changes, plan.needed, p.mbWidth, p.mbHeight, margin);
	for (let mb = 0; mb < p.mbCount; mb++)
		store<u16>(plan.known + (mb << 1), load<u8>(plan.needed + mb) != 0 ? ALL_BLOCKS : 0);
}
