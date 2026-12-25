/**
 * Motion compensation (8.4.2.2): quarter sample luma, eighth sample chroma.
 * All 16 quarter-sample luma positions run in a single fused SIMD pass (no intermediate
 * second-buffer passes or horizontal-lane memory round-trips), and chroma pairs U and V.
 */
import { Planes } from './layout';

const PAD_STRIDE = 32;
const padded: usize = memory.data(PAD_STRIDE * 24, 16);

/** Store 8 samples, or 4 when `width` is 4. */
// @ts-ignore: decorator
@inline
function storeSamples(at: usize, bytes: v128, width: i32): void {
	if (width == 4) v128.store32_lane(at, bytes, 0);
	else v128.store64_lane(at, bytes, 0);
}

// @ts-ignore: decorator
@inline
function sixTaps(a: v128, b: v128, c: v128, d: v128, e: v128, f: v128): v128 {
	const middle = i16x8.shl(i16x8.add(c, d), 2);
	const rest = i16x8.sub(middle, i16x8.add(b, e));
	return i16x8.add(i16x8.add(a, f), i16x8.add(rest, i16x8.shl(rest, 2)));
}

/** 6-tap horizontal filter on 8 samples starting at `s` (unshifted i16x8). */
// @ts-ignore: decorator
@inline
function h6(s: usize): v128 {
	return sixTaps(
		v128.load8x8_u(s - 2),
		v128.load8x8_u(s - 1),
		v128.load8x8_u(s),
		v128.load8x8_u(s + 1),
		v128.load8x8_u(s + 2),
		v128.load8x8_u(s + 3)
	);
}

// @ts-ignore: decorator
@inline
function roundSamples(sum: v128): v128 {
	const value = i16x8.shr_s(i16x8.add(sum, i16x8.splat(16)), 5);
	return i8x16.narrow_i16x8_u(value, value);
}

// @ts-ignore: decorator
@inline
function roundPair(lo: v128, hi: v128): v128 {
	const c16 = i16x8.splat(16);
	return i8x16.narrow_i16x8_u(i16x8.shr_s(i16x8.add(lo, c16), 5), i16x8.shr_s(i16x8.add(hi, c16), 5));
}

/**
 * Vertical 6-tap on six unshifted horizontal 6-tap rows -> 8 rounded bytes in low 8 lanes.
 * Uses `i32x4.dot_i16x8_s` (single hardware `pmaddwd`) for `20 * (c + d) - 5 * (b + e)`.
 */
// @ts-ignore: decorator
@inline
function centre8(a: v128, b: v128, c: v128, d: v128, e: v128, f: v128): v128 {
	const af = i16x8.add(a, f);
	const be = i16x8.add(b, e);
	const cd = i16x8.add(c, d);
	const weights = i32x4.splat(20 | (-5 << 16));
	const v512 = i32x4.splat(512);
	const low = i32x4.shr_s(
		i32x4.add(
			i32x4.dot_i16x8_s(i16x8.shuffle(cd, be, 0, 8, 1, 9, 2, 10, 3, 11), weights),
			i32x4.add(i32x4.extend_low_i16x8_s(af), v512)
		),
		10
	);
	const high = i32x4.shr_s(
		i32x4.add(
			i32x4.dot_i16x8_s(i16x8.shuffle(cd, be, 4, 12, 5, 13, 6, 14, 7, 15), weights),
			i32x4.add(i32x4.extend_high_i16x8_s(af), v512)
		),
		10
	);
	const words = i16x8.narrow_i32x4_s(low, high);
	return i8x16.narrow_i16x8_u(words, words);
}

function copyBlock(
	src: usize,
	stride: usize,
	dst: usize,
	outStride: usize,
	width: i32,
	height: i32
): void {
	if (width == 16) {
		for (let y = 0; y < height; y++, src += stride, dst += outStride) v128.store(dst, v128.load(src));
	} else if (width == 8) {
		for (let y = 0; y < height; y++, src += stride, dst += outStride) store<u64>(dst, load<u64>(src));
	} else if (width == 4) {
		for (let y = 0; y < height; y++, src += stride, dst += outStride) store<u32>(dst, load<u32>(src));
	} else {
		for (let y = 0; y < height; y++, src += stride, dst += outStride) store<u16>(dst, load<u16>(src));
	}
}

/** Horizontal half-sample or quarter-sample (`blend` = -1 half, 0 or 1 quarter). */
function filterHorizontal(
	src: usize,
	stride: usize,
	dst: usize,
	outStride: usize,
	width: i32,
	height: i32,
	blend: i32
): void {
	if (width == 16) {
		if (blend < 0) {
			for (let y = 0; y < height; y++, src += stride, dst += outStride) {
				v128.store(dst, roundPair(h6(src), h6(src + 8)));
			}
		} else {
			const off = <usize>blend;
			for (let y = 0; y < height; y++, src += stride, dst += outStride) {
				v128.store(dst, i8x16.avgr_u(roundPair(h6(src), h6(src + 8)), v128.load(src + off)));
			}
		}
		return;
	}
	if (blend < 0) {
		for (let y = 0; y < height; y++, src += stride, dst += outStride) {
			storeSamples(dst, roundSamples(h6(src)), width);
		}
	} else {
		const off = <usize>blend;
		for (let y = 0; y < height; y++, src += stride, dst += outStride) {
			storeSamples(dst, i8x16.avgr_u(roundSamples(h6(src)), v128.load64_zero(src + off)), width);
		}
	}
}

/**
 * Vertical half-sample or quarter-sample (`blend` = -1 half, 0 or 1 quarter).
 * Keeps the 5-row sliding window already extended as `i16x8` so each row extends only once.
 */
function filterVertical(
	src: usize,
	stride: usize,
	dst: usize,
	outStride: usize,
	width: i32,
	height: i32,
	blend: i32
): void {
	const s2 = stride << 1;
	const s3 = s2 + stride;
	for (let x = 0; x < width; x += 8) {
		let s = src + x;
		let o = dst + x;
		let a = v128.load8x8_u(s - s2);
		let b = v128.load8x8_u(s - stride);
		let c = v128.load8x8_u(s);
		let d = v128.load8x8_u(s + stride);
		let e = v128.load8x8_u(s + s2);
		s += s3;
		if (blend < 0) {
			for (let y = 0; y < height; y++, s += stride, o += outStride) {
				const f = v128.load8x8_u(s);
				storeSamples(o, roundSamples(sixTaps(a, b, c, d, e, f)), width);
				a = b;
				b = c;
				c = d;
				d = e;
				e = f;
			}
		} else if (blend == 0) {
			for (let y = 0; y < height; y++, s += stride, o += outStride) {
				const f = v128.load8x8_u(s);
				storeSamples(
					o,
					i8x16.avgr_u(roundSamples(sixTaps(a, b, c, d, e, f)), i8x16.narrow_i16x8_u(c, c)),
					width
				);
				a = b;
				b = c;
				c = d;
				d = e;
				e = f;
			}
		} else {
			for (let y = 0; y < height; y++, s += stride, o += outStride) {
				const f = v128.load8x8_u(s);
				storeSamples(
					o,
					i8x16.avgr_u(roundSamples(sixTaps(a, b, c, d, e, f)), i8x16.narrow_i16x8_u(d, d)),
					width
				);
				a = b;
				b = c;
				c = d;
				d = e;
				e = f;
			}
		}
	}
}

/**
 * Fused centre 2D 6-tap (`fx == 2`) with optional horizontal quarter blend (`blendH`: -1 for
 * `(2,2)`, 0 for `(2,1)`, 1 for `(2,3)`). Keeps the 6-row horizontal window strictly in registers.
 */
function filterCentreOrH(
	src: usize,
	stride: usize,
	dst: usize,
	outStride: usize,
	width: i32,
	height: i32,
	blendH: i32
): void {
	const s2 = stride << 1;
	const s3 = s2 + stride;
	for (let x = 0; x < width; x += 8) {
		let s = src + x;
		let o = dst + x;
		let a = h6(s - s2);
		let b = h6(s - stride);
		let c = h6(s);
		let d = h6(s + stride);
		let e = h6(s + s2);
		s += s3;
		if (blendH < 0) {
			for (let y = 0; y < height; y++, s += stride, o += outStride) {
				const f = h6(s);
				storeSamples(o, centre8(a, b, c, d, e, f), width);
				a = b;
				b = c;
				c = d;
				d = e;
				e = f;
			}
		} else if (blendH == 0) {
			for (let y = 0; y < height; y++, s += stride, o += outStride) {
				const f = h6(s);
				storeSamples(o, i8x16.avgr_u(centre8(a, b, c, d, e, f), roundSamples(c)), width);
				a = b;
				b = c;
				c = d;
				d = e;
				e = f;
			}
		} else {
			for (let y = 0; y < height; y++, s += stride, o += outStride) {
				const f = h6(s);
				storeSamples(o, i8x16.avgr_u(centre8(a, b, c, d, e, f), roundSamples(d)), width);
				a = b;
				b = c;
				c = d;
				d = e;
				e = f;
			}
		}
	}
}

/**
 * Centre 2D 6-tap averaged with vertical half-sample at `src + colOff` (`(1,2)` and `(3,2)`).
 * Writes the vertical half-sample into `dst` (L1-resident) first, then averages with `centre8`,
 * keeping register pressure to 5 `v128`s per loop so XMM registers never spill.
 */
function filterCentreAndV(
	src: usize,
	stride: usize,
	dst: usize,
	outStride: usize,
	width: i32,
	height: i32,
	colOff: usize
): void {
	const s2 = stride << 1;
	const s3 = s2 + stride;
	for (let x = 0; x < width; x += 8) {
		let vs = src + x + colOff;
		let o = dst + x;
		let va = v128.load8x8_u(vs - s2);
		let vb = v128.load8x8_u(vs - stride);
		let vc = v128.load8x8_u(vs);
		let vd = v128.load8x8_u(vs + stride);
		let ve = v128.load8x8_u(vs + s2);
		vs += s3;
		for (let y = 0; y < height; y++, vs += stride, o += outStride) {
			const vf = v128.load8x8_u(vs);
			storeSamples(o, roundSamples(sixTaps(va, vb, vc, vd, ve, vf)), width);
			va = vb;
			vb = vc;
			vc = vd;
			vd = ve;
			ve = vf;
		}

		let s = src + x;
		o = dst + x;
		let a = h6(s - s2);
		let b = h6(s - stride);
		let c = h6(s);
		let d = h6(s + stride);
		let e = h6(s + s2);
		s += s3;
		for (let y = 0; y < height; y++, s += stride, o += outStride) {
			const f = h6(s);
			storeSamples(o, i8x16.avgr_u(centre8(a, b, c, d, e, f), v128.load64_zero(o)), width);
			a = b;
			b = c;
			c = d;
			d = e;
			e = f;
		}
	}
}

/**
 * Fused diagonal quarter-sample: average horizontal half-sample and vertical half-sample in 1 pass,
 * keeping the vertical 5-row sliding window extended as `i16x8`.
 */
function filterDiagonalQuarter(
	src: usize,
	stride: usize,
	dst: usize,
	outStride: usize,
	width: i32,
	height: i32,
	colOff: usize,
	rowOff: usize
): void {
	const s2 = stride << 1;
	const s3 = s2 + stride;
	for (let x = 0; x < width; x += 8) {
		let vs = src + x + colOff;
		let hs = src + x + rowOff;
		let o = dst + x;
		let va = v128.load8x8_u(vs - s2);
		let vb = v128.load8x8_u(vs - stride);
		let vc = v128.load8x8_u(vs);
		let vd = v128.load8x8_u(vs + stride);
		let ve = v128.load8x8_u(vs + s2);
		vs += s3;
		for (let y = 0; y < height; y++, hs += stride, vs += stride, o += outStride) {
			const vf = v128.load8x8_u(vs);
			const vBytes = roundSamples(sixTaps(va, vb, vc, vd, ve, vf));
			const hBytes = roundSamples(h6(hs));
			storeSamples(o, i8x16.avgr_u(hBytes, vBytes), width);
			va = vb;
			vb = vc;
			vc = vd;
			vd = ve;
			ve = vf;
		}
	}
}

/** Copy a block that reaches outside the plane, repeating the plane's border using bulk ops. */
function pad(
	plane: usize,
	planeWidth: i32,
	planeHeight: i32,
	x: i32,
	y: i32,
	width: i32,
	height: i32
): void {
	const leftPad = x < 0 ? min(-x, width) : 0;
	const rightStart = max(0, min(width, planeWidth - x));
	const midLen = max(0, rightStart - leftPad);
	const rightPad = width - rightStart;
	const srcX = x + leftPad;
	let prevClampedY = -1;
	let prevOut: usize = 0;
	for (let row = 0; row < height; row++) {
		const cy = min(max(y + row, 0), planeHeight - 1);
		const out = padded + <usize>row * PAD_STRIDE;
		if (cy == prevClampedY) {
			memory.copy(out, prevOut, <usize>width);
			continue;
		}
		const line = plane + <usize>cy * <usize>planeWidth;
		if (leftPad > 0) memory.fill(out, load<u8>(line), <usize>leftPad);
		if (midLen > 0) memory.copy(out + <usize>leftPad, line + <usize>srcX, <usize>midLen);
		if (rightPad > 0) memory.fill(out + <usize>rightStart, load<u8>(line + <usize>(planeWidth - 1)), <usize>rightPad);
		prevClampedY = cy;
		prevOut = out;
	}
}

/** Quarter sample luma from a source that has every sample the filters read. */
// @ts-ignore: decorator
@inline
function interpolateLuma(
	src: usize,
	stride: usize,
	fx: i32,
	fy: i32,
	dst: usize,
	outStride: usize,
	width: i32,
	height: i32
): void {
	if (fy == 0) {
		if (fx == 0) copyBlock(src, stride, dst, outStride, width, height);
		else filterHorizontal(src, stride, dst, outStride, width, height, fx == 2 ? -1 : fx >> 1);
		return;
	}
	if (fx == 0) {
		filterVertical(src, stride, dst, outStride, width, height, fy == 2 ? -1 : fy >> 1);
		return;
	}
	if (fx == 2) {
		filterCentreOrH(src, stride, dst, outStride, width, height, fy == 2 ? -1 : fy >> 1);
		return;
	}
	if (fy == 2) {
		filterCentreAndV(src, stride, dst, outStride, width, height, <usize>(fx >> 1));
		return;
	}
	filterDiagonalQuarter(
		src,
		stride,
		dst,
		outStride,
		width,
		height,
		<usize>(fx >> 1),
		<usize>(fy >> 1) * stride
	);
}

// @ts-ignore: decorator
@inline
function storeChroma1(dst: usize, bytes: v128, width: i32): void {
	if (width == 8) v128.store64_lane(dst, bytes, 0);
	else if (width == 4) v128.store32_lane(dst, bytes, 0);
	else v128.store16_lane(dst, bytes, 0);
}

/** Bilinear chroma for one plane (used when padded or for single-plane weighted chroma). */
function interpolateChroma1(
	src: usize,
	stride: usize,
	fx: i32,
	fy: i32,
	dst: usize,
	outStride: usize,
	width: i32,
	height: i32
): void {
	if ((fx | fy) == 0) {
		copyBlock(src, stride, dst, outStride, width, height);
		return;
	}
	if (fy == 0) {
		if (fx == 4) {
			for (let y = 0; y < height; y++, src += stride, dst += outStride) {
				storeChroma1(dst, i8x16.avgr_u(v128.load64_zero(src), v128.load64_zero(src + 1)), width);
			}
			return;
		}
		const vfx = i16x8.splat(<i16>fx);
		const r4 = i16x8.splat(4);
		for (let y = 0; y < height; y++, src += stride, dst += outStride) {
			const a = v128.load8x8_u(src);
			const val = i16x8.shr_u(
				i16x8.add(i16x8.add(i16x8.shl(a, 3), i16x8.mul(i16x8.sub(v128.load8x8_u(src + 1), a), vfx)), r4),
				3
			);
			storeChroma1(dst, i8x16.narrow_i16x8_u(val, val), width);
		}
		return;
	}
	if (fx == 0) {
		if (fy == 4) {
			let a = v128.load64_zero(src);
			for (let y = 0; y < height; y++, dst += outStride) {
				src += stride;
				const c = v128.load64_zero(src);
				storeChroma1(dst, i8x16.avgr_u(a, c), width);
				a = c;
			}
			return;
		}
		const vfy = i16x8.splat(<i16>fy);
		const r4 = i16x8.splat(4);
		let a = v128.load8x8_u(src);
		for (let y = 0; y < height; y++, dst += outStride) {
			src += stride;
			const c = v128.load8x8_u(src);
			const val = i16x8.shr_u(
				i16x8.add(i16x8.add(i16x8.shl(a, 3), i16x8.mul(i16x8.sub(c, a), vfy)), r4),
				3
			);
			storeChroma1(dst, i8x16.narrow_i16x8_u(val, val), width);
			a = c;
		}
		return;
	}
	if (fx == 4 && fy == 4) {
		const r2 = i16x8.splat(2);
		let t = i16x8.add(v128.load8x8_u(src), v128.load8x8_u(src + 1));
		for (let y = 0; y < height; y++, dst += outStride) {
			src += stride;
			const b = i16x8.add(v128.load8x8_u(src), v128.load8x8_u(src + 1));
			const val = i16x8.shr_u(i16x8.add(i16x8.add(t, b), r2), 2);
			storeChroma1(dst, i8x16.narrow_i16x8_u(val, val), width);
			t = b;
		}
		return;
	}
	if (fy == 4) {
		const vfx = i16x8.splat(<i16>fx);
		const r8 = i16x8.splat(8);
		const a0 = v128.load8x8_u(src);
		let t = i16x8.add(i16x8.shl(a0, 3), i16x8.mul(i16x8.sub(v128.load8x8_u(src + 1), a0), vfx));
		for (let y = 0; y < height; y++, dst += outStride) {
			src += stride;
			const c = v128.load8x8_u(src);
			const b = i16x8.add(i16x8.shl(c, 3), i16x8.mul(i16x8.sub(v128.load8x8_u(src + 1), c), vfx));
			const val = i16x8.shr_u(i16x8.add(i16x8.add(t, b), r8), 4);
			storeChroma1(dst, i8x16.narrow_i16x8_u(val, val), width);
			t = b;
		}
		return;
	}
	if (fx == 4) {
		const vfy = i16x8.splat(<i16>fy);
		const r8 = i16x8.splat(8);
		let t = i16x8.add(v128.load8x8_u(src), v128.load8x8_u(src + 1));
		for (let y = 0; y < height; y++, dst += outStride) {
			src += stride;
			const b = i16x8.add(v128.load8x8_u(src), v128.load8x8_u(src + 1));
			const val = i16x8.shr_u(
				i16x8.add(i16x8.add(i16x8.shl(t, 3), i16x8.mul(i16x8.sub(b, t), vfy)), r8),
				4
			);
			storeChroma1(dst, i8x16.narrow_i16x8_u(val, val), width);
			t = b;
		}
		return;
	}
	const vfx = i16x8.splat(<i16>fx);
	const vfy = i16x8.splat(<i16>fy);
	const round = i16x8.splat(32);
	const a0 = v128.load8x8_u(src);
	let t = i16x8.add(i16x8.shl(a0, 3), i16x8.mul(i16x8.sub(v128.load8x8_u(src + 1), a0), vfx));
	for (let y = 0; y < height; y++, dst += outStride) {
		src += stride;
		const c = v128.load8x8_u(src);
		const b = i16x8.add(i16x8.shl(c, 3), i16x8.mul(i16x8.sub(v128.load8x8_u(src + 1), c), vfx));
		const val = i16x8.shr_u(
			i16x8.add(i16x8.add(i16x8.shl(t, 3), i16x8.mul(i16x8.sub(b, t), vfy)), round),
			6
		);
		storeChroma1(dst, i8x16.narrow_i16x8_u(val, val), width);
		t = b;
	}
}

/**
 * Paired U+V bilinear chroma for in-bounds blocks. Uses factored 2-multiply bilinear and
 * zero/1-multiply fast paths when `fx == 4` or `fy == 4` (odd integer luma vectors).
 * For `width <= 4`, packs U (low 4 lanes) and V (high 4 lanes) into one `i16x8`.
 */
function interpolateChromaPair(
	srcU: usize,
	srcV: usize,
	stride: usize,
	fx: i32,
	fy: i32,
	dstU: usize,
	dstV: usize,
	outStride: usize,
	width: i32,
	height: i32
): void {
	if ((fx | fy) == 0) {
		copyBlock(srcU, stride, dstU, outStride, width, height);
		copyBlock(srcV, stride, dstV, outStride, width, height);
		return;
	}
	if (width == 8) {
		if (fy == 0) {
			if (fx == 4) {
				for (let y = 0; y < height; y++, srcU += stride, srcV += stride, dstU += outStride, dstV += outStride) {
					const a = v128.load64_lane(srcV, v128.load64_zero(srcU), 1);
					const b = v128.load64_lane(srcV + 1, v128.load64_zero(srcU + 1), 1);
					const bytes = i8x16.avgr_u(a, b);
					v128.store64_lane(dstU, bytes, 0);
					v128.store64_lane(dstV, bytes, 1);
				}
				return;
			}
			const vfx = i16x8.splat(<i16>fx);
			const r4 = i16x8.splat(4);
			for (let y = 0; y < height; y++, srcU += stride, srcV += stride, dstU += outStride, dstV += outStride) {
				const au = v128.load8x8_u(srcU);
				const av = v128.load8x8_u(srcV);
				const su = i16x8.shr_u(
					i16x8.add(i16x8.add(i16x8.shl(au, 3), i16x8.mul(i16x8.sub(v128.load8x8_u(srcU + 1), au), vfx)), r4),
					3
				);
				const sv = i16x8.shr_u(
					i16x8.add(i16x8.add(i16x8.shl(av, 3), i16x8.mul(i16x8.sub(v128.load8x8_u(srcV + 1), av), vfx)), r4),
					3
				);
				const bytes = i8x16.narrow_i16x8_u(su, sv);
				v128.store64_lane(dstU, bytes, 0);
				v128.store64_lane(dstV, bytes, 1);
			}
			return;
		}
		if (fx == 0) {
			if (fy == 4) {
				let a = v128.load64_lane(srcV, v128.load64_zero(srcU), 1);
				for (let y = 0; y < height; y++, dstU += outStride, dstV += outStride) {
					srcU += stride;
					srcV += stride;
					const c = v128.load64_lane(srcV, v128.load64_zero(srcU), 1);
					const bytes = i8x16.avgr_u(a, c);
					v128.store64_lane(dstU, bytes, 0);
					v128.store64_lane(dstV, bytes, 1);
					a = c;
				}
				return;
			}
			const vfy = i16x8.splat(<i16>fy);
			const r4 = i16x8.splat(4);
			let au = v128.load8x8_u(srcU);
			let av = v128.load8x8_u(srcV);
			for (let y = 0; y < height; y++, dstU += outStride, dstV += outStride) {
				srcU += stride;
				srcV += stride;
				const cu = v128.load8x8_u(srcU);
				const cv = v128.load8x8_u(srcV);
				const su = i16x8.shr_u(
					i16x8.add(i16x8.add(i16x8.shl(au, 3), i16x8.mul(i16x8.sub(cu, au), vfy)), r4),
					3
				);
				const sv = i16x8.shr_u(
					i16x8.add(i16x8.add(i16x8.shl(av, 3), i16x8.mul(i16x8.sub(cv, av), vfy)), r4),
					3
				);
				const bytes = i8x16.narrow_i16x8_u(su, sv);
				v128.store64_lane(dstU, bytes, 0);
				v128.store64_lane(dstV, bytes, 1);
				au = cu;
				av = cv;
			}
			return;
		}
		if (fx == 4 && fy == 4) {
			const r2 = i16x8.splat(2);
			let tu = i16x8.add(v128.load8x8_u(srcU), v128.load8x8_u(srcU + 1));
			let tv = i16x8.add(v128.load8x8_u(srcV), v128.load8x8_u(srcV + 1));
			for (let y = 0; y < height; y++, dstU += outStride, dstV += outStride) {
				srcU += stride;
				srcV += stride;
				const bu = i16x8.add(v128.load8x8_u(srcU), v128.load8x8_u(srcU + 1));
				const bv = i16x8.add(v128.load8x8_u(srcV), v128.load8x8_u(srcV + 1));
				const bytes = i8x16.narrow_i16x8_u(
					i16x8.shr_u(i16x8.add(i16x8.add(tu, bu), r2), 2),
					i16x8.shr_u(i16x8.add(i16x8.add(tv, bv), r2), 2)
				);
				v128.store64_lane(dstU, bytes, 0);
				v128.store64_lane(dstV, bytes, 1);
				tu = bu;
				tv = bv;
			}
			return;
		}
		if (fy == 4) {
			const vfx = i16x8.splat(<i16>fx);
			const r8 = i16x8.splat(8);
			const au = v128.load8x8_u(srcU);
			const av = v128.load8x8_u(srcV);
			let tu = i16x8.add(i16x8.shl(au, 3), i16x8.mul(i16x8.sub(v128.load8x8_u(srcU + 1), au), vfx));
			let tv = i16x8.add(i16x8.shl(av, 3), i16x8.mul(i16x8.sub(v128.load8x8_u(srcV + 1), av), vfx));
			for (let y = 0; y < height; y++, dstU += outStride, dstV += outStride) {
				srcU += stride;
				srcV += stride;
				const cu = v128.load8x8_u(srcU);
				const cv = v128.load8x8_u(srcV);
				const bu = i16x8.add(i16x8.shl(cu, 3), i16x8.mul(i16x8.sub(v128.load8x8_u(srcU + 1), cu), vfx));
				const bv = i16x8.add(i16x8.shl(cv, 3), i16x8.mul(i16x8.sub(v128.load8x8_u(srcV + 1), cv), vfx));
				const bytes = i8x16.narrow_i16x8_u(
					i16x8.shr_u(i16x8.add(i16x8.add(tu, bu), r8), 4),
					i16x8.shr_u(i16x8.add(i16x8.add(tv, bv), r8), 4)
				);
				v128.store64_lane(dstU, bytes, 0);
				v128.store64_lane(dstV, bytes, 1);
				tu = bu;
				tv = bv;
			}
			return;
		}
		if (fx == 4) {
			const vfy = i16x8.splat(<i16>fy);
			const r8 = i16x8.splat(8);
			let tu = i16x8.add(v128.load8x8_u(srcU), v128.load8x8_u(srcU + 1));
			let tv = i16x8.add(v128.load8x8_u(srcV), v128.load8x8_u(srcV + 1));
			for (let y = 0; y < height; y++, dstU += outStride, dstV += outStride) {
				srcU += stride;
				srcV += stride;
				const bu = i16x8.add(v128.load8x8_u(srcU), v128.load8x8_u(srcU + 1));
				const bv = i16x8.add(v128.load8x8_u(srcV), v128.load8x8_u(srcV + 1));
				const su = i16x8.shr_u(
					i16x8.add(i16x8.add(i16x8.shl(tu, 3), i16x8.mul(i16x8.sub(bu, tu), vfy)), r8),
					4
				);
				const sv = i16x8.shr_u(
					i16x8.add(i16x8.add(i16x8.shl(tv, 3), i16x8.mul(i16x8.sub(bv, tv), vfy)), r8),
					4
				);
				const bytes = i8x16.narrow_i16x8_u(su, sv);
				v128.store64_lane(dstU, bytes, 0);
				v128.store64_lane(dstV, bytes, 1);
				tu = bu;
				tv = bv;
			}
			return;
		}
		const vfx = i16x8.splat(<i16>fx);
		const vfy = i16x8.splat(<i16>fy);
		const round = i16x8.splat(32);
		const au = v128.load8x8_u(srcU);
		const av = v128.load8x8_u(srcV);
		let tu = i16x8.add(i16x8.shl(au, 3), i16x8.mul(i16x8.sub(v128.load8x8_u(srcU + 1), au), vfx));
		let tv = i16x8.add(i16x8.shl(av, 3), i16x8.mul(i16x8.sub(v128.load8x8_u(srcV + 1), av), vfx));
		for (let y = 0; y < height; y++, dstU += outStride, dstV += outStride) {
			srcU += stride;
			srcV += stride;
			const cu = v128.load8x8_u(srcU);
			const cv = v128.load8x8_u(srcV);
			const bu = i16x8.add(i16x8.shl(cu, 3), i16x8.mul(i16x8.sub(v128.load8x8_u(srcU + 1), cu), vfx));
			const bv = i16x8.add(i16x8.shl(cv, 3), i16x8.mul(i16x8.sub(v128.load8x8_u(srcV + 1), cv), vfx));
			const su = i16x8.shr_u(
				i16x8.add(i16x8.add(i16x8.shl(tu, 3), i16x8.mul(i16x8.sub(bu, tu), vfy)), round),
				6
			);
			const sv = i16x8.shr_u(
				i16x8.add(i16x8.add(i16x8.shl(tv, 3), i16x8.mul(i16x8.sub(bv, tv), vfy)), round),
				6
			);
			const bytes = i8x16.narrow_i16x8_u(su, sv);
			v128.store64_lane(dstU, bytes, 0);
			v128.store64_lane(dstV, bytes, 1);
			tu = bu;
			tv = bv;
		}
		return;
	}

	// width == 4 or width == 2: pack U into lanes 0..3 and V into lanes 4..7 of one i16x8 vector.
	if (fy == 0) {
		if (fx == 4) {
			for (let y = 0; y < height; y++, srcU += stride, srcV += stride, dstU += outStride, dstV += outStride) {
				const bytes = i8x16.avgr_u(
					v128.load32_lane(srcV, v128.load32_zero(srcU), 1),
					v128.load32_lane(srcV + 1, v128.load32_zero(srcU + 1), 1)
				);
				if (width == 4) {
					v128.store32_lane(dstU, bytes, 0);
					v128.store32_lane(dstV, bytes, 1);
				} else {
					v128.store16_lane(dstU, bytes, 0);
					v128.store16_lane(dstV, bytes, 2);
				}
			}
			return;
		}
		const vfx = i16x8.splat(<i16>fx);
		const r4 = i16x8.splat(4);
		for (let y = 0; y < height; y++, srcU += stride, srcV += stride, dstU += outStride, dstV += outStride) {
			const a = i16x8.extend_low_i8x16_u(v128.load32_lane(srcV, v128.load32_zero(srcU), 1));
			const b = i16x8.extend_low_i8x16_u(v128.load32_lane(srcV + 1, v128.load32_zero(srcU + 1), 1));
			const value = i16x8.shr_u(i16x8.add(i16x8.add(i16x8.shl(a, 3), i16x8.mul(i16x8.sub(b, a), vfx)), r4), 3);
			const bytes = i8x16.narrow_i16x8_u(value, value);
			if (width == 4) {
				v128.store32_lane(dstU, bytes, 0);
				v128.store32_lane(dstV, bytes, 1);
			} else {
				v128.store16_lane(dstU, bytes, 0);
				v128.store16_lane(dstV, bytes, 2);
			}
		}
		return;
	}
	if (fx == 0) {
		if (fy == 4) {
			let a = v128.load32_lane(srcV, v128.load32_zero(srcU), 1);
			for (let y = 0; y < height; y++, dstU += outStride, dstV += outStride) {
				srcU += stride;
				srcV += stride;
				const c = v128.load32_lane(srcV, v128.load32_zero(srcU), 1);
				const bytes = i8x16.avgr_u(a, c);
				if (width == 4) {
					v128.store32_lane(dstU, bytes, 0);
					v128.store32_lane(dstV, bytes, 1);
				} else {
					v128.store16_lane(dstU, bytes, 0);
					v128.store16_lane(dstV, bytes, 2);
				}
				a = c;
			}
			return;
		}
		const vfy = i16x8.splat(<i16>fy);
		const r4 = i16x8.splat(4);
		let a = i16x8.extend_low_i8x16_u(v128.load32_lane(srcV, v128.load32_zero(srcU), 1));
		for (let y = 0; y < height; y++, dstU += outStride, dstV += outStride) {
			srcU += stride;
			srcV += stride;
			const c = i16x8.extend_low_i8x16_u(v128.load32_lane(srcV, v128.load32_zero(srcU), 1));
			const value = i16x8.shr_u(i16x8.add(i16x8.add(i16x8.shl(a, 3), i16x8.mul(i16x8.sub(c, a), vfy)), r4), 3);
			const bytes = i8x16.narrow_i16x8_u(value, value);
			if (width == 4) {
				v128.store32_lane(dstU, bytes, 0);
				v128.store32_lane(dstV, bytes, 1);
			} else {
				v128.store16_lane(dstU, bytes, 0);
				v128.store16_lane(dstV, bytes, 2);
			}
			a = c;
		}
		return;
	}
	const vfx = i16x8.splat(<i16>fx);
	const vfy = i16x8.splat(<i16>fy);
	const round = i16x8.splat(32);
	const a0 = i16x8.extend_low_i8x16_u(v128.load32_lane(srcV, v128.load32_zero(srcU), 1));
	const b0 = i16x8.extend_low_i8x16_u(v128.load32_lane(srcV + 1, v128.load32_zero(srcU + 1), 1));
	let t = i16x8.add(i16x8.shl(a0, 3), i16x8.mul(i16x8.sub(b0, a0), vfx));
	for (let y = 0; y < height; y++, dstU += outStride, dstV += outStride) {
		srcU += stride;
		srcV += stride;
		const c = i16x8.extend_low_i8x16_u(v128.load32_lane(srcV, v128.load32_zero(srcU), 1));
		const d = i16x8.extend_low_i8x16_u(v128.load32_lane(srcV + 1, v128.load32_zero(srcU + 1), 1));
		const b = i16x8.add(i16x8.shl(c, 3), i16x8.mul(i16x8.sub(d, c), vfx));
		const value = i16x8.shr_u(i16x8.add(i16x8.add(i16x8.shl(t, 3), i16x8.mul(i16x8.sub(b, t), vfy)), round), 6);
		const bytes = i8x16.narrow_i16x8_u(value, value);
		if (width == 4) {
			v128.store32_lane(dstU, bytes, 0);
			v128.store32_lane(dstV, bytes, 1);
		} else {
			v128.store16_lane(dstU, bytes, 0);
			v128.store16_lane(dstV, bytes, 2);
		}
		t = b;
	}
}

/** Predict only the luma block of one inter partition (used by monochrome transcoding). */
export function predictInterLuma(
	ref: Planes,
	x: i32,
	y: i32,
	width: i32,
	height: i32,
	mvx: i32,
	mvy: i32,
	out: Planes,
	outX: i32,
	outY: i32
): void {
	const stride = ref.width;
	const outStride = out.width;
	const planeHeight = ref.height;
	const fx = mvx & 3;
	const fy = mvy & 3;
	const sx = x + (mvx >> 2);
	const sy = y + (mvy >> 2);
	const dst = out.y + (outY * outStride + outX);
	const left = fx == 0 ? 0 : 2;
	const up = fy == 0 ? 0 : 2;
	const right = fx == 0 ? 0 : 3;
	const down = fy == 0 ? 0 : 3;
	if (sx >= left && sy >= up && sx + width + right <= stride && sy + height + down <= planeHeight) {
		interpolateLuma(ref.y + (sy * stride + sx), stride, fx, fy, dst, outStride, width, height);
	} else {
		pad(ref.y, stride, planeHeight, sx - 2, sy - 2, width + 5, height + 5);
		interpolateLuma(padded + 2 * PAD_STRIDE + 2, PAD_STRIDE, fx, fy, dst, outStride, width, height);
	}
}

/** Specialised whole-macroblock (16x16 luma + 8x8 chroma) inter prediction for P_SKIP / P_16X16. */
export function predictInter16x16(
	ref: Planes,
	x: i32,
	y: i32,
	mvx: i32,
	mvy: i32,
	out: Planes,
	outX: i32,
	outY: i32
): void {
	const stride = ref.width;
	const outStride = out.width;
	const planeHeight = ref.height;
	const fx = mvx & 3;
	const fy = mvy & 3;
	const sx = x + (mvx >> 2);
	const sy = y + (mvy >> 2);
	const dst = out.y + (outY * outStride + outX);
	const left = fx == 0 ? 0 : 2;
	const up = fy == 0 ? 0 : 2;
	const right = fx == 0 ? 0 : 3;
	const down = fy == 0 ? 0 : 3;
	if (sx >= left && sy >= up && sx + 16 + right <= stride && sy + 16 + down <= planeHeight) {
		interpolateLuma(ref.y + (sy * stride + sx), stride, fx, fy, dst, outStride, 16, 16);
	} else {
		pad(ref.y, stride, planeHeight, sx - 2, sy - 2, 21, 21);
		interpolateLuma(padded + 2 * PAD_STRIDE + 2, PAD_STRIDE, fx, fy, dst, outStride, 16, 16);
	}
	const cs = stride >> 1;
	const ch = planeHeight >> 1;
	const cx = (x >> 1) + (mvx >> 3);
	const cy = (y >> 1) + (mvy >> 3);
	const outCs = outStride >> 1;
	const outChroma = (outY >> 1) * outCs + (outX >> 1);
	const cfx = mvx & 7;
	const cfy = mvy & 7;
	const more = (cfx | cfy) == 0 ? 0 : 1;
	if (cx >= 0 && cy >= 0 && cx + 8 + more <= cs && cy + 8 + more <= ch) {
		const at = cy * cs + cx;
		interpolateChromaPair(
			ref.u + at,
			ref.v + at,
			cs,
			cfx,
			cfy,
			out.u + outChroma,
			out.v + outChroma,
			outCs,
			8,
			8
		);
	} else {
		pad(ref.u, cs, ch, cx, cy, 9, 9);
		interpolateChroma1(padded, PAD_STRIDE, cfx, cfy, out.u + outChroma, outCs, 8, 8);
		pad(ref.v, cs, ch, cx, cy, 9, 9);
		interpolateChroma1(padded, PAD_STRIDE, cfx, cfy, out.v + outChroma, outCs, 8, 8);
	}
}

/**
 * Predict one luma block and its two chroma blocks. (x, y) is the luma position in the picture, the
 * size is 4, 8 or 16 each way, the vector is in quarter samples and (outX, outY) is the luma
 * position in `out`.
 */
export function predictInter(
	ref: Planes,
	x: i32,
	y: i32,
	width: i32,
	height: i32,
	mvx: i32,
	mvy: i32,
	out: Planes,
	outX: i32,
	outY: i32
): void {
	predictInterLuma(ref, x, y, width, height, mvx, mvy, out, outX, outY);

	const stride = ref.width;
	const outStride = out.width;
	const planeHeight = ref.height;
	const cs = stride >> 1;
	const ch = planeHeight >> 1;
	const cw = width >> 1;
	const chh = height >> 1;
	const cx = (x >> 1) + (mvx >> 3);
	const cy = (y >> 1) + (mvy >> 3);
	const outCs = outStride >> 1;
	const outChroma = (outY >> 1) * outCs + (outX >> 1);
	const fx = mvx & 7;
	const fy = mvy & 7;
	const more = (fx | fy) == 0 ? 0 : 1;
	if (cx >= 0 && cy >= 0 && cx + cw + more <= cs && cy + chh + more <= ch) {
		const at = cy * cs + cx;
		interpolateChromaPair(
			ref.u + at,
			ref.v + at,
			cs,
			fx,
			fy,
			out.u + outChroma,
			out.v + outChroma,
			outCs,
			cw,
			chh
		);
	} else {
		pad(ref.u, cs, ch, cx, cy, cw + 1, chh + 1);
		interpolateChroma1(padded, PAD_STRIDE, fx, fy, out.u + outChroma, outCs, cw, chh);
		pad(ref.v, cs, ch, cx, cy, cw + 1, chh + 1);
		interpolateChroma1(padded, PAD_STRIDE, fx, fy, out.v + outChroma, outCs, cw, chh);
	}
}

/**
 * Blend L0 (`dst`, stride `dstStride`) with L1 (`tmp`, stride `tmpStride`) in place using
 * H.264 default average (`w0 == 32`) or implicit weighted biprediction (`w1 = 64 - w0`, Eq. 8-224).
 */
export function blendPlane(
	dst: usize,
	dstStride: usize,
	tmp: usize,
	tmpStride: usize,
	width: i32,
	height: i32,
	w0: i32
): void {
	if (w0 == 32) {
		if (width == 16) {
			for (let y = 0; y < height; y++, dst += dstStride, tmp += tmpStride) {
				v128.store(dst, i8x16.avgr_u(v128.load(dst), v128.load(tmp)));
			}
		} else if (width == 8) {
			for (let y = 0; y < height; y++, dst += dstStride, tmp += tmpStride) {
				v128.store64_lane(
					dst,
					i8x16.avgr_u(v128.load64_zero(dst), v128.load64_zero(tmp)),
					0
				);
			}
		} else if (width == 4) {
			for (let y = 0; y < height; y++, dst += dstStride, tmp += tmpStride) {
				v128.store32_lane(
					dst,
					i8x16.avgr_u(v128.load32_zero(dst), v128.load32_zero(tmp)),
					0
				);
			}
		} else {
			for (let y = 0; y < height; y++, dst += dstStride, tmp += tmpStride) {
				store<u8>(dst, (<i32>load<u8>(dst) + <i32>load<u8>(tmp) + 1) >> 1);
				store<u8>(dst + 1, (<i32>load<u8>(dst + 1) + <i32>load<u8>(tmp + 1) + 1) >> 1);
			}
		}
		return;
	}
	const w1 = 64 - w0;
	const vw0 = i16x8.splat(<i16>w0);
	const vw1 = i16x8.splat(<i16>w1);
	const c32 = i16x8.splat(32);
	if (width == 16) {
		for (let y = 0; y < height; y++, dst += dstStride, tmp += tmpStride) {
			const a = v128.load(dst);
			const b = v128.load(tmp);
			const lo = i16x8.shr_s(
				i16x8.add(
					i16x8.add(
						i16x8.mul(i16x8.extend_low_i8x16_u(a), vw0),
						i16x8.mul(i16x8.extend_low_i8x16_u(b), vw1)
					),
					c32
				),
				6
			);
			const hi = i16x8.shr_s(
				i16x8.add(
					i16x8.add(
						i16x8.mul(i16x8.extend_high_i8x16_u(a), vw0),
						i16x8.mul(i16x8.extend_high_i8x16_u(b), vw1)
					),
					c32
				),
				6
			);
			v128.store(dst, i8x16.narrow_i16x8_u(lo, hi));
		}
	} else if (width == 8) {
		for (let y = 0; y < height; y++, dst += dstStride, tmp += tmpStride) {
			const sum = i16x8.shr_s(
				i16x8.add(
					i16x8.add(i16x8.mul(v128.load8x8_u(dst), vw0), i16x8.mul(v128.load8x8_u(tmp), vw1)),
					c32
				),
				6
			);
			v128.store64_lane(dst, i8x16.narrow_i16x8_u(sum, sum), 0);
		}
	} else if (width == 4) {
		for (let y = 0; y < height; y++, dst += dstStride, tmp += tmpStride) {
			const a = i16x8.extend_low_i8x16_u(v128.load32_zero(dst));
			const b = i16x8.extend_low_i8x16_u(v128.load32_zero(tmp));
			const sum = i16x8.shr_s(i16x8.add(i16x8.add(i16x8.mul(a, vw0), i16x8.mul(b, vw1)), c32), 6);
			v128.store32_lane(dst, i8x16.narrow_i16x8_u(sum, sum), 0);
		}
	} else {
		for (let y = 0; y < height; y++, dst += dstStride, tmp += tmpStride) {
			for (let x = 0; x < width; x++) {
				const v = (<i32>load<u8>(dst + x) * w0 + <i32>load<u8>(tmp + x) * w1 + 32) >> 6;
				store<u8>(dst + x, v < 0 ? 0 : v > 255 ? 255 : v);
			}
		}
	}
}
