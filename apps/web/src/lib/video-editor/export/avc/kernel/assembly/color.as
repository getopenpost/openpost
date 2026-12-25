/**
 * WebAssembly SIMD kernels for full-color H.264 transcoding and fresh IDR encoding:
 * - `applyColorLut`: 65x65x65 power-of-2 trilinear limited-range BT.709 YCbCr LUT.
 * - `measureAffineMismatch`: counts IDR samples deviating from a diagonal affine model (clipping check).
 * - `encodeColorSlice`: full-color (Y + Cb + Cr) residual coding reusing source syntax or
 *   selecting fast Intra modes when `forceIntra` is true (IDR / smart-head encoding).
 */

import {
	AVAILABLE_LEFT,
	AVAILABLE_TOP,
	predictIntra16x16,
	predictIntra4x4,
	predictIntraChroma
} from './intra';
import {
	COEF_LUMA_DC,
	I_16X16,
	I_4X4,
	I_PCM,
	NZ_LUMA_DC,
	NZ_PER_MB,
	P_16X16,
	P_SKIP,
	Picture,
	Planes,
	blkToRas
} from './layout';
import { skipVector, sliceFlags } from './motion-vectors';
import { addLumaResidual } from './reconstruct';
import {
	ROUND_INTER,
	ROUND_INTRA,
	ZERO_SAD_INTER,
	ZERO_SAD_INTRA,
	activeBlocksSadMask,
	blockNeighbours4x4,
	codeBlock4x4Simd,
	codeChromaMb,
	ensureCoefRoom,
	forwardLumaDc,
	intra16DcAndAcMask,
	intraNeighbours,
	packLumaLevels,
	tempBlock,
	toneDcs,
	toneLevels
} from './tone';
import {
	SCALE_C02,
	SCALE_C13,
	SCALE_EVEN,
	addDc4x4,
	addResidual4x4Pair,
	addResidual4x4Scaled
} from './transform';

const LUT_S = 65;
const LUT_S2 = LUT_S * LUT_S; // 4225

const MIN_QP = 16;
const BASE_MAX_QP = 26;
const MAX_PATCH_QP = 22;
const MAX_INTRA_QP = 24;
const HARD_MAX_QP = 34;

/** Scratch buffers for fast mode selection in `encodeColorSlice`. */
const candLuma16: usize = memory.data(256, 16);
const candLuma4: usize = memory.data(16, 16);
const candChromaU: usize = memory.data(64, 16);
const candChromaV: usize = memory.data(64, 16);

// @ts-ignore: decorator
@inline
function interpY(
	lutY: usize,
	y: i32,
	base00: i32,
	base01: i32,
	base10: i32,
	base11: i32,
	w00: i32,
	w01: i32,
	w10: i32,
	w11: i32
): u8 {
	const iy = y >> 2;
	const fy = y & 3;
	const off0 = iy * LUT_S2;
	const off1 = off0 + LUT_S2;
	const v0 =
		<i32>load<u8>(lutY + <usize>(off0 + base00)) * w00 +
		<i32>load<u8>(lutY + <usize>(off0 + base01)) * w01 +
		<i32>load<u8>(lutY + <usize>(off0 + base10)) * w10 +
		<i32>load<u8>(lutY + <usize>(off0 + base11)) * w11;
	const v1 =
		<i32>load<u8>(lutY + <usize>(off1 + base00)) * w00 +
		<i32>load<u8>(lutY + <usize>(off1 + base01)) * w01 +
		<i32>load<u8>(lutY + <usize>(off1 + base10)) * w10 +
		<i32>load<u8>(lutY + <usize>(off1 + base11)) * w11;
	return <u8>((v0 * (4 - fy) + v1 * fy + 32) >> 6);
}

/**
 * Apply a 65x65x65 limited-range BT.709 YCbCr LUT (`lutY`: 65^3 bytes, `lutUV`: 65^3 * 2 bytes)
 * to 4:2:0 planes `src` -> `dst`.
 */
export function applyColorLut(src: Planes, dst: Planes, lutY: usize, lutUV: usize): void {
	const width = src.width;
	const height = src.height;
	const cw = width >> 1;
	const ch = height >> 1;
	const srcY = src.y;
	const srcU = src.u;
	const srcV = src.v;
	const dstY = dst.y;
	const dstU = dst.u;
	const dstV = dst.v;

	for (let cy = 0; cy < ch; cy++) {
		const cRow = <usize>(cy * cw);
		let sY0 = srcY + <usize>((cy << 1) * width);
		let sY1 = sY0 + <usize>width;
		let dY0 = dstY + <usize>((cy << 1) * width);
		let dY1 = dY0 + <usize>width;

		for (let cx = 0; cx < cw; cx++, sY0 += 2, sY1 += 2, dY0 += 2, dY1 += 2) {
			const cIdx = cRow + <usize>cx;
			const u = <i32>load<u8>(srcU + cIdx);
			const v = <i32>load<u8>(srcV + cIdx);
			const iu = u >> 2;
			const fu = u & 3;
			const iv = v >> 2;
			const fv = v & 3;
			const nu = 4 - fu;
			const nv = 4 - fv;
			const w00 = nu * nv;
			const w01 = nu * fv;
			const w10 = fu * nv;
			const w11 = fu * fv;
			const base00 = iu * LUT_S + iv;
			const base01 = base00 + 1;
			const base10 = base00 + LUT_S;
			const base11 = base10 + 1;

			const y00 = <i32>load<u8>(sY0);
			const y01 = <i32>load<u8>(sY0, 1);
			const y10 = <i32>load<u8>(sY1);
			const y11 = <i32>load<u8>(sY1, 1);

			store<u8>(dY0, interpY(lutY, y00, base00, base01, base10, base11, w00, w01, w10, w11));
			store<u8>(dY0, interpY(lutY, y01, base00, base01, base10, base11, w00, w01, w10, w11), 1);
			store<u8>(dY1, interpY(lutY, y10, base00, base01, base10, base11, w00, w01, w10, w11));
			store<u8>(dY1, interpY(lutY, y11, base00, base01, base10, base11, w00, w01, w10, w11), 1);

			const ym = (y00 + y01 + y10 + y11 + 2) >> 2;
			const iy = ym >> 2;
			const fy = ym & 3;
			const ny = 4 - fy;
			const off0 = iy * LUT_S2;
			const off1 = off0 + LUT_S2;

			const a00 = lutUV + (<usize>(off0 + base00) << 1);
			const a01 = lutUV + (<usize>(off0 + base01) << 1);
			const a10 = lutUV + (<usize>(off0 + base10) << 1);
			const a11 = lutUV + (<usize>(off0 + base11) << 1);
			const b00 = lutUV + (<usize>(off1 + base00) << 1);
			const b01 = lutUV + (<usize>(off1 + base01) << 1);
			const b10 = lutUV + (<usize>(off1 + base10) << 1);
			const b11 = lutUV + (<usize>(off1 + base11) << 1);

			const u0 =
				<i32>load<u8>(a00) * w00 +
				<i32>load<u8>(a01) * w01 +
				<i32>load<u8>(a10) * w10 +
				<i32>load<u8>(a11) * w11;
			const u1 =
				<i32>load<u8>(b00) * w00 +
				<i32>load<u8>(b01) * w01 +
				<i32>load<u8>(b10) * w10 +
				<i32>load<u8>(b11) * w11;
			store<u8>(dstU + cIdx, <u8>((u0 * ny + u1 * fy + 32) >> 6));

			const v0 =
				<i32>load<u8>(a00, 1) * w00 +
				<i32>load<u8>(a01, 1) * w01 +
				<i32>load<u8>(a10, 1) * w10 +
				<i32>load<u8>(a11, 1) * w11;
			const v1 =
				<i32>load<u8>(b00, 1) * w00 +
				<i32>load<u8>(b01, 1) * w01 +
				<i32>load<u8>(b10, 1) * w10 +
				<i32>load<u8>(b11, 1) * w11;
			store<u8>(dstV + cIdx, <u8>((v0 * ny + v1 * fy + 32) >> 6));
		}
	}
}

/**
 * Apply a verified 3x4 RGB->RGB linear matrix + clamp [0,1] directly in BT.709 limited-range YCbCr
 * using WASM SIMD (16 luma + 8 chroma samples per iteration, ~2 ms at 1080p).
 * Clamps decoded input RGB to [0, 1] before applying the matrix so even out-of-gamut synthetic
 * YUV matches the WebGL shader exactly.
 * `params` points to 12 i32 entries: `[m0_q13, m1_q13, m2_q13, off_q12]` for R, G, B.
 */
export function applyRgbMatrix(src: Planes, dst: Planes, params: usize): void {
	const width = src.width;
	const height = src.height;
	const cw = width >> 1;
	const ch = height >> 1;

	const m00 = i16x8.splat(<i16>load<i32>(params));
	const m01 = i16x8.splat(<i16>load<i32>(params, 4));
	const m02 = i16x8.splat(<i16>load<i32>(params, 8));
	const o0 = i16x8.splat(<i16>load<i32>(params, 12));

	const m10 = i16x8.splat(<i16>load<i32>(params, 16));
	const m11 = i16x8.splat(<i16>load<i32>(params, 20));
	const m12 = i16x8.splat(<i16>load<i32>(params, 24));
	const o1 = i16x8.splat(<i16>load<i32>(params, 28));

	const m20 = i16x8.splat(<i16>load<i32>(params, 32));
	const m21 = i16x8.splat(<i16>load<i32>(params, 36));
	const m22 = i16x8.splat(<i16>load<i32>(params, 40));
	const o2 = i16x8.splat(<i16>load<i32>(params, 44));

	const v16 = i16x8.splat(16);
	const c128 = i16x8.splat(128);
	const v0 = i16x8.splat(0);
	const vInMax = i16x8.splat(8192);
	const vOutMax = i16x8.splat(4096);
	const v235 = i16x8.splat(235);
	const v240 = i16x8.splat(240);

	// Stage 1: BT.709 limited-range (Y-16, U-128, V-128) << 7 -> Q13 RGB [0..8192] via q15mulr_sat_s.
	const kY = i16x8.splat(9576);
	const kVR = i16x8.splat(14744);
	const kUG = i16x8.splat(-1754);
	const kVG = i16x8.splat(-4383);
	const kUB = i16x8.splat(17373);

	// Stage 3: Q13 RGB (q12 << 1) -> Q5 YCbCr via q15mulr_sat_s.
	const wYR = i16x8.splat(5960);
	const wYG = i16x8.splat(20049);
	const wYB = i16x8.splat(2024);
	const wUR = i16x8.splat(-3285);
	const wUG = i16x8.splat(-11051);
	const wUB = i16x8.splat(14336);
	const wVR = i16x8.splat(14336);
	const wVG = i16x8.splat(-13022);
	const wVB = i16x8.splat(-1315);

	const srcY = src.y;
	const srcU = src.u;
	const srcV = src.v;
	const dstY = dst.y;
	const dstU = dst.u;
	const dstV = dst.v;

	for (let cy = 0; cy < ch; cy++) {
		const yRow0 = <usize>(cy * 2 * width);
		const yRow1 = yRow0 + <usize>width;
		const cRow = <usize>(cy * cw);

		let cx = 0;
		for (; cx + 8 <= cw; cx += 8) {
			const cIdx = cRow + <usize>cx;
			const du7 = i16x8.shl(i16x8.sub(v128.load8x8_u(srcU + cIdx), c128), 7);
			const dv7 = i16x8.shl(i16x8.sub(v128.load8x8_u(srcV + cIdx), c128), 7);

			const rc = i16x8.q15mulr_sat_s(dv7, kVR);
			const gc = i16x8.add_sat_s(i16x8.q15mulr_sat_s(du7, kUG), i16x8.q15mulr_sat_s(dv7, kVG));
			const bc = i16x8.q15mulr_sat_s(du7, kUB);

			const rcLo = i16x8.shuffle(rc, rc, 0, 0, 1, 1, 2, 2, 3, 3);
			const rcHi = i16x8.shuffle(rc, rc, 4, 4, 5, 5, 6, 6, 7, 7);
			const gcLo = i16x8.shuffle(gc, gc, 0, 0, 1, 1, 2, 2, 3, 3);
			const gcHi = i16x8.shuffle(gc, gc, 4, 4, 5, 5, 6, 6, 7, 7);
			const bcLo = i16x8.shuffle(bc, bc, 0, 0, 1, 1, 2, 2, 3, 3);
			const bcHi = i16x8.shuffle(bc, bc, 4, 4, 5, 5, 6, 6, 7, 7);

			const xOff = <usize>(cx << 1);
			const y0Raw = v128.load(srcY + yRow0 + xOff);
			const y1Raw = v128.load(srcY + yRow1 + xOff);

			// Row 0, low 8 pixels: YUV -> clamped Q14 RGB_in -> Q12 RGB_out -> Y.
			const yp0Lo = i16x8.q15mulr_sat_s(i16x8.shl(i16x8.sub(i16x8.extend_low_i8x16_u(y0Raw), v16), 7), kY);
			const ri0Lo = i16x8.shl(i16x8.min_s(vInMax, i16x8.max_s(v0, i16x8.add_sat_s(yp0Lo, rcLo))), 1);
			const gi0Lo = i16x8.shl(i16x8.min_s(vInMax, i16x8.max_s(v0, i16x8.add_sat_s(yp0Lo, gcLo))), 1);
			const bi0Lo = i16x8.shl(i16x8.min_s(vInMax, i16x8.max_s(v0, i16x8.add_sat_s(yp0Lo, bcLo))), 1);
			const r0Lo = i16x8.min_s(
				vOutMax,
				i16x8.max_s(
					v0,
					i16x8.add_sat_s(
						i16x8.add_sat_s(i16x8.q15mulr_sat_s(ri0Lo, m00), i16x8.q15mulr_sat_s(gi0Lo, m01)),
						i16x8.add_sat_s(i16x8.q15mulr_sat_s(bi0Lo, m02), o0)
					)
				)
			);
			const g0Lo = i16x8.min_s(
				vOutMax,
				i16x8.max_s(
					v0,
					i16x8.add_sat_s(
						i16x8.add_sat_s(i16x8.q15mulr_sat_s(ri0Lo, m10), i16x8.q15mulr_sat_s(gi0Lo, m11)),
						i16x8.add_sat_s(i16x8.q15mulr_sat_s(bi0Lo, m12), o1)
					)
				)
			);
			const b0Lo = i16x8.min_s(
				vOutMax,
				i16x8.max_s(
					v0,
					i16x8.add_sat_s(
						i16x8.add_sat_s(i16x8.q15mulr_sat_s(ri0Lo, m20), i16x8.q15mulr_sat_s(gi0Lo, m21)),
						i16x8.add_sat_s(i16x8.q15mulr_sat_s(bi0Lo, m22), o2)
					)
				)
			);
			const oY0Lo = i16x8.min_s(
				v235,
				i16x8.max_s(
					v16,
					i16x8.add(
						i16x8.shr_s(
							i16x8.add(
								i16x8.add(
									i16x8.add(
										i16x8.q15mulr_sat_s(i16x8.shl(r0Lo, 1), wYR),
										i16x8.q15mulr_sat_s(i16x8.shl(g0Lo, 1), wYG)
									),
									i16x8.q15mulr_sat_s(i16x8.shl(b0Lo, 1), wYB)
								),
								v16
							),
							5
						),
						v16
					)
				)
			);

			// Row 0, high 8 pixels.
			const yp0Hi = i16x8.q15mulr_sat_s(i16x8.shl(i16x8.sub(i16x8.extend_high_i8x16_u(y0Raw), v16), 7), kY);
			const ri0Hi = i16x8.shl(i16x8.min_s(vInMax, i16x8.max_s(v0, i16x8.add_sat_s(yp0Hi, rcHi))), 1);
			const gi0Hi = i16x8.shl(i16x8.min_s(vInMax, i16x8.max_s(v0, i16x8.add_sat_s(yp0Hi, gcHi))), 1);
			const bi0Hi = i16x8.shl(i16x8.min_s(vInMax, i16x8.max_s(v0, i16x8.add_sat_s(yp0Hi, bcHi))), 1);
			const r0Hi = i16x8.min_s(
				vOutMax,
				i16x8.max_s(
					v0,
					i16x8.add_sat_s(
						i16x8.add_sat_s(i16x8.q15mulr_sat_s(ri0Hi, m00), i16x8.q15mulr_sat_s(gi0Hi, m01)),
						i16x8.add_sat_s(i16x8.q15mulr_sat_s(bi0Hi, m02), o0)
					)
				)
			);
			const g0Hi = i16x8.min_s(
				vOutMax,
				i16x8.max_s(
					v0,
					i16x8.add_sat_s(
						i16x8.add_sat_s(i16x8.q15mulr_sat_s(ri0Hi, m10), i16x8.q15mulr_sat_s(gi0Hi, m11)),
						i16x8.add_sat_s(i16x8.q15mulr_sat_s(bi0Hi, m12), o1)
					)
				)
			);
			const b0Hi = i16x8.min_s(
				vOutMax,
				i16x8.max_s(
					v0,
					i16x8.add_sat_s(
						i16x8.add_sat_s(i16x8.q15mulr_sat_s(ri0Hi, m20), i16x8.q15mulr_sat_s(gi0Hi, m21)),
						i16x8.add_sat_s(i16x8.q15mulr_sat_s(bi0Hi, m22), o2)
					)
				)
			);
			const oY0Hi = i16x8.min_s(
				v235,
				i16x8.max_s(
					v16,
					i16x8.add(
						i16x8.shr_s(
							i16x8.add(
								i16x8.add(
									i16x8.add(
										i16x8.q15mulr_sat_s(i16x8.shl(r0Hi, 1), wYR),
										i16x8.q15mulr_sat_s(i16x8.shl(g0Hi, 1), wYG)
									),
									i16x8.q15mulr_sat_s(i16x8.shl(b0Hi, 1), wYB)
								),
								v16
							),
							5
						),
						v16
					)
				)
			);
			v128.store(dstY + yRow0 + xOff, i8x16.narrow_i16x8_u(oY0Lo, oY0Hi));

			// Row 1, low 8 pixels.
			const yp1Lo = i16x8.q15mulr_sat_s(i16x8.shl(i16x8.sub(i16x8.extend_low_i8x16_u(y1Raw), v16), 7), kY);
			const ri1Lo = i16x8.shl(i16x8.min_s(vInMax, i16x8.max_s(v0, i16x8.add_sat_s(yp1Lo, rcLo))), 1);
			const gi1Lo = i16x8.shl(i16x8.min_s(vInMax, i16x8.max_s(v0, i16x8.add_sat_s(yp1Lo, gcLo))), 1);
			const bi1Lo = i16x8.shl(i16x8.min_s(vInMax, i16x8.max_s(v0, i16x8.add_sat_s(yp1Lo, bcLo))), 1);
			const r1Lo = i16x8.min_s(
				vOutMax,
				i16x8.max_s(
					v0,
					i16x8.add_sat_s(
						i16x8.add_sat_s(i16x8.q15mulr_sat_s(ri1Lo, m00), i16x8.q15mulr_sat_s(gi1Lo, m01)),
						i16x8.add_sat_s(i16x8.q15mulr_sat_s(bi1Lo, m02), o0)
					)
				)
			);
			const g1Lo = i16x8.min_s(
				vOutMax,
				i16x8.max_s(
					v0,
					i16x8.add_sat_s(
						i16x8.add_sat_s(i16x8.q15mulr_sat_s(ri1Lo, m10), i16x8.q15mulr_sat_s(gi1Lo, m11)),
						i16x8.add_sat_s(i16x8.q15mulr_sat_s(bi1Lo, m12), o1)
					)
				)
			);
			const b1Lo = i16x8.min_s(
				vOutMax,
				i16x8.max_s(
					v0,
					i16x8.add_sat_s(
						i16x8.add_sat_s(i16x8.q15mulr_sat_s(ri1Lo, m20), i16x8.q15mulr_sat_s(gi1Lo, m21)),
						i16x8.add_sat_s(i16x8.q15mulr_sat_s(bi1Lo, m22), o2)
					)
				)
			);
			const oY1Lo = i16x8.min_s(
				v235,
				i16x8.max_s(
					v16,
					i16x8.add(
						i16x8.shr_s(
							i16x8.add(
								i16x8.add(
									i16x8.add(
										i16x8.q15mulr_sat_s(i16x8.shl(r1Lo, 1), wYR),
										i16x8.q15mulr_sat_s(i16x8.shl(g1Lo, 1), wYG)
									),
									i16x8.q15mulr_sat_s(i16x8.shl(b1Lo, 1), wYB)
								),
								v16
							),
							5
						),
						v16
					)
				)
			);

			// Row 1, high 8 pixels.
			const yp1Hi = i16x8.q15mulr_sat_s(i16x8.shl(i16x8.sub(i16x8.extend_high_i8x16_u(y1Raw), v16), 7), kY);
			const ri1Hi = i16x8.shl(i16x8.min_s(vInMax, i16x8.max_s(v0, i16x8.add_sat_s(yp1Hi, rcHi))), 1);
			const gi1Hi = i16x8.shl(i16x8.min_s(vInMax, i16x8.max_s(v0, i16x8.add_sat_s(yp1Hi, gcHi))), 1);
			const bi1Hi = i16x8.shl(i16x8.min_s(vInMax, i16x8.max_s(v0, i16x8.add_sat_s(yp1Hi, bcHi))), 1);
			const r1Hi = i16x8.min_s(
				vOutMax,
				i16x8.max_s(
					v0,
					i16x8.add_sat_s(
						i16x8.add_sat_s(i16x8.q15mulr_sat_s(ri1Hi, m00), i16x8.q15mulr_sat_s(gi1Hi, m01)),
						i16x8.add_sat_s(i16x8.q15mulr_sat_s(bi1Hi, m02), o0)
					)
				)
			);
			const g1Hi = i16x8.min_s(
				vOutMax,
				i16x8.max_s(
					v0,
					i16x8.add_sat_s(
						i16x8.add_sat_s(i16x8.q15mulr_sat_s(ri1Hi, m10), i16x8.q15mulr_sat_s(gi1Hi, m11)),
						i16x8.add_sat_s(i16x8.q15mulr_sat_s(bi1Hi, m12), o1)
					)
				)
			);
			const b1Hi = i16x8.min_s(
				vOutMax,
				i16x8.max_s(
					v0,
					i16x8.add_sat_s(
						i16x8.add_sat_s(i16x8.q15mulr_sat_s(ri1Hi, m20), i16x8.q15mulr_sat_s(gi1Hi, m21)),
						i16x8.add_sat_s(i16x8.q15mulr_sat_s(bi1Hi, m22), o2)
					)
				)
			);
			const oY1Hi = i16x8.min_s(
				v235,
				i16x8.max_s(
					v16,
					i16x8.add(
						i16x8.shr_s(
							i16x8.add(
								i16x8.add(
									i16x8.add(
										i16x8.q15mulr_sat_s(i16x8.shl(r1Hi, 1), wYR),
										i16x8.q15mulr_sat_s(i16x8.shl(g1Hi, 1), wYG)
									),
									i16x8.q15mulr_sat_s(i16x8.shl(b1Hi, 1), wYB)
								),
								v16
							),
							5
						),
						v16
					)
				)
			);
			v128.store(dstY + yRow1 + xOff, i8x16.narrow_i16x8_u(oY1Lo, oY1Hi));

			// Chroma: average four Q12 [0..4096] RGB values -> max sum 16384 (no i16 overflow!),
			// shift >> 1 to produce Q13 [0..8192] directly for Stage 3.
			const rAvg0 = i16x8.add(r0Lo, r1Lo);
			const rAvg1 = i16x8.add(r0Hi, r1Hi);
			const rC8 = i16x8.shr_s(
				i16x8.add(
					i16x8.add(
						i16x8.shuffle(rAvg0, rAvg1, 0, 2, 4, 6, 8, 10, 12, 14),
						i16x8.shuffle(rAvg0, rAvg1, 1, 3, 5, 7, 9, 11, 13, 15)
					),
					i16x8.splat(1)
				),
				1
			);
			const gAvg0 = i16x8.add(g0Lo, g1Lo);
			const gAvg1 = i16x8.add(g0Hi, g1Hi);
			const gC8 = i16x8.shr_s(
				i16x8.add(
					i16x8.add(
						i16x8.shuffle(gAvg0, gAvg1, 0, 2, 4, 6, 8, 10, 12, 14),
						i16x8.shuffle(gAvg0, gAvg1, 1, 3, 5, 7, 9, 11, 13, 15)
					),
					i16x8.splat(1)
				),
				1
			);
			const bAvg0 = i16x8.add(b0Lo, b1Lo);
			const bAvg1 = i16x8.add(b0Hi, b1Hi);
			const bC8 = i16x8.shr_s(
				i16x8.add(
					i16x8.add(
						i16x8.shuffle(bAvg0, bAvg1, 0, 2, 4, 6, 8, 10, 12, 14),
						i16x8.shuffle(bAvg0, bAvg1, 1, 3, 5, 7, 9, 11, 13, 15)
					),
					i16x8.splat(1)
				),
				1
			);
			const oU = i16x8.min_s(
				v240,
				i16x8.max_s(
					v16,
					i16x8.add(
						i16x8.shr_s(
							i16x8.add(
								i16x8.add(
									i16x8.add(
										i16x8.q15mulr_sat_s(rC8, wUR),
										i16x8.q15mulr_sat_s(gC8, wUG)
									),
									i16x8.q15mulr_sat_s(bC8, wUB)
								),
								v16
							),
							5
						),
						c128
					)
				)
			);
			const oV = i16x8.min_s(
				v240,
				i16x8.max_s(
					v16,
					i16x8.add(
						i16x8.shr_s(
							i16x8.add(
								i16x8.add(
									i16x8.add(
										i16x8.q15mulr_sat_s(rC8, wVR),
										i16x8.q15mulr_sat_s(gC8, wVG)
									),
									i16x8.q15mulr_sat_s(bC8, wVB)
								),
								v16
							),
							5
						),
						c128
					)
				)
			);
			v128.store64_lane(dstU + cIdx, i8x16.narrow_i16x8_u(oU, oU), 0);
			v128.store64_lane(dstV + cIdx, i8x16.narrow_i16x8_u(oV, oV), 0);
		}
	}
}

/**
 * Count pixels where `target` deviates from diagonal affine `a * (src - 128) + b` (Q8 fixed-point)
 * by more than `threshold`. Uses SIMD with stride-4 row sampling (returns scaled count matching
 * full frame weighting) so per-GOP clipping checks take < 0.5 ms at 1080p.
 */
export function measureAffineMismatch(
	src: Planes,
	target: Planes,
	aY: i32,
	bY: i32,
	aU: i32,
	bU: i32,
	aV: i32,
	bV: i32,
	threshold: i32
): i32 {
	const width = src.width;
	const height = src.height;
	const cw = width >> 1;
	const ch = height >> 1;
	const sY = src.y;
	const tY = target.y;
	const sU = src.u;
	const tU = target.u;
	const sV = src.v;
	const tV = target.v;

	const c128 = i16x8.splat(128);
	const v16 = i16x8.splat(16);
	const v235 = i16x8.splat(235);
	const v240 = i16x8.splat(240);
	const vThr = i16x8.splat(<i16>threshold);
	// Convert Q8 (a, b) to Q6 centered at 128 so i16 never overflows even for slopes up to 3.5x.
	const vAY = i16x8.splat(<i16>((aY + 2) >> 2));
	const vBY = i16x8.splat(<i16>(((bY - 32768 + 2) >> 2) + 32));
	const vAU = i16x8.splat(<i16>((aU + 2) >> 2));
	const vBU = i16x8.splat(<i16>(((bU - 32768 + 2) >> 2) + 32));
	const vAV = i16x8.splat(<i16>((aV + 2) >> 2));
	const vBV = i16x8.splat(<i16>(((bV - 32768 + 2) >> 2) + 32));

	let bad = 0;
	const stepY = height >= 64 ? 4 : 1;
	for (let y = 0; y < height; y += stepY) {
		const row = <usize>(y * width);
		for (let x = 0; x + 8 <= width; x += 8) {
			const s = i16x8.sub(v128.load8x8_u(sY + row + <usize>x), c128);
			const t = v128.load8x8_u(tY + row + <usize>x);
			let pred = i16x8.add(i16x8.shr_s(i16x8.add(i16x8.mul(vAY, s), vBY), 6), c128);
			pred = i16x8.min_s(v235, i16x8.max_s(v16, pred));
			const d = i16x8.abs(i16x8.sub(t, pred));
			const mask = i16x8.bitmask(i16x8.gt_s(d, vThr));
			if (mask != 0) bad += popcnt<i32>(mask) * stepY;
		}
	}
	const stepC = ch >= 32 ? 4 : 1;
	for (let cy = 0; cy < ch; cy += stepC) {
		const row = <usize>(cy * cw);
		for (let cx = 0; cx + 8 <= cw; cx += 8) {
			const su = i16x8.sub(v128.load8x8_u(sU + row + <usize>cx), c128);
			const tu = v128.load8x8_u(tU + row + <usize>cx);
			let pu = i16x8.add(i16x8.shr_s(i16x8.add(i16x8.mul(vAU, su), vBU), 6), c128);
			pu = i16x8.min_s(v240, i16x8.max_s(v16, pu));
			const du = i16x8.abs(i16x8.sub(tu, pu));

			const sv = i16x8.sub(v128.load8x8_u(sV + row + <usize>cx), c128);
			const tv = v128.load8x8_u(tV + row + <usize>cx);
			let pv = i16x8.add(i16x8.shr_s(i16x8.add(i16x8.mul(vAV, sv), vBV), 6), c128);
			pv = i16x8.min_s(v240, i16x8.max_s(v16, pv));
			const dv = i16x8.abs(i16x8.sub(tv, pv));

			const over = v128.or(i16x8.gt_s(du, vThr), i16x8.gt_s(dv, vThr));
			const mask = i16x8.bitmask(over);
			if (mask != 0) bad += popcnt<i32>(mask) * 4 * stepC;
		}
	}
	return bad;
}

/**
 * Centered bilinear sample of one plane scaled by `scaleQ16`, blended into `dst` with `alphaQ8`
 * (`outA` weighted by `alphaAQ8`, `inB` weighted by `256 - alphaAQ8`). When `inB == 0`, blends
 * `outA` against limited-range black `(16, 128, 128)` without scaling (fast SIMD clip fade).
 */
function blendPlaneScaled(
	srcA: usize,
	srcB: usize,
	dst: usize,
	w: i32,
	h: i32,
	scaleAQ16: i32,
	scaleBQ16: i32,
	alphaAQ8: i32,
	bg: i32
): void {
	const alphaB = 256 - alphaAQ8;
	if (srcB == 0 && scaleAQ16 == 65536) {
		const total = w * h;
		const vA = i16x8.splat(<i16>alphaAQ8);
		const vBg = i16x8.splat(<i16>(alphaB * bg + 128));
		let i = 0;
		for (; i + 8 <= total; i += 8) {
			const s = v128.load8x8_u(srcA + <usize>i);
			const o = i16x8.shr_u(i16x8.add(i16x8.mul(s, vA), vBg), 8);
			v128.store64_lane(dst + <usize>i, i8x16.narrow_i16x8_u(o, o), 0);
		}
		for (; i < total; i++) {
			store<u8>(dst + <usize>i, <u8>((<i32>load<u8>(srcA + <usize>i) * alphaAQ8 + alphaB * bg + 128) >> 8));
		}
		return;
	}

	const stepA: f64 = 65536.0 / <f64>scaleAQ16;
	const stepB: f64 = 65536.0 / <f64>scaleBQ16;
	const stepAQ16: i32 = <i32>Math.round(stepA * 65536.0);
	const stepBQ16: i32 = <i32>Math.round(stepB * 65536.0);
	const halfW: f64 = <f64>w * 0.5;
	const halfH: f64 = <f64>h * 0.5;
	const startAX: i32 = <i32>Math.round(((0.5 - halfW) * stepA + halfW - 0.5) * 65536.0);
	const startAY: i32 = <i32>Math.round(((0.5 - halfH) * stepA + halfH - 0.5) * 65536.0);
	const startBX: i32 = <i32>Math.round(((0.5 - halfW) * stepB + halfW - 0.5) * 65536.0);
	const startBY: i32 = <i32>Math.round(((0.5 - halfH) * stepB + halfH - 0.5) * 65536.0);
	const maxX = w - 1;
	const maxY = h - 1;
	const stride = <usize>w;

	let syA = startAY;
	let syB = startBY;
	for (let y = 0; y < h; y++, syA += stepAQ16, syB += stepBQ16) {
		const rowDst = dst + <usize>y * stride;
		const aInY = syA >= -32768 && syA <= (maxY << 16) + 32768;
		const iyA0 = min(maxY, max(0, syA >> 16));
		const iyA1 = min(maxY, iyA0 + 1);
		const fyA = (syA - (iyA0 << 16)) >> 8;
		const fyAc = max(0, min(256, fyA));
		const nyA = 256 - fyAc;
		const rA0 = srcA + <usize>iyA0 * stride;
		const rA1 = srcA + <usize>iyA1 * stride;

		const iyB0 = min(maxY, max(0, syB >> 16));
		const iyB1 = min(maxY, iyB0 + 1);
		const fyBc = max(0, min(256, (syB - (iyB0 << 16)) >> 8));
		const nyB = 256 - fyBc;
		const rB0 = srcB + <usize>iyB0 * stride;
		const rB1 = srcB + <usize>iyB1 * stride;

		let sxA = startAX;
		let sxB = startBX;
		for (let x = 0; x < w; x++, sxA += stepAQ16, sxB += stepBQ16) {
			let valA = bg;
			if (aInY && sxA >= -32768 && sxA <= (maxX << 16) + 32768) {
				const ix0 = min(maxX, max(0, sxA >> 16));
				const ix1 = min(maxX, ix0 + 1);
				const fx = max(0, min(256, (sxA - (ix0 << 16)) >> 8));
				const nx = 256 - fx;
				const top = <i32>load<u8>(rA0 + <usize>ix0) * nx + <i32>load<u8>(rA0 + <usize>ix1) * fx;
				const bot = <i32>load<u8>(rA1 + <usize>ix0) * nx + <i32>load<u8>(rA1 + <usize>ix1) * fx;
				valA = (top * nyA + bot * fyAc + 32768) >> 16;
			}
			let valB = bg;
			if (srcB != 0) {
				const ix0 = min(maxX, max(0, sxB >> 16));
				const ix1 = min(maxX, ix0 + 1);
				const fx = max(0, min(256, (sxB - (ix0 << 16)) >> 8));
				const nx = 256 - fx;
				const top = <i32>load<u8>(rB0 + <usize>ix0) * nx + <i32>load<u8>(rB0 + <usize>ix1) * fx;
				const bot = <i32>load<u8>(rB1 + <usize>ix0) * nx + <i32>load<u8>(rB1 + <usize>ix1) * fx;
				valB = (top * nyB + bot * fyBc + 32768) >> 16;
			}
			store<u8>(rowDst + <usize>x, <u8>((valA * alphaAQ8 + valB * alphaB + 128) >> 8));
		}
	}
}

export function scaleAndBlendPlanes(
	outA: Planes,
	inB: usize,
	dst: Planes,
	scaleAQ16: i32,
	scaleBQ16: i32,
	alphaAQ8: i32
): void {
	const w = outA.width;
	const h = outA.height;
	const bPlanes = inB != 0 ? changetype<Planes>(inB) : changetype<Planes>(0);
	blendPlaneScaled(
		outA.y,
		inB != 0 ? bPlanes.y : 0,
		dst.y,
		w,
		h,
		scaleAQ16,
		scaleBQ16,
		alphaAQ8,
		16
	);
	blendPlaneScaled(
		outA.u,
		inB != 0 ? bPlanes.u : 0,
		dst.u,
		w >> 1,
		h >> 1,
		scaleAQ16,
		scaleBQ16,
		alphaAQ8,
		128
	);
	blendPlaneScaled(
		outA.v,
		inB != 0 ? bPlanes.v : 0,
		dst.v,
		w >> 1,
		h >> 1,
		scaleAQ16,
		scaleBQ16,
		alphaAQ8,
		128
	);
}

// @ts-ignore: decorator
@inline
function sad16x16(a: usize, aStride: usize, b: usize, bStride: usize): i32 {
	let sum = i32x4.splat(0);
	for (let r = 0; r < 16; r++, a += aStride, b += bStride) {
		const va = v128.load(a);
		const vb = v128.load(b);
		const diff = i8x16.sub(i8x16.max_u(va, vb), i8x16.min_u(va, vb));
		sum = i32x4.add(sum, i32x4.extadd_pairwise_i16x8_u(i16x8.extadd_pairwise_i8x16_u(diff)));
	}
	return (
		i32x4.extract_lane(sum, 0) +
		i32x4.extract_lane(sum, 1) +
		i32x4.extract_lane(sum, 2) +
		i32x4.extract_lane(sum, 3)
	);
}

// @ts-ignore: decorator
@inline
function sad8x8(a: usize, aStride: usize, b: usize, bStride: usize): i32 {
	let sum = i32x4.splat(0);
	for (let r = 0; r < 8; r++, a += aStride, b += bStride) {
		const va = v128.load64_zero(a);
		const vb = v128.load64_zero(b);
		const diff = i8x16.sub(i8x16.max_u(va, vb), i8x16.min_u(va, vb));
		sum = i32x4.add(sum, i32x4.extadd_pairwise_i16x8_u(i16x8.extadd_pairwise_i8x16_u(diff)));
	}
	return i32x4.extract_lane(sum, 0) + i32x4.extract_lane(sum, 1);
}

// @ts-ignore: decorator
@inline
function sad4x4(a: usize, aStride: usize, b: usize, bStride: usize): i32 {
	let total = 0;
	for (let r = 0; r < 4; r++, a += aStride, b += bStride) {
		const d0 = <i32>load<u8>(a) - <i32>load<u8>(b);
		const d1 = <i32>load<u8>(a, 1) - <i32>load<u8>(b, 1);
		const d2 = <i32>load<u8>(a, 2) - <i32>load<u8>(b, 2);
		const d3 = <i32>load<u8>(a, 3) - <i32>load<u8>(b, 3);
		total += (d0 < 0 ? -d0 : d0) + (d1 < 0 ? -d1 : d1) + (d2 < 0 ? -d2 : d2) + (d3 < 0 ? -d3 : d3);
	}
	return total;
}

/** Pick best valid Intra_Chroma mode (DC=0, H=1, V=2) and write prediction into `planes`. */
function selectChromaIntra(
	target: Planes,
	planes: Planes,
	cpos: usize,
	cs: usize,
	avail: i32
): i32 {
	const tU = target.u + cpos;
	const tV = target.v + cpos;
	const pU = planes.u + cpos;
	const pV = planes.v + cpos;
	let bestMode = 0;
	predictIntraChroma(pU, cs, pU, cs, 0, avail);
	predictIntraChroma(pV, cs, pV, cs, 0, avail);
	let bestSad = sad8x8(tU, cs, pU, cs) + sad8x8(tV, cs, pV, cs);
	if ((avail & AVAILABLE_LEFT) != 0) {
		predictIntraChroma(pU, cs, candChromaU, 8, 1, avail);
		predictIntraChroma(pV, cs, candChromaV, 8, 1, avail);
		const s = sad8x8(tU, cs, candChromaU, 8) + sad8x8(tV, cs, candChromaV, 8);
		if (s < bestSad) {
			bestSad = s;
			bestMode = 1;
		}
	}
	if ((avail & AVAILABLE_TOP) != 0) {
		predictIntraChroma(pU, cs, candChromaU, 8, 2, avail);
		predictIntraChroma(pV, cs, candChromaV, 8, 2, avail);
		const s = sad8x8(tU, cs, candChromaU, 8) + sad8x8(tV, cs, candChromaV, 8);
		if (s < bestSad) {
			bestMode = 2;
		}
	}
	if (bestMode != 0) {
		predictIntraChroma(pU, cs, pU, cs, bestMode, avail);
		predictIntraChroma(pV, cs, pV, cs, bestMode, avail);
	}
	return bestMode;
}

/** Pick best valid Intra_16x16 mode (DC=2, V=0, H=1) and return `(mode << 24) | sad`. */
function selectIntra16Mode(tBase: usize, pBase: usize, stride: usize, avail: i32): i32 {
	let bestMode = 2;
	predictIntra16x16(pBase, stride, pBase, stride, 2, avail);
	let bestSad = sad16x16(tBase, stride, pBase, stride);
	if ((avail & AVAILABLE_TOP) != 0) {
		predictIntra16x16(pBase, stride, candLuma16, 16, 0, avail);
		const s = sad16x16(tBase, stride, candLuma16, 16);
		if (s < bestSad) {
			bestSad = s;
			bestMode = 0;
		}
	}
	if ((avail & AVAILABLE_LEFT) != 0) {
		predictIntra16x16(pBase, stride, candLuma16, 16, 1, avail);
		const s = sad16x16(tBase, stride, candLuma16, 16);
		if (s < bestSad) {
			bestSad = s;
			bestMode = 1;
		}
	}
	if (bestMode != 2) predictIntra16x16(pBase, stride, pBase, stride, bestMode, avail);
	return (bestMode << 24) | bestSad;
}

/** Pick best valid Intra_4x4 mode (DC=2, V=0, H=1) for one 4x4 block and write prediction to `at`. */
function selectIntra4Mode(tAt: usize, at: usize, stride: usize, bAvail: i32): i32 {
	let bestMode = 2;
	predictIntra4x4(at, stride, at, stride, 2, bAvail);
	let bestSad = sad4x4(tAt, stride, at, stride);
	if ((bAvail & AVAILABLE_TOP) != 0) {
		predictIntra4x4(at, stride, candLuma4, 4, 0, bAvail);
		const s = sad4x4(tAt, stride, candLuma4, 4);
		if (s < bestSad) {
			bestSad = s;
			bestMode = 0;
		}
	}
	if ((bAvail & AVAILABLE_LEFT) != 0) {
		predictIntra4x4(at, stride, candLuma4, 4, 1, bAvail);
		const s = sad4x4(tAt, stride, candLuma4, 4);
		if (s < bestSad) {
			bestMode = 1;
		}
	}
	if (bestMode != 2) predictIntra4x4(at, stride, at, stride, bestMode, bAvail);
	return bestMode;
}

/** Whether 8x8 U or V residual differs from prediction by more than `limit`. */
function chromaNeedsCoding(target: Planes, planes: Planes, cpos: usize, cs: usize, limit: i32): bool {
	if (limit <= 0) return true;
	const vLim = i8x16.splat(<u8>limit);
	let tU = target.u + cpos;
	let pU = planes.u + cpos;
	let tV = target.v + cpos;
	let pV = planes.v + cpos;
	let maxD = i8x16.splat(0);
	for (let r = 0; r < 8; r++, tU += cs, pU += cs, tV += cs, pV += cs) {
		const tu = v128.load64_zero(tU);
		const pu = v128.load64_zero(pU);
		const du = i8x16.sub(i8x16.max_u(tu, pu), i8x16.min_u(tu, pu));
		const tv = v128.load64_zero(tV);
		const pv = v128.load64_zero(pV);
		const dv = i8x16.sub(i8x16.max_u(tv, pv), i8x16.min_u(tv, pv));
		maxD = i8x16.max_u(maxD, i8x16.max_u(du, dv));
	}
	return v128.any_true(i8x16.gt_u(maxD, vLim));
}

/**
 * Full-color SIMD slice encoder.
 * - When `forceIntra` is true, every macroblock is coded as Intra (reusing source intra modes when
 *   `src != 0` and `srcKind >= I_4X4`, otherwise choosing fast Intra16x16 / Intra4x4 modes).
 * - When `forceIntra` is false, inter macroblocks reuse `src`'s partitions/MVs/refs (inter
 *   predictions must already be in `planes`) and code full Y + Cb + Cr residuals.
 */
export function encodeColorSlice(
	src: usize,
	out: Picture,
	target: Planes,
	planes: Planes,
	firstMb: i32,
	endMb: i32,
	sliceQp: i32,
	rcAdj: i32,
	coverMask: usize,
	forceIntra: bool,
	qpBias: i32
): i32 {
	const mbWidth = out.mbWidth;
	const stride = <usize>planes.width;
	const cs = stride >> 1;
	const baseMaxQp = (forceIntra ? MAX_INTRA_QP : BASE_MAX_QP) + rcAdj;
	let prevQp = sliceQp;
	let codedMbs = 0;
	let mbX = firstMb % mbWidth;
	let mbY = firstMb / mbWidth;

	for (let mb = firstMb; mb < endMb; mb++) {
		const pos = <usize>(mbY * 16) * stride + <usize>(mbX * 16);
		const cpos = <usize>(mbY * 8) * cs + <usize>(mbX * 8);
		const srcPic = src != 0 ? changetype<Picture>(src) : changetype<Picture>(0);
		const srcKind = src != 0 ? <i32>load<u8>(srcPic.kind + mb) : forceIntra ? I_16X16 : P_16X16;
		const covered = coverMask != 0 && load<u8>(coverMask + mb) != 0;

		let qp = (src != 0 ? <i32>load<i8>(srcPic.qp + mb) : sliceQp) + rcAdj + qpBias;
		const maxQp = covered ? MAX_PATCH_QP : baseMaxQp;
		if (qp < MIN_QP) qp = MIN_QP;
		else if (qp > maxQp) qp = maxQp;
		if (qp > HARD_MAX_QP) qp = HARD_MAX_QP;

		const tBase = target.y + pos;
		const pBase = planes.y + pos;
		const counts = out.nonZero + mb * NZ_PER_MB;

		if (!forceIntra && srcKind == I_PCM) {
			codedMbs++;
			store<u8>(out.kind + mb, I_PCM);
			store<u8>(out.cbp + mb, 47);
			store<i8>(out.qp + mb, <i8>prevQp);
			memory.fill(counts, 16, NZ_PER_MB);
			const pcmStart = ensureCoefRoom(out, 384);
			out.coefEnd = pcmStart + 384;
			store<i32>(out.coefStart + (mb << 2), pcmStart);
			const levels = out.coefs + (<usize>pcmStart << 1);
			let l = levels;
			for (let row = 0; row < 16; row++) {
				const tAt = tBase + <usize>row * stride;
				const pAt = pBase + <usize>row * stride;
				for (let col = 0; col < 16; col++, l += 2) {
					const s = load<u8>(tAt + col);
					store<i16>(l, s);
					store<u8>(pAt + col, s);
				}
			}
			let lu = levels + 512;
			let lv = levels + 640;
			for (let row = 0; row < 8; row++) {
				const at = cpos + <usize>row * cs;
				for (let col = 0; col < 8; col++, lu += 2, lv += 2) {
					const su = load<u8>(target.u + at + col);
					const sv = load<u8>(target.v + at + col);
					store<i16>(lu, su);
					store<i16>(lv, sv);
					store<u8>(planes.u + at + col, su);
					store<u8>(planes.v + at + col, sv);
				}
			}
		} else if (forceIntra || srcKind >= I_4X4) {
			const avail = intraNeighbours(out, mb, mbX);
			const reuseSourceIntra = src != 0 && srcKind >= I_4X4 && srcKind != I_PCM;
			let useI16 = reuseSourceIntra && srcKind == I_16X16;
			let i16Mode = useI16 ? <i32>load<u8>(out.intra16Mode + mb) : 2;
			let freshI4 = false;

			if (!reuseSourceIntra) {
				const picked = selectIntra16Mode(tBase, pBase, stride, avail);
				i16Mode = picked >>> 24;
				const sad = picked & 0xffffff;
				if (sad <= 2400) {
					useI16 = true;
					store<u8>(out.intra16Mode + mb, <u8>i16Mode);
				} else {
					freshI4 = true;
				}
			}

			if (useI16) {
				codedMbs++;
				store<u8>(out.kind + mb, I_16X16);
				store<i8>(out.qp + mb, <i8>qp);
				prevQp = qp;
				if (reuseSourceIntra) {
					predictIntra16x16(pBase, stride, pBase, stride, i16Mode, avail);
				}
				const acSpan = <i32>load<u16>(ZERO_SAD_INTRA + (qp << 1)) >> 3;
				let acMask = intra16DcAndAcMask(tBase, stride, pBase, stride, acSpan);
				let anyAc = 0;
				while (acMask != 0) {
					const ras = ctz<i32>(acMask);
					acMask &= acMask - 1;
					const blk = blkToRas(ras);
					const off = <usize>(ras >> 2) * 4 * stride + (ras & 3) * 4;
					const count = codeBlock4x4Simd(
						tBase + off,
						stride,
						pBase + off,
						stride,
						qp,
						ROUND_INTRA,
						0,
						0,
						toneLevels + (blk << 5),
						true,
						false,
						0
					);
					store<u8>(counts + blk, <u8>count);
					anyAc |= count;
				}
				const dcCount = forwardLumaDc(toneDcs, qp, ROUND_INTRA, toneLevels + COEF_LUMA_DC * 2);
				store<u8>(counts + NZ_LUMA_DC, <u8>dcCount);
				store<u8>(out.cbp + mb, anyAc != 0 ? 15 : 0);
				packLumaLevels(out, mb, true);
				addLumaResidual(out, mb, pBase, stride);

				const cMode = reuseSourceIntra
					? <i32>load<u8>(out.intraChromaMode + mb)
					: selectChromaIntra(target, planes, cpos, cs, avail);
				if (reuseSourceIntra) {
					predictIntraChroma(planes.u + cpos, cs, planes.u + cpos, cs, cMode, avail);
					predictIntraChroma(planes.v + cpos, cs, planes.v + cpos, cs, cMode, avail);
				} else {
					store<u8>(out.intraChromaMode + mb, <u8>cMode);
				}
				codeChromaMb(out, mb, qp, ROUND_INTRA, target, planes, cpos, cs);
			} else {
				store<u8>(out.kind + mb, I_4X4);
				const modeBase = out.intraMode + (mb << 4);
				const zeroSad = <i32>load<u16>(ZERO_SAD_INTRA + (qp << 1));
				const fastLimit = qp >= 26 ? 2 : qp >= 20 ? 1 : 0;
				const qOff = <usize>qp << 2;
				const even = load<i32>(SCALE_EVEN + qOff);
				const s02 = i32x4.splat(load<i32>(SCALE_C02 + qOff));
				const s13 = i32x4.splat(load<i32>(SCALE_C13 + qOff));
				let cbp = 0;
				for (let blk = 0; blk < 16; blk++) {
					const ras = blkToRas(blk);
					const off = <usize>(ras >> 2) * 4 * stride + (ras & 3) * 4;
					const at = pBase + off;
					const bAvail = blockNeighbours4x4(avail, ras);
					if (freshI4) {
						const mode = selectIntra4Mode(tBase + off, at, stride, bAvail);
						store<u8>(modeBase + ras, <u8>mode);
					} else {
						predictIntra4x4(at, stride, at, stride, <i32>load<u8>(modeBase + ras), bAvail);
					}
					const count = codeBlock4x4Simd(
						tBase + off,
						stride,
						at,
						stride,
						qp,
						ROUND_INTRA,
						zeroSad,
						fastLimit,
						tempBlock,
						false,
						true,
						0
					);
					if (count == 0) continue;
					const dst = toneLevels + (blk << 5);
					v128.store(dst, v128.load(tempBlock));
					v128.store(dst, v128.load(tempBlock, 16), 16);
					store<u8>(counts + blk, <u8>count);
					cbp |= 1 << (blk >> 2);
					const dc0 = <i32>load<i16>(dst);
					if (count == 1 && dc0 != 0) addDc4x4(dc0 * even, at, stride);
					else addResidual4x4Scaled(dst, count, 0, 0, even, s02, s13, at, stride);
				}
				store<u8>(out.cbp + mb, <u8>cbp);
				if (cbp != 0) packLumaLevels(out, mb, false);

				const cMode = reuseSourceIntra
					? <i32>load<u8>(out.intraChromaMode + mb)
					: selectChromaIntra(target, planes, cpos, cs, avail);
				if (reuseSourceIntra) {
					predictIntraChroma(planes.u + cpos, cs, planes.u + cpos, cs, cMode, avail);
					predictIntraChroma(planes.v + cpos, cs, planes.v + cpos, cs, cMode, avail);
				} else {
					store<u8>(out.intraChromaMode + mb, <u8>cMode);
				}
				const cc = codeChromaMb(out, mb, qp, ROUND_INTRA, target, planes, cpos, cs);
				if (cc != 0) cbp |= cc << 4;
				if (cbp != 0) {
					codedMbs++;
					store<i8>(out.qp + mb, <i8>qp);
					prevQp = qp;
				} else {
					store<i8>(out.qp + mb, <i8>prevQp);
				}
			}
		} else {
			// Inter macroblock (predictions for Y, U, V are already in `planes`).
			const srcRef0 = src != 0 ? <i32>load<i8>(srcPic.ref + (mb << 2)) : 0;
			const srcMv0 = src != 0 ? load<i32>(srcPic.mv + (mb << 6)) : 0;
			const zeroSad = <i32>load<u16>(ZERO_SAD_INTER + (qp << 1));
			const mbLimit = !covered && srcKind == P_SKIP && qp >= 20 ? 2 : 0;

			let activeMask = activeBlocksSadMask(tBase, stride, pBase, stride, zeroSad, mbLimit);
			let cbp = 0;
			if (activeMask != 0) {
				const qOff = <usize>qp << 2;
				const even = load<i32>(SCALE_EVEN + qOff);
				const s02 = i32x4.splat(load<i32>(SCALE_C02 + qOff));
				const s13 = i32x4.splat(load<i32>(SCALE_C13 + qOff));
				let pendingDst: usize = 0;
				let pendingAt: usize = 0;
				let pendingCount = 0;
				while (activeMask != 0) {
					const ras = ctz<i32>(activeMask);
					activeMask &= activeMask - 1;
					const blk = blkToRas(ras);
					const off = <usize>(ras >> 2) * 4 * stride + (ras & 3) * 4;
					const at = pBase + off;
					const count = codeBlock4x4Simd(
						tBase + off,
						stride,
						at,
						stride,
						qp,
						ROUND_INTER,
						0,
						0,
						tempBlock,
						false,
						false,
						0
					);
					if (count == 0) continue;
					const dst = toneLevels + (blk << 5);
					v128.store(dst, v128.load(tempBlock));
					v128.store(dst, v128.load(tempBlock, 16), 16);
					store<u8>(counts + blk, <u8>count);
					cbp |= 1 << (blk >> 2);
					const dc0 = <i32>load<i16>(dst);
					if (count == 1 && dc0 != 0) {
						addDc4x4(dc0 * even, at, stride);
					} else if (pendingDst == 0) {
						pendingDst = dst;
						pendingAt = at;
						pendingCount = count;
					} else {
						addResidual4x4Pair(pendingDst, dst, false, 0, 0, s02, s13, pendingAt, at, stride);
						pendingDst = 0;
					}
				}
				if (pendingDst != 0) {
					addResidual4x4Scaled(pendingDst, pendingCount, 0, 0, even, s02, s13, pendingAt, stride);
				}
			}
			store<u8>(out.cbp + mb, <u8>cbp);
			if (cbp != 0) packLumaLevels(out, mb, false);

			const chromaLimit = covered ? 0 : qp >= 28 ? 1 : 0;
			if (chromaNeedsCoding(target, planes, cpos, cs, chromaLimit)) {
				const cc = codeChromaMb(out, mb, qp, ROUND_INTER, target, planes, cpos, cs);
				if (cc != 0) cbp |= cc << 4;
			}
			if (cbp == 0) {
				store<i8>(out.qp + mb, <i8>prevQp);
				if (srcKind == P_SKIP) {
					store<u8>(out.kind + mb, P_SKIP);
				} else if (
					srcKind == P_16X16 &&
					srcRef0 == 0 &&
					srcMv0 == skipVector(out, mb, sliceFlags(mb, mbX, firstMb, mbWidth))
				) {
					store<u8>(out.kind + mb, P_SKIP);
				}
			} else {
				codedMbs++;
				store<u8>(out.kind + mb, srcKind == P_SKIP ? P_16X16 : srcKind);
				store<i8>(out.qp + mb, <i8>qp);
				prevQp = qp;
			}
		}

		if (++mbX == mbWidth) {
			mbX = 0;
			mbY++;
		}
	}

	return codedMbs;
}
