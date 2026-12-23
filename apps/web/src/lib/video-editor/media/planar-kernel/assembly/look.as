/**
 * WebAssembly SIMD kernel for applying and baking 3D YUV colour looks.
 *
 * The compiled module has no static data segments so it can safely import any
 * caller-owned WebAssembly.Memory without overwriting the caller's own static
 * tables. The 1 KiB trilinear weight table lives at the start of each baked
 * look buffer (bytes 0..1023), followed by 64x64 (V, U) columns of 2048 bytes
 * each (Y at +0, U at +520, V at +1040; 65 nodes * 4 i16 UV corners = 520 B).
 */

const GRID: i32 = 65;
const CELLS: i32 = 64;
const WEIGHTS_BYTES: usize = 1024;
const PLANE_COL_BYTES: usize = 520; // 65 * 4 * 2 bytes
const U_COL_OFFSET: usize = 520;
const V_COL_OFFSET: usize = 1040;
const COL_SHIFT: i32 = 11; // 2048 bytes per (iv, iu) column

const SCALE_FIXED: f32 = 32.0;
const LUT_MIN_FIXED: i32 = -8192; // -256.0 levels
const LUT_MAX_FIXED: i32 = 16352; // +511.0 levels

// Exact matrix of media/planar-canvas-reader.ts (limited range BT.709).
const BT709_KR: f32 = 0.2126;
const BT709_KG: f32 = 0.7152;
const BT709_KB: f32 = 0.0722;
const BT709_U_SCALE: f32 = 224.0 / 1.8556;
const BT709_V_SCALE: f32 = 224.0 / 1.5748;

const EXTRAP_STEP: f32 = 15.0 / 255.0;
// Half-weight linear extrapolation is minimax-optimal at the gamut boundary:
// in-gamut slopes stay accurate without overshooting GPU-clamped out-of-gamut 4:2:0 pixels.
const EXTRAP_WEIGHT: f32 = 0.5;

@inline
function clamp01(x: f32): f32 {
	return x < 0.0 ? 0.0 : x > 1.0 ? 1.0 : x;
}

@inline
function toFixed16(value: f32): i16 {
	const scaled = <i32>nearest<f32>(value * SCALE_FIXED);
	const clamped =
		scaled < LUT_MIN_FIXED ? LUT_MIN_FIXED : scaled > LUT_MAX_FIXED ? LUT_MAX_FIXED : scaled;
	return <i16>clamped;
}

/**
 * Sample an RGB cube (M^3 RGBA8, R fastest, uniform knots spanning 0..255)
 * at continuous [0..1] coordinates and write the 3 floats to `out`.
 */
@inline
function sampleRgbCube(
	rgbLut: usize,
	rgbSize: i32,
	r: f32,
	g: f32,
	b: f32,
	outPtr: usize
): void {
	const maxIdx = rgbSize - 2;
	const scale = <f32>(rgbSize - 1);
	const rf = clamp01(r) * scale;
	const gf = clamp01(g) * scale;
	const bf = clamp01(b) * scale;

	let r0 = <i32>floor<f32>(rf);
	if (r0 > maxIdx) r0 = maxIdx;
	let g0 = <i32>floor<f32>(gf);
	if (g0 > maxIdx) g0 = maxIdx;
	let b0 = <i32>floor<f32>(bf);
	if (b0 > maxIdx) b0 = maxIdx;

	const fr = rf - <f32>r0;
	const fg = gf - <f32>g0;
	const fb = bf - <f32>b0;

	const strideG = <usize>(rgbSize << 2);
	const strideB = <usize>(rgbSize * rgbSize << 2);
	const i000 = rgbLut + <usize>b0 * strideB + <usize>g0 * strideG + (<usize>r0 << 2);
	const i100 = i000 + 4;
	const i010 = i000 + strideG;
	const i110 = i010 + 4;
	const i001 = i000 + strideB;
	const i101 = i001 + 4;
	const i011 = i001 + strideG;
	const i111 = i011 + 4;

	const inv255: f32 = 1.0 / 255.0;
	for (let c: usize = 0; c < 3; c++) {
		const c000 = <f32>load<u8>(i000 + c);
		const c100 = <f32>load<u8>(i100 + c);
		const c010 = <f32>load<u8>(i010 + c);
		const c110 = <f32>load<u8>(i110 + c);
		const c001 = <f32>load<u8>(i001 + c);
		const c101 = <f32>load<u8>(i101 + c);
		const c011 = <f32>load<u8>(i011 + c);
		const c111 = <f32>load<u8>(i111 + c);

		const c00 = c000 + (c100 - c000) * fr;
		const c10 = c010 + (c110 - c010) * fr;
		const c01 = c001 + (c101 - c001) * fr;
		const c11 = c011 + (c111 - c011) * fr;
		const c0 = c00 + (c10 - c00) * fg;
		const c1 = c01 + (c11 - c01) * fg;
		store<f32>(outPtr + (c << 2), (c0 + (c1 - c0) * fb) * inv255);
	}
}

/**
 * Resample a converted RGB cube into the 65x65x65 limited-BT.709 YUV lattice
 * and pack the trilinear weights + pre-packed 4-corner columns into `lutOut`.
 *
 * `scratch` must hold at least 65*65*65*6 + 32 bytes (raw YUV nodes + 2 f32x3 temps).
 */
export function bakeLattice(
	rgbLut: usize,
	rgbSize: i32,
	scratch: usize,
	lutOut: usize,
	kr: f32,
	kg: f32,
	kb: f32,
	yOff: f32,
	yScale: f32,
	uvScale: f32
): void {
	// 1. Write the 64-entry (1 KiB) trilinear weight table at lutOut + 0.
	let wPtr = lutOut;
	for (let fv = 0; fv < 4; fv++) {
		const sfv = 4 - fv;
		for (let fu = 0; fu < 4; fu++) {
			const sfu = 4 - fu;
			const w00 = sfu * sfv;
			const w10 = fu * sfv;
			const w01 = sfu * fv;
			const w11 = fu * fv;
			for (let fy = 0; fy < 4; fy++) {
				const wy0 = 4 - fy;
				const wy1 = fy;
				store<i16>(wPtr, <i16>(w00 * wy0), 0);
				store<i16>(wPtr, <i16>(w10 * wy0), 2);
				store<i16>(wPtr, <i16>(w01 * wy0), 4);
				store<i16>(wPtr, <i16>(w11 * wy0), 6);
				store<i16>(wPtr, <i16>(w00 * wy1), 8);
				store<i16>(wPtr, <i16>(w10 * wy1), 10);
				store<i16>(wPtr, <i16>(w01 * wy1), 12);
				store<i16>(wPtr, <i16>(w11 * wy1), 14);
				wPtr += 16;
			}
		}
	}

	// 2. Evaluate all 65^3 YUV lattice nodes, linearly extrapolating the 1-cell
	//    shell outside the RGB gamut so boundary cells never bend inward, while
	//    clamping deeper out-of-gamut nodes to match GPU decode clamping.
	const fcPtr = scratch;
	const fnPtr = scratch + 16;
	const rawYuv = scratch + 32;

	const rVCoef: f32 = <f32>2.0 * (<f32>1.0 - kr);
	const bUCoef: f32 = <f32>2.0 * (<f32>1.0 - kb);
	const gUCoef: f32 = -(<f32>2.0 * kb * (<f32>1.0 - kb)) / kg;
	const gVCoef: f32 = -(<f32>2.0 * kr * (<f32>1.0 - kr)) / kg;

	const stepY: f32 = <f32>4.0 * yScale;
	const stepUV: f32 = <f32>4.0 * uvScale;
	const eps: f32 = <f32>1e-4;
	const maxDr: f32 = stepY + rVCoef * stepUV + eps;
	const maxDg: f32 = stepY + (-gUCoef - gVCoef) * stepUV + eps;
	const maxDb: f32 = stepY + bUCoef * stepUV + eps;

	let rawPtr = rawYuv;
	for (let iv = 0; iv < GRID; iv++) {
		const v: f32 = (<f32>(iv << 2) - <f32>128.0) * uvScale;
		const rV: f32 = rVCoef * v;
		const gV: f32 = gVCoef * v;
		for (let iu = 0; iu < GRID; iu++) {
			const u: f32 = (<f32>(iu << 2) - <f32>128.0) * uvScale;
			const gUV: f32 = gV + gUCoef * u;
			const bU: f32 = bUCoef * u;
			for (let iy = 0; iy < GRID; iy++) {
				const y: f32 = (<f32>(iy << 2) - yOff) * yScale;
				const r: f32 = y + rV;
				const g: f32 = y + gUV;
				const b: f32 = y + bU;

				const inGamut =
					r >= <f32>0.0 &&
					r <= <f32>1.0 &&
					g >= <f32>0.0 &&
					g <= <f32>1.0 &&
					b >= <f32>0.0 &&
					b <= <f32>1.0;
				const nearShell =
					!inGamut &&
					r >= -maxDr &&
					r <= <f32>1.0 + maxDr &&
					g >= -maxDg &&
					g <= <f32>1.0 + maxDg &&
					b >= -maxDb &&
					b <= <f32>1.0 + maxDb;

				let er: f32;
				let eg: f32;
				let eb: f32;

				if (!nearShell) {
					sampleRgbCube(rgbLut, rgbSize, r, g, b, fcPtr);
					er = load<f32>(fcPtr, 0);
					eg = load<f32>(fcPtr, 4);
					eb = load<f32>(fcPtr, 8);
				} else {
					const cr = clamp01(r);
					const cg = clamp01(g);
					const cb = clamp01(b);
					sampleRgbCube(rgbLut, rgbSize, cr, cg, cb, fcPtr);
					const fcr = load<f32>(fcPtr, 0);
					const fcg = load<f32>(fcPtr, 4);
					const fcb = load<f32>(fcPtr, 8);
					er = fcr;
					eg = fcg;
					eb = fcb;

					if (r != cr) {
						const nr: f32 = cr == <f32>0.0 ? EXTRAP_STEP : <f32>1.0 - EXTRAP_STEP;
						sampleRgbCube(rgbLut, rgbSize, nr, cg, cb, fnPtr);
						const scale: f32 = ((r - cr) / (nr - cr)) * EXTRAP_WEIGHT;
						er += (load<f32>(fnPtr, 0) - fcr) * scale;
						eg += (load<f32>(fnPtr, 4) - fcg) * scale;
						eb += (load<f32>(fnPtr, 8) - fcb) * scale;
					}
					if (g != cg) {
						const ng: f32 = cg == <f32>0.0 ? EXTRAP_STEP : <f32>1.0 - EXTRAP_STEP;
						sampleRgbCube(rgbLut, rgbSize, cr, ng, cb, fnPtr);
						const scale: f32 = ((g - cg) / (ng - cg)) * EXTRAP_WEIGHT;
						er += (load<f32>(fnPtr, 0) - fcr) * scale;
						eg += (load<f32>(fnPtr, 4) - fcg) * scale;
						eb += (load<f32>(fnPtr, 8) - fcb) * scale;
					}
					if (b != cb) {
						const nb: f32 = cb == <f32>0.0 ? EXTRAP_STEP : <f32>1.0 - EXTRAP_STEP;
						sampleRgbCube(rgbLut, rgbSize, cr, cg, nb, fnPtr);
						const scale: f32 = ((b - cb) / (nb - cb)) * EXTRAP_WEIGHT;
						er += (load<f32>(fnPtr, 0) - fcr) * scale;
						eg += (load<f32>(fnPtr, 4) - fcg) * scale;
						eb += (load<f32>(fnPtr, 8) - fcb) * scale;
					}
				}

				const luma: f32 = BT709_KR * er + BT709_KG * eg + BT709_KB * eb;
				const yOut: f32 = <f32>16.0 + <f32>219.0 * luma;
				const uOut: f32 = <f32>128.0 + BT709_U_SCALE * (eb - luma);
				const vOut: f32 = <f32>128.0 + BT709_V_SCALE * (er - luma);

				store<i16>(rawPtr, toFixed16(yOut), 0);
				store<i16>(rawPtr, toFixed16(uOut), 2);
				store<i16>(rawPtr, toFixed16(vOut), 4);
				rawPtr += 6;
			}
		}
	}

	// 3. Pack the 4 UV corners of every cell into column-interleaved layout.
	const rawColStride: usize = <usize>(GRID * 6);
	const rawSliceStride: usize = <usize>(GRID * GRID * 6);
	const colsBase = lutOut + WEIGHTS_BYTES;

	for (let iv = 0; iv < CELLS; iv++) {
		const sliceBase = rawYuv + <usize>iv * rawSliceStride;
		for (let iu = 0; iu < CELLS; iu++) {
			const r00 = sliceBase + <usize>iu * rawColStride;
			const r10 = r00 + rawColStride;
			const r01 = r00 + rawSliceStride;
			const r11 = r01 + rawColStride;

			const colIdx = (iv << 6) | iu;
			const colBase = colsBase + (<usize>colIdx << COL_SHIFT);

			for (let iy = 0; iy < GRID; iy++) {
				const ro = <usize>(iy * 6);
				const co = colBase + (<usize>iy << 3);

				// Y corners
				store<i16>(co, load<i16>(r00 + ro, 0), 0);
				store<i16>(co, load<i16>(r10 + ro, 0), 2);
				store<i16>(co, load<i16>(r01 + ro, 0), 4);
				store<i16>(co, load<i16>(r11 + ro, 0), 6);

				// U corners
				const cu = co + U_COL_OFFSET;
				store<i16>(cu, load<i16>(r00 + ro, 2), 0);
				store<i16>(cu, load<i16>(r10 + ro, 2), 2);
				store<i16>(cu, load<i16>(r01 + ro, 2), 4);
				store<i16>(cu, load<i16>(r11 + ro, 2), 6);

				// V corners
				const cv = co + V_COL_OFFSET;
				store<i16>(cv, load<i16>(r00 + ro, 4), 0);
				store<i16>(cv, load<i16>(r10 + ro, 4), 2);
				store<i16>(cv, load<i16>(r01 + ro, 4), 4);
				store<i16>(cv, load<i16>(r11 + ro, 4), 6);
			}
		}
	}
}

@inline
function sum4(d0: v128, d1: v128, d2: v128, d3: v128): v128 {
	const a01 = i32x4.add(
		v128.shuffle<i32>(d0, d1, 0, 2, 4, 6),
		v128.shuffle<i32>(d0, d1, 1, 3, 5, 7)
	);
	const a23 = i32x4.add(
		v128.shuffle<i32>(d2, d3, 0, 2, 4, 6),
		v128.shuffle<i32>(d2, d3, 1, 3, 5, 7)
	);
	return i32x4.add(
		v128.shuffle<i32>(a01, a23, 0, 2, 4, 6),
		v128.shuffle<i32>(a01, a23, 1, 3, 5, 7)
	);
}

// Keep the row loop in its own function so TurboFan dedicates all GPRs to the inner loop.
@noinline
function processRow(
	lut: usize,
	sy0: usize,
	sy1: usize,
	su: usize,
	sv: usize,
	dy0: usize,
	dy1: usize,
	du: usize,
	dv: usize,
	halfW: i32
): void {
	const colsBase = lut + WEIGHTS_BYTES;
	const roundV = i32x4.splat(1024);
	const minY = i16x8.splat(16);
	const maxY = i16x8.splat(235);
	const minC = i16x8.splat(16);
	const maxC = i16x8.splat(240);

	const halfW2 = halfW & ~1;
	let bx = 0;
	for (; bx < halfW2; bx += 2) {
		const lx = <usize>(bx << 1);
		const u2 = <i32>load<u16>(su + <usize>bx);
		const v2 = <i32>load<u16>(sv + <usize>bx);
		const r0 = load<u32>(sy0 + lx);
		const r1 = load<u32>(sy1 + lx);

		// First 2x2 block
		let u = u2 & 255;
		let v = v2 & 255;
		let y0 = <i32>(r0 & 255);
		let y1 = <i32>((r0 >> 8) & 255);
		let y2 = <i32>(r1 & 255);
		let y3 = <i32>((r1 >> 8) & 255);
		let wBase = lut + (<usize>(((v & 3) << 2) | (u & 3)) << 6);
		let col = colsBase + (<usize>(((v >> 2) << 6) | (u >> 2)) << COL_SHIFT);

		const d0a = i32x4.dot_i16x8_s(
			v128.load(col + (<usize>(y0 & ~3) << 1)),
			v128.load(wBase + (<usize>(y0 & 3) << 4))
		);
		const d1a = i32x4.dot_i16x8_s(
			v128.load(col + (<usize>(y1 & ~3) << 1)),
			v128.load(wBase + (<usize>(y1 & 3) << 4))
		);
		const d2a = i32x4.dot_i16x8_s(
			v128.load(col + (<usize>(y2 & ~3) << 1)),
			v128.load(wBase + (<usize>(y2 & 3) << 4))
		);
		const d3a = i32x4.dot_i16x8_s(
			v128.load(col + (<usize>(y3 & ~3) << 1)),
			v128.load(wBase + (<usize>(y3 & 3) << 4))
		);
		const outY0 = i32x4.shr_s(i32x4.add(sum4(d0a, d1a, d2a, d3a), roundV), 11);

		let yAvg = (y0 + y1 + y2 + y3 + 2) >> 2;
		let cBase = col + (<usize>(yAvg & ~3) << 1);
		let wA = v128.load(wBase + (<usize>(yAvg & 3) << 4));
		const du0 = i32x4.dot_i16x8_s(v128.load(cBase, U_COL_OFFSET), wA);
		const dv0 = i32x4.dot_i16x8_s(v128.load(cBase, V_COL_OFFSET), wA);

		// Second 2x2 block
		u = u2 >> 8;
		v = v2 >> 8;
		y0 = <i32>((r0 >> 16) & 255);
		y1 = <i32>(r0 >>> 24);
		y2 = <i32>((r1 >> 16) & 255);
		y3 = <i32>(r1 >>> 24);
		wBase = lut + (<usize>(((v & 3) << 2) | (u & 3)) << 6);
		col = colsBase + (<usize>(((v >> 2) << 6) | (u >> 2)) << COL_SHIFT);

		const d0b = i32x4.dot_i16x8_s(
			v128.load(col + (<usize>(y0 & ~3) << 1)),
			v128.load(wBase + (<usize>(y0 & 3) << 4))
		);
		const d1b = i32x4.dot_i16x8_s(
			v128.load(col + (<usize>(y1 & ~3) << 1)),
			v128.load(wBase + (<usize>(y1 & 3) << 4))
		);
		const d2b = i32x4.dot_i16x8_s(
			v128.load(col + (<usize>(y2 & ~3) << 1)),
			v128.load(wBase + (<usize>(y2 & 3) << 4))
		);
		const d3b = i32x4.dot_i16x8_s(
			v128.load(col + (<usize>(y3 & ~3) << 1)),
			v128.load(wBase + (<usize>(y3 & 3) << 4))
		);
		const outY1 = i32x4.shr_s(i32x4.add(sum4(d0b, d1b, d2b, d3b), roundV), 11);

		yAvg = (y0 + y1 + y2 + y3 + 2) >> 2;
		cBase = col + (<usize>(yAvg & ~3) << 1);
		wA = v128.load(wBase + (<usize>(yAvg & 3) << 4));
		const du1 = i32x4.dot_i16x8_s(v128.load(cBase, U_COL_OFFSET), wA);
		const dv1 = i32x4.dot_i16x8_s(v128.load(cBase, V_COL_OFFSET), wA);

		const y01 = i16x8.min_s(i16x8.max_s(i16x8.narrow_i32x4_s(outY0, outY1), minY), maxY);
		const uv = i32x4.shr_s(i32x4.add(sum4(du0, du1, dv0, dv1), roundV), 11);
		const uv16 = i16x8.min_s(i16x8.max_s(i16x8.narrow_i32x4_s(uv, uv), minC), maxC);
		const packed = i8x16.narrow_i16x8_u(y01, uv16);
		const rows = v128.shuffle<i16>(packed, packed, 0, 2, 1, 3, 4, 5, 0, 0);
		store<u32>(dy0 + lx, i32x4.extract_lane(rows, 0));
		store<u32>(dy1 + lx, i32x4.extract_lane(rows, 1));
		store<u16>(du + <usize>bx, <u16>i16x8.extract_lane_u(rows, 4));
		store<u16>(dv + <usize>bx, <u16>i16x8.extract_lane_u(rows, 5));
	}

	if (bx < halfW) {
		const lx = <usize>(bx << 1);
		const u = <i32>load<u8>(su + <usize>bx);
		const v = <i32>load<u8>(sv + <usize>bx);
		const p0 = <i32>load<u16>(sy0 + lx);
		const p1 = <i32>load<u16>(sy1 + lx);
		const y0 = p0 & 255;
		const y1 = p0 >> 8;
		const y2 = p1 & 255;
		const y3 = p1 >> 8;
		const wBase = lut + (<usize>(((v & 3) << 2) | (u & 3)) << 6);
		const col = colsBase + (<usize>(((v >> 2) << 6) | (u >> 2)) << COL_SHIFT);

		const d0 = i32x4.dot_i16x8_s(
			v128.load(col + (<usize>(y0 & ~3) << 1)),
			v128.load(wBase + (<usize>(y0 & 3) << 4))
		);
		const d1 = i32x4.dot_i16x8_s(
			v128.load(col + (<usize>(y1 & ~3) << 1)),
			v128.load(wBase + (<usize>(y1 & 3) << 4))
		);
		const d2 = i32x4.dot_i16x8_s(
			v128.load(col + (<usize>(y2 & ~3) << 1)),
			v128.load(wBase + (<usize>(y2 & 3) << 4))
		);
		const d3 = i32x4.dot_i16x8_s(
			v128.load(col + (<usize>(y3 & ~3) << 1)),
			v128.load(wBase + (<usize>(y3 & 3) << 4))
		);
		const outY = i32x4.shr_s(i32x4.add(sum4(d0, d1, d2, d3), roundV), 11);

		const yAvg = (y0 + y1 + y2 + y3 + 2) >> 2;
		const cBase = col + (<usize>(yAvg & ~3) << 1);
		const wA = v128.load(wBase + (<usize>(yAvg & 3) << 4));
		const du0 = i32x4.dot_i16x8_s(v128.load(cBase, U_COL_OFFSET), wA);
		const dv0 = i32x4.dot_i16x8_s(v128.load(cBase, V_COL_OFFSET), wA);
		const uv = i32x4.shr_s(i32x4.add(sum4(du0, dv0, du0, dv0), roundV), 11);

		const y16 = i16x8.min_s(i16x8.max_s(i16x8.narrow_i32x4_s(outY, outY), minY), maxY);
		const c16 = i16x8.min_s(i16x8.max_s(i16x8.narrow_i32x4_s(uv, uv), minC), maxC);
		const packed = i8x16.narrow_i16x8_u(y16, c16);
		store<u16>(dy0 + lx, <u16>i16x8.extract_lane_u(packed, 0));
		store<u16>(dy1 + lx, <u16>i16x8.extract_lane_u(packed, 1));
		store<u8>(du + <usize>bx, <u8>i8x16.extract_lane_u(packed, 8));
		store<u8>(dv + <usize>bx, <u8>i8x16.extract_lane_u(packed, 9));
	}
}

/**
 * Apply the pre-packed look at `lut` to an even-aligned rectangle `(x, y, width, height)`
 * of I420 planes. Safe in place when source and target addresses are equal.
 */
export function applyLook(
	lut: usize,
	srcY: usize,
	srcU: usize,
	srcV: usize,
	srcYStride: i32,
	srcUvStride: i32,
	dstY: usize,
	dstU: usize,
	dstV: usize,
	dstYStride: i32,
	dstUvStride: i32,
	x: i32,
	y: i32,
	width: i32,
	height: i32
): void {
	const halfW = width >> 1;
	const halfH = height >> 1;
	const xHalf = x >> 1;
	const yHalf = y >> 1;
	for (let by = 0; by < halfH; by++) {
		const sy0 = srcY + <usize>((y + (by << 1)) * srcYStride + x);
		const dy0 = dstY + <usize>((y + (by << 1)) * dstYStride + x);
		const su = srcU + <usize>((yHalf + by) * srcUvStride + xHalf);
		const sv = srcV + <usize>((yHalf + by) * srcUvStride + xHalf);
		const du = dstU + <usize>((yHalf + by) * dstUvStride + xHalf);
		const dv = dstV + <usize>((yHalf + by) * dstUvStride + xHalf);
		processRow(
			lut,
			sy0,
			sy0 + <usize>srcYStride,
			su,
			sv,
			dy0,
			dy0 + <usize>dstYStride,
			du,
			dv,
			halfW
		);
	}
}
