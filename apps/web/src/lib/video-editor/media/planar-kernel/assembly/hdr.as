/**
 * WebAssembly SIMD kernel for fast HDR-to-SDR conversion directly between planar
 * YUV buffers (10/12-bit I420P10/I422P10/I444P10/I420P12 or 8-bit I420/NV12 ->
 * limited-range BT.709 I420 or sRGB RGBA), plus 16-bit 2x2 plane halving.
 *
 * Uses a 65x65x65 3D YUV->YUV table (baked once per source kind from the exact
 * HDR-to-SDR curve via `bakeHdrLattice`) with 9-bit 3-bit-fractional trilinear
 * SIMD interpolation (`applyHdrLook10`):
 *   - Layout at `lutOut` (8,396,800 bytes = 8,192 B weight table + 64*64*2048 B columns):
 *     +0..8191   512 entries * 8 i16: precomputed 3-bit trilinear weights
 *     +8192..    64x64 (iv, iu) columns of 2048 bytes each:
 *                Y at +0, U at +520, V at +1040 (65 nodes * 4 i16 UV corners).
 */

const GRID: i32 = 65;
const CELLS: i32 = 64;
const WEIGHTS_BYTES: usize = 8192; // 8*8*8 * 16 B = 8 KiB precomputed 3-bit trilinear weights
const U_COL_OFFSET: usize = 520;
const V_COL_OFFSET: usize = 1040;
const COL_SHIFT: i32 = 11; // 2048 bytes per (iv, iu) column

const SCALE_FIXED: f32 = 32.0;
const LUT_MIN_FIXED: i32 = -8192;
const LUT_MAX_FIXED: i32 = 16352;

const BT709_KR: f32 = 0.2126;
const BT709_KG: f32 = 0.7152;
const BT709_KB: f32 = 0.0722;
const BT709_U_SCALE: f32 = 224.0 / 1.8556;
const BT709_V_SCALE: f32 = 224.0 / 1.5748;

const EOTF_OFFSET: usize = 128;
const HLG_OOTF_OFFSET: usize = 16512;
const SRGB_OETF_OFFSET: usize = 32896;
const LUT_MAX_F: f32 = 4095.0;

const KNEE: f32 = 0.75;
const KNEE_INV_SPAN: f32 = 4.0;
const KNEE_SPAN: f32 = 0.25;
const DESAT_START: f32 = 0.8;
const DESAT_INV_SPAN: f32 = 5.0;
const DESAT_AMOUNT: f32 = 0.65;
const EXTRAP_STEP: f32 = 15.0 / 255.0;
const EXTRAP_WEIGHT: f32 = 0.5;

/** Average 2x2 blocks of unsigned 16-bit samples (10/12-bit YUV planes). */
export function halvePlane16(
	source: usize,
	sourceStrideBytes: i32,
	target: usize,
	targetStrideBytes: i32,
	width: i32,
	height: i32
): void {
	const roundEven = i32x4.splat(1);
	const roundOdd = i32x4.splat(2);
	for (let y = 0; y < height; y++) {
		const row0 = source + <usize>(y * 2) * <usize>sourceStrideBytes;
		const row1 = row0 + <usize>sourceStrideBytes;
		const dst = target + <usize>y * <usize>targetStrideBytes;
		const rounding = (y & 1) != 0 ? roundOdd : roundEven;
		let x = 0;
		for (; x + 8 <= width; x += 8) {
			const sOff = <usize>(x << 2);
			const t0 = i32x4.extadd_pairwise_i16x8_u(v128.load(row0 + sOff));
			const t1 = i32x4.extadd_pairwise_i16x8_u(v128.load(row0 + sOff, 16));
			const b0 = i32x4.extadd_pairwise_i16x8_u(v128.load(row1 + sOff));
			const b1 = i32x4.extadd_pairwise_i16x8_u(v128.load(row1 + sOff, 16));
			const s0 = i32x4.shr_u(i32x4.add(i32x4.add(t0, b0), rounding), 2);
			const s1 = i32x4.shr_u(i32x4.add(i32x4.add(t1, b1), rounding), 2);
			v128.store(dst + <usize>(x << 1), i16x8.narrow_i32x4_u(s0, s1));
		}
		const rScalar = (y & 1) != 0 ? 2 : 1;
		for (; x < width; x++) {
			const sOff = <usize>(x << 2);
			const sum =
				<u32>load<u16>(row0 + sOff, 0) +
				<u32>load<u16>(row0 + sOff, 2) +
				<u32>load<u16>(row1 + sOff, 0) +
				<u32>load<u16>(row1 + sOff, 2) +
				<u32>rScalar;
			store<u16>(dst + <usize>(x << 1), <u16>(sum >> 2));
		}
	}
}

// @ts-ignore: decorator
@inline
function clamp01(x: f32): f32 {
	return x < 0.0 ? 0.0 : x > 1.0 ? 1.0 : x;
}

// @ts-ignore: decorator
@inline
function toFixed16(value: f32): i16 {
	const scaled = <i32>nearest<f32>(value * SCALE_FIXED);
	const clamped =
		scaled < LUT_MIN_FIXED ? LUT_MIN_FIXED : scaled > LUT_MAX_FIXED ? LUT_MAX_FIXED : scaled;
	return <i16>clamped;
}

// @ts-ignore: decorator
@inline
function evalHdrCurveScalar(
	rP: f32,
	gP: f32,
	bP: f32,
	tables: usize,
	isHlg: bool,
	yKr: f32,
	yKg: f32,
	yKb: f32,
	m00: f32,
	m01: f32,
	m02: f32,
	m10: f32,
	m11: f32,
	m12: f32,
	m20: f32,
	m21: f32,
	m22: f32,
	outPtr: usize
): void {
	const eotf = tables + EOTF_OFFSET;
	const rIdx = <usize>(<i32>nearest<f32>(clamp01(rP) * LUT_MAX_F));
	const gIdx = <usize>(<i32>nearest<f32>(clamp01(gP) * LUT_MAX_F));
	const bIdx = <usize>(<i32>nearest<f32>(clamp01(bP) * LUT_MAX_F));
	let lr = load<f32>(eotf + (rIdx << 2));
	let lg = load<f32>(eotf + (gIdx << 2));
	let lb = load<f32>(eotf + (bIdx << 2));

	if (isHlg) {
		const ys = clamp01(<f32>0.2627 * lr + <f32>0.678 * lg + <f32>0.0593 * lb);
		const ootfIdx = <usize>(<i32>nearest<f32>(Mathf.sqrt(ys) * LUT_MAX_F));
		const gain = load<f32>(tables + HLG_OOTF_OFFSET + (ootfIdx << 2));
		lr *= gain;
		lg *= gain;
		lb *= gain;
	}

	const yIn = yKr * lr + yKg * lg + yKb * lb;
	let yOut = yIn;
	if (yIn > KNEE) {
		const t = (yIn - KNEE) * KNEE_INV_SPAN;
		yOut = KNEE + KNEE_SPAN * (t / (<f32>1.0 + t));
	}
	const scale = yIn > <f32>1e-6 ? yOut / yIn : <f32>1.0;
	let tr = lr * scale;
	let tg = lg * scale;
	let tb = lb * scale;

	if (yOut > DESAT_START) {
		const u = clamp01((yOut - DESAT_START) * DESAT_INV_SPAN);
		const desat = u * u * (<f32>3.0 - <f32>2.0 * u) * DESAT_AMOUNT;
		tr += (yOut - tr) * desat;
		tg += (yOut - tg) * desat;
		tb += (yOut - tb) * desat;
	}

	let r7 = m00 * tr + m01 * tg + m02 * tb;
	let g7 = m10 * tr + m11 * tg + m12 * tb;
	let b7 = m20 * tr + m21 * tg + m22 * tb;

	const minC = Mathf.min(Mathf.min(r7, g7), b7);
	const maxC = Mathf.max(Mathf.max(r7, g7), b7);
	if (minC < <f32>0.0 || maxC > <f32>1.0) {
		const luma = clamp01(BT709_KR * r7 + BT709_KG * g7 + BT709_KB * b7);
		let cs: f32 = 1.0;
		if (minC < <f32>0.0 && luma > minC) cs = Mathf.min(cs, luma / (luma - minC));
		if (maxC > <f32>1.0 && maxC > luma) cs = Mathf.min(cs, (<f32>1.0 - luma) / (maxC - luma));
		if (cs < <f32>0.0) cs = 0.0;
		r7 = luma + (r7 - luma) * cs;
		g7 = luma + (g7 - luma) * cs;
		b7 = luma + (b7 - luma) * cs;
	}

	const oetf = tables + SRGB_OETF_OFFSET;
	const sr = load<f32>(oetf + (<usize>(<i32>nearest<f32>(clamp01(r7) * LUT_MAX_F)) << 2));
	const sg = load<f32>(oetf + (<usize>(<i32>nearest<f32>(clamp01(g7) * LUT_MAX_F)) << 2));
	const sb = load<f32>(oetf + (<usize>(<i32>nearest<f32>(clamp01(b7) * LUT_MAX_F)) << 2));
	store<f32>(outPtr, sr, 0);
	store<f32>(outPtr, sg, 4);
	store<f32>(outPtr, sb, 8);
}

/**
 * Bake a 65x65x65 3D YUV->YUV table for `applyHdrLook10` directly from the exact
 * curve's 1D EOTF/OOTF/OETF tables at `tables` (49,280 bytes: 128 B header +
 * 4096*f32 EOTF + 4096*f32 HLG OOTF + 4096*f32 float sRGB OETF).
 *
 * `scratch` must hold at least 65*65*65*6 + 32 bytes.
 * `lutOut` must hold 1024 + 64*64*2048 = 8,389,632 bytes.
 */
export function bakeHdrLattice(tables: usize, scratch: usize, lutOut: usize): void {
	// 1. Write 512-entry (8 KiB) 3-bit trilinear weight table at lutOut + 0
	//    indexed by (((fv << 3) | fu) << 3) | fy. Zero runtime multiplies.
	let wPtr = lutOut;
	for (let fv = 0; fv < 8; fv++) {
		const sfv = 8 - fv;
		for (let fu = 0; fu < 8; fu++) {
			const sfu = 8 - fu;
			const w00 = sfu * sfv;
			const w10 = fu * sfv;
			const w01 = sfu * fv;
			const w11 = fu * fv;
			for (let fy = 0; fy < 8; fy++) {
				const wy0 = 8 - fy;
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

	// 2. Evaluate all 65^3 10-bit YUV nodes (grid step = 16 in 0..1024).
	const yOff = load<f32>(tables, 0);
	const yInvRange = load<f32>(tables, 4);
	const cOff = load<f32>(tables, 8);
	const cInvRange = load<f32>(tables, 12);
	const rVCoef = load<f32>(tables, 16);
	const gUCoef = load<f32>(tables, 20);
	const gVCoef = load<f32>(tables, 24);
	const bUCoef = load<f32>(tables, 28);
	const yKr = load<f32>(tables, 32);
	const yKg = load<f32>(tables, 36);
	const yKb = load<f32>(tables, 40);
	const m00 = load<f32>(tables, 44);
	const m01 = load<f32>(tables, 48);
	const m02 = load<f32>(tables, 52);
	const m10 = load<f32>(tables, 56);
	const m11 = load<f32>(tables, 60);
	const m12 = load<f32>(tables, 64);
	const m20 = load<f32>(tables, 68);
	const m21 = load<f32>(tables, 72);
	const m22 = load<f32>(tables, 76);
	const isHlg = load<f32>(tables, 80) > 0.5;

	const stepY: f32 = <f32>16.0 * yInvRange;
	const stepUV: f32 = <f32>16.0 * cInvRange;
	const eps: f32 = <f32>1e-4;
	const maxDr: f32 = stepY + rVCoef * stepUV + eps;
	const maxDg: f32 = stepY + (-gUCoef - gVCoef) * stepUV + eps;
	const maxDb: f32 = stepY + bUCoef * stepUV + eps;

	const fcPtr = scratch;
	const fnPtr = scratch + 16;
	const rawYuv = scratch + 32;

	let rawPtr = rawYuv;
	for (let iv = 0; iv < GRID; iv++) {
		const v: f32 = (<f32>(iv << 4) - cOff) * cInvRange;
		const rV = rVCoef * v;
		const gV = gVCoef * v;
		for (let iu = 0; iu < GRID; iu++) {
			const u: f32 = (<f32>(iu << 4) - cOff) * cInvRange;
			const gUV = gV + gUCoef * u;
			const bU = bUCoef * u;
			for (let iy = 0; iy < GRID; iy++) {
				const y: f32 = (<f32>(iy << 4) - yOff) * yInvRange;
				const r = y + rV;
				const g = y + gUV;
				const b = y + bU;

				const cr = clamp01(r);
				const cg = clamp01(g);
				const cb = clamp01(b);
				evalHdrCurveScalar(
					cr,
					cg,
					cb,
					tables,
					isHlg,
					yKr,
					yKg,
					yKb,
					m00,
					m01,
					m02,
					m10,
					m11,
					m12,
					m20,
					m21,
					m22,
					fcPtr
				);
				let er = load<f32>(fcPtr, 0);
				let eg = load<f32>(fcPtr, 4);
				let eb = load<f32>(fcPtr, 8);

				const nearShell =
					(r != cr || g != cg || b != cb) &&
					r >= -maxDr &&
					r <= <f32>1.0 + maxDr &&
					g >= -maxDg &&
					g <= <f32>1.0 + maxDg &&
					b >= -maxDb &&
					b <= <f32>1.0 + maxDb;
				if (nearShell) {
					const fcr = er;
					const fcg = eg;
					const fcb = eb;
					if (r != cr) {
						const nr: f32 = cr == <f32>0.0 ? EXTRAP_STEP : <f32>1.0 - EXTRAP_STEP;
						evalHdrCurveScalar(
							nr,
							cg,
							cb,
							tables,
							isHlg,
							yKr,
							yKg,
							yKb,
							m00,
							m01,
							m02,
							m10,
							m11,
							m12,
							m20,
							m21,
							m22,
							fnPtr
						);
						const s: f32 = ((r - cr) / (nr - cr)) * EXTRAP_WEIGHT;
						er += (load<f32>(fnPtr, 0) - fcr) * s;
						eg += (load<f32>(fnPtr, 4) - fcg) * s;
						eb += (load<f32>(fnPtr, 8) - fcb) * s;
					}
					if (g != cg) {
						const ng: f32 = cg == <f32>0.0 ? EXTRAP_STEP : <f32>1.0 - EXTRAP_STEP;
						evalHdrCurveScalar(
							cr,
							ng,
							cb,
							tables,
							isHlg,
							yKr,
							yKg,
							yKb,
							m00,
							m01,
							m02,
							m10,
							m11,
							m12,
							m20,
							m21,
							m22,
							fnPtr
						);
						const s: f32 = ((g - cg) / (ng - cg)) * EXTRAP_WEIGHT;
						er += (load<f32>(fnPtr, 0) - fcr) * s;
						eg += (load<f32>(fnPtr, 4) - fcg) * s;
						eb += (load<f32>(fnPtr, 8) - fcb) * s;
					}
					if (b != cb) {
						const nb: f32 = cb == <f32>0.0 ? EXTRAP_STEP : <f32>1.0 - EXTRAP_STEP;
						evalHdrCurveScalar(
							cr,
							cg,
							nb,
							tables,
							isHlg,
							yKr,
							yKg,
							yKb,
							m00,
							m01,
							m02,
							m10,
							m11,
							m12,
							m20,
							m21,
							m22,
							fnPtr
						);
						const s: f32 = ((b - cb) / (nb - cb)) * EXTRAP_WEIGHT;
						er += (load<f32>(fnPtr, 0) - fcr) * s;
						eg += (load<f32>(fnPtr, 4) - fcg) * s;
						eb += (load<f32>(fnPtr, 8) - fcb) * s;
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

	// 3. Pack 4 UV corners per cell into column-interleaved layout (same as look.as).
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
			const colBase = colsBase + (<usize>((iv << 6) | iu) << COL_SHIFT);

			for (let iy = 0; iy < GRID; iy++) {
				const ro = <usize>(iy * 6);
				const co = colBase + (<usize>iy << 3);

				store<i16>(co, load<i16>(r00 + ro, 0), 0);
				store<i16>(co, load<i16>(r10 + ro, 0), 2);
				store<i16>(co, load<i16>(r01 + ro, 0), 4);
				store<i16>(co, load<i16>(r11 + ro, 0), 6);

				const cu = co + U_COL_OFFSET;
				store<i16>(cu, load<i16>(r00 + ro, 2), 0);
				store<i16>(cu, load<i16>(r10 + ro, 2), 2);
				store<i16>(cu, load<i16>(r01 + ro, 2), 4);
				store<i16>(cu, load<i16>(r11 + ro, 2), 6);

				const cv = co + V_COL_OFFSET;
				store<i16>(cv, load<i16>(r00 + ro, 4), 0);
				store<i16>(cv, load<i16>(r10 + ro, 4), 2);
				store<i16>(cv, load<i16>(r01 + ro, 4), 4);
				store<i16>(cv, load<i16>(r11 + ro, 4), 6);
			}
		}
	}
}

// @ts-ignore: decorator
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

// @ts-ignore: decorator
@noinline
function processRow10Exact(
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
	const roundV = i32x4.splat(8192);
	const minY = i16x8.splat(16);
	const maxY = i16x8.splat(235);
	const minC = i16x8.splat(16);
	const maxC = i16x8.splat(240);

	const halfW2 = halfW & ~1;
	let bx = 0;
	for (; bx < halfW2; bx += 2) {
		const lx = <usize>(bx << 2);
		const cx = <usize>(bx << 1);
		const uPair = load<u32>(su + cx);
		const vPair = load<u32>(sv + cx);
		const r0a = load<u32>(sy0 + lx, 0);
		const r1a = load<u32>(sy1 + lx, 0);

		// First 2x2 block (9-bit: 6-bit cell index + 3-bit weight index)
		let u = <i32>((uPair >> 1) & 511);
		let v = <i32>((vPair >> 1) & 511);
		let y0 = <i32>((r0a >> 1) & 511);
		let y1 = <i32>((r0a >> 17) & 511);
		let y2 = <i32>((r1a >> 1) & 511);
		let y3 = <i32>((r1a >> 17) & 511);
		let wBase = lut + (<usize>(((v & 7) << 3) | (u & 7)) << 7);
		let col = colsBase + (<usize>(((v >> 3) << 6) | (u >> 3)) << COL_SHIFT);

		const d0a = i32x4.dot_i16x8_s(
			v128.load(col + (<usize>(y0 & ~7))),
			v128.load(wBase + (<usize>(y0 & 7) << 4))
		);
		const d1a = i32x4.dot_i16x8_s(
			v128.load(col + (<usize>(y1 & ~7))),
			v128.load(wBase + (<usize>(y1 & 7) << 4))
		);
		const d2a = i32x4.dot_i16x8_s(
			v128.load(col + (<usize>(y2 & ~7))),
			v128.load(wBase + (<usize>(y2 & 7) << 4))
		);
		const d3a = i32x4.dot_i16x8_s(
			v128.load(col + (<usize>(y3 & ~7))),
			v128.load(wBase + (<usize>(y3 & 7) << 4))
		);
		const outY0 = i32x4.shr_s(i32x4.add(sum4(d0a, d1a, d2a, d3a), roundV), 14);

		let yAvg = (y0 + y1 + y2 + y3 + 2) >> 2;
		let cBase = col + (<usize>(yAvg & ~7));
		let wA = v128.load(wBase + (<usize>(yAvg & 7) << 4));
		const du0 = i32x4.dot_i16x8_s(v128.load(cBase, U_COL_OFFSET), wA);
		const dv0 = i32x4.dot_i16x8_s(v128.load(cBase, V_COL_OFFSET), wA);

		// Second 2x2 block
		const r0b = load<u32>(sy0 + lx, 4);
		const r1b = load<u32>(sy1 + lx, 4);
		u = <i32>((uPair >> 17) & 511);
		v = <i32>((vPair >> 17) & 511);
		y0 = <i32>((r0b >> 1) & 511);
		y1 = <i32>((r0b >> 17) & 511);
		y2 = <i32>((r1b >> 1) & 511);
		y3 = <i32>((r1b >> 17) & 511);
		wBase = lut + (<usize>(((v & 7) << 3) | (u & 7)) << 7);
		col = colsBase + (<usize>(((v >> 3) << 6) | (u >> 3)) << COL_SHIFT);

		const d0b = i32x4.dot_i16x8_s(
			v128.load(col + (<usize>(y0 & ~7))),
			v128.load(wBase + (<usize>(y0 & 7) << 4))
		);
		const d1b = i32x4.dot_i16x8_s(
			v128.load(col + (<usize>(y1 & ~7))),
			v128.load(wBase + (<usize>(y1 & 7) << 4))
		);
		const d2b = i32x4.dot_i16x8_s(
			v128.load(col + (<usize>(y2 & ~7))),
			v128.load(wBase + (<usize>(y2 & 7) << 4))
		);
		const d3b = i32x4.dot_i16x8_s(
			v128.load(col + (<usize>(y3 & ~7))),
			v128.load(wBase + (<usize>(y3 & 7) << 4))
		);
		const outY1 = i32x4.shr_s(i32x4.add(sum4(d0b, d1b, d2b, d3b), roundV), 14);

		yAvg = (y0 + y1 + y2 + y3 + 2) >> 2;
		cBase = col + (<usize>(yAvg & ~7));
		wA = v128.load(wBase + (<usize>(yAvg & 7) << 4));
		const du1 = i32x4.dot_i16x8_s(v128.load(cBase, U_COL_OFFSET), wA);
		const dv1 = i32x4.dot_i16x8_s(v128.load(cBase, V_COL_OFFSET), wA);

		const y01 = i16x8.min_s(i16x8.max_s(i16x8.narrow_i32x4_s(outY0, outY1), minY), maxY);
		const uv = i32x4.shr_s(i32x4.add(sum4(du0, du1, dv0, dv1), roundV), 14);
		const uv16 = i16x8.min_s(i16x8.max_s(i16x8.narrow_i32x4_s(uv, uv), minC), maxC);
		const packed = i8x16.narrow_i16x8_u(y01, uv16);
		const rows = v128.shuffle<i16>(packed, packed, 0, 2, 1, 3, 4, 5, 0, 0);
		const dx = <usize>(bx << 1);
		store<u32>(dy0 + dx, i32x4.extract_lane(rows, 0));
		store<u32>(dy1 + dx, i32x4.extract_lane(rows, 1));
		store<u16>(du + <usize>bx, <u16>i16x8.extract_lane_u(rows, 4));
		store<u16>(dv + <usize>bx, <u16>i16x8.extract_lane_u(rows, 5));
	}

	if (bx < halfW) {
		const lx = <usize>(bx << 2);
		const cx = <usize>(bx << 1);
		const u = (<i32>load<u16>(su + cx, 0) >> 1) & 511;
		const v = (<i32>load<u16>(sv + cx, 0) >> 1) & 511;
		const y0 = (<i32>load<u16>(sy0 + lx, 0) >> 1) & 511;
		const y1 = (<i32>load<u16>(sy0 + lx, 2) >> 1) & 511;
		const y2 = (<i32>load<u16>(sy1 + lx, 0) >> 1) & 511;
		const y3 = (<i32>load<u16>(sy1 + lx, 2) >> 1) & 511;
		const wBase = lut + (<usize>(((v & 7) << 3) | (u & 7)) << 7);
		const col = colsBase + (<usize>(((v >> 3) << 6) | (u >> 3)) << COL_SHIFT);

		const d0 = i32x4.dot_i16x8_s(
			v128.load(col + (<usize>(y0 & ~7))),
			v128.load(wBase + (<usize>(y0 & 7) << 4))
		);
		const d1 = i32x4.dot_i16x8_s(
			v128.load(col + (<usize>(y1 & ~7))),
			v128.load(wBase + (<usize>(y1 & 7) << 4))
		);
		const d2 = i32x4.dot_i16x8_s(
			v128.load(col + (<usize>(y2 & ~7))),
			v128.load(wBase + (<usize>(y2 & 7) << 4))
		);
		const d3 = i32x4.dot_i16x8_s(
			v128.load(col + (<usize>(y3 & ~7))),
			v128.load(wBase + (<usize>(y3 & 7) << 4))
		);
		const outY = i32x4.shr_s(i32x4.add(sum4(d0, d1, d2, d3), roundV), 14);

		const yAvg = (y0 + y1 + y2 + y3 + 2) >> 2;
		const cBase = col + (<usize>(yAvg & ~7));
		const wA = v128.load(wBase + (<usize>(yAvg & 7) << 4));
		const du0 = i32x4.dot_i16x8_s(v128.load(cBase, U_COL_OFFSET), wA);
		const dv0 = i32x4.dot_i16x8_s(v128.load(cBase, V_COL_OFFSET), wA);
		const uv = i32x4.shr_s(i32x4.add(sum4(du0, dv0, du0, dv0), roundV), 14);

		const y16 = i16x8.min_s(i16x8.max_s(i16x8.narrow_i32x4_s(outY, outY), minY), maxY);
		const c16 = i16x8.min_s(i16x8.max_s(i16x8.narrow_i32x4_s(uv, uv), minC), maxC);
		const packed = i8x16.narrow_i16x8_u(y16, c16);
		const dx = <usize>(bx << 1);
		store<u16>(dy0 + dx, <u16>i16x8.extract_lane_u(packed, 0));
		store<u16>(dy1 + dx, <u16>i16x8.extract_lane_u(packed, 1));
		store<u8>(du + <usize>bx, <u8>i8x16.extract_lane_u(packed, 8));
		store<u8>(dv + <usize>bx, <u8>i8x16.extract_lane_u(packed, 9));
	}
}

// @ts-ignore: decorator
@noinline
function processRow10Shifted(
	lut: usize,
	sy0: usize,
	sy1: usize,
	su: usize,
	sv: usize,
	dy0: usize,
	dy1: usize,
	du: usize,
	dv: usize,
	halfW: i32,
	shiftDown: i32
): void {
	const colsBase = lut + WEIGHTS_BYTES;
	const roundV = i32x4.splat(8192);
	const minY = i16x8.splat(16);
	const maxY = i16x8.splat(235);
	const minC = i16x8.splat(16);
	const maxC = i16x8.splat(240);
	const s = shiftDown + 1;

	for (let bx = 0; bx < halfW; bx++) {
		const lx = <usize>(bx << 2);
		const cx = <usize>(bx << 1);
		const u = (<i32>load<u16>(su + cx, 0) >> s) & 511;
		const v = (<i32>load<u16>(sv + cx, 0) >> s) & 511;
		const y0 = (<i32>load<u16>(sy0 + lx, 0) >> s) & 511;
		const y1 = (<i32>load<u16>(sy0 + lx, 2) >> s) & 511;
		const y2 = (<i32>load<u16>(sy1 + lx, 0) >> s) & 511;
		const y3 = (<i32>load<u16>(sy1 + lx, 2) >> s) & 511;
		const wBase = lut + (<usize>(((v & 7) << 3) | (u & 7)) << 7);
		const col = colsBase + (<usize>(((v >> 3) << 6) | (u >> 3)) << COL_SHIFT);

		const d0 = i32x4.dot_i16x8_s(
			v128.load(col + (<usize>(y0 & ~7))),
			v128.load(wBase + (<usize>(y0 & 7) << 4))
		);
		const d1 = i32x4.dot_i16x8_s(
			v128.load(col + (<usize>(y1 & ~7))),
			v128.load(wBase + (<usize>(y1 & 7) << 4))
		);
		const d2 = i32x4.dot_i16x8_s(
			v128.load(col + (<usize>(y2 & ~7))),
			v128.load(wBase + (<usize>(y2 & 7) << 4))
		);
		const d3 = i32x4.dot_i16x8_s(
			v128.load(col + (<usize>(y3 & ~7))),
			v128.load(wBase + (<usize>(y3 & 7) << 4))
		);
		const outY = i32x4.shr_s(i32x4.add(sum4(d0, d1, d2, d3), roundV), 14);

		const yAvg = (y0 + y1 + y2 + y3 + 2) >> 2;
		const cBase = col + (<usize>(yAvg & ~7));
		const wA = v128.load(wBase + (<usize>(yAvg & 7) << 4));
		const du0 = i32x4.dot_i16x8_s(v128.load(cBase, U_COL_OFFSET), wA);
		const dv0 = i32x4.dot_i16x8_s(v128.load(cBase, V_COL_OFFSET), wA);
		const uv = i32x4.shr_s(i32x4.add(sum4(du0, dv0, du0, dv0), roundV), 14);

		const y16 = i16x8.min_s(i16x8.max_s(i16x8.narrow_i32x4_s(outY, outY), minY), maxY);
		const c16 = i16x8.min_s(i16x8.max_s(i16x8.narrow_i32x4_s(uv, uv), minC), maxC);
		const packed = i8x16.narrow_i16x8_u(y16, c16);
		const dx = <usize>(bx << 1);
		store<u16>(dy0 + dx, <u16>i16x8.extract_lane_u(packed, 0));
		store<u16>(dy1 + dx, <u16>i16x8.extract_lane_u(packed, 1));
		store<u8>(du + <usize>bx, <u8>i8x16.extract_lane_u(packed, 8));
		store<u8>(dv + <usize>bx, <u8>i8x16.extract_lane_u(packed, 9));
	}
}

/**
 * Apply the pre-baked 65x65x65 HDR 3D table at `lut` to 10-bit or 12-bit 4:2:0
 * planes (`shiftDown = 0` for 10-bit, `2` for 12-bit), writing limited-range
 * BT.709 8-bit I420 directly.
 */
export function applyHdrLook10(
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
	width: i32,
	height: i32,
	shiftDown: i32
): void {
	const halfW = width >> 1;
	const halfH = height >> 1;
	for (let by = 0; by < halfH; by++) {
		const sy0 = srcY + <usize>(by << 1) * <usize>srcYStride;
		const dy0 = dstY + <usize>(by << 1) * <usize>dstYStride;
		const su = srcU + <usize>by * <usize>srcUvStride;
		const sv = srcV + <usize>by * <usize>srcUvStride;
		const du = dstU + <usize>by * <usize>dstUvStride;
		const dv = dstV + <usize>by * <usize>dstUvStride;
		if (shiftDown == 0) {
			processRow10Exact(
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
		} else {
			processRow10Shifted(
				lut,
				sy0,
				sy0 + <usize>srcYStride,
				su,
				sv,
				dy0,
				dy0 + <usize>dstYStride,
				du,
				dv,
				halfW,
				shiftDown
			);
		}
	}
}

/**
 * Apply the pre-baked 65x65x65 HDR 3D table at `lut` to 8-bit I420 planes
 * (left-shifted by 2 into 10-bit coordinates), writing limited-range BT.709 I420.
 */
export function applyHdrLook8(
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
	width: i32,
	height: i32
): void {
	const colsBase = lut + WEIGHTS_BYTES;
	const roundV = i32x4.splat(8192);
	const minY = i16x8.splat(16);
	const maxY = i16x8.splat(235);
	const minC = i16x8.splat(16);
	const maxC = i16x8.splat(240);
	const halfW = width >> 1;
	const halfH = height >> 1;

	for (let by = 0; by < halfH; by++) {
		const sy0 = srcY + <usize>(by << 1) * <usize>srcYStride;
		const sy1 = sy0 + <usize>srcYStride;
		const su = srcU + <usize>by * <usize>srcUvStride;
		const sv = srcV + <usize>by * <usize>srcUvStride;
		const dy0 = dstY + <usize>(by << 1) * <usize>dstYStride;
		const dy1 = dy0 + <usize>dstYStride;
		const du = dstU + <usize>by * <usize>dstUvStride;
		const dv = dstV + <usize>by * <usize>dstUvStride;

		for (let bx = 0; bx < halfW; bx++) {
			const lx = <usize>(bx << 1);
			const u = <i32>load<u8>(su + <usize>bx) << 1;
			const v = <i32>load<u8>(sv + <usize>bx) << 1;
			const y0 = <i32>load<u8>(sy0 + lx, 0) << 1;
			const y1 = <i32>load<u8>(sy0 + lx, 1) << 1;
			const y2 = <i32>load<u8>(sy1 + lx, 0) << 1;
			const y3 = <i32>load<u8>(sy1 + lx, 1) << 1;
			const wBase = lut + (<usize>(((v & 7) << 3) | (u & 7)) << 7);
			const col = colsBase + (<usize>(((v >> 3) << 6) | (u >> 3)) << COL_SHIFT);

			const d0 = i32x4.dot_i16x8_s(
				v128.load(col + (<usize>(y0 & ~7))),
				v128.load(wBase + (<usize>(y0 & 7) << 4))
			);
			const d1 = i32x4.dot_i16x8_s(
				v128.load(col + (<usize>(y1 & ~7))),
				v128.load(wBase + (<usize>(y1 & 7) << 4))
			);
			const d2 = i32x4.dot_i16x8_s(
				v128.load(col + (<usize>(y2 & ~7))),
				v128.load(wBase + (<usize>(y2 & 7) << 4))
			);
			const d3 = i32x4.dot_i16x8_s(
				v128.load(col + (<usize>(y3 & ~7))),
				v128.load(wBase + (<usize>(y3 & 7) << 4))
			);
			const outY = i32x4.shr_s(i32x4.add(sum4(d0, d1, d2, d3), roundV), 14);

			const yAvg = (y0 + y1 + y2 + y3 + 2) >> 2;
			const cBase = col + (<usize>(yAvg & ~7));
			const wA = v128.load(wBase + (<usize>(yAvg & 7) << 4));
			const du0 = i32x4.dot_i16x8_s(v128.load(cBase, U_COL_OFFSET), wA);
			const dv0 = i32x4.dot_i16x8_s(v128.load(cBase, V_COL_OFFSET), wA);
			const uv = i32x4.shr_s(i32x4.add(sum4(du0, dv0, du0, dv0), roundV), 14);

			const y16 = i16x8.min_s(i16x8.max_s(i16x8.narrow_i32x4_s(outY, outY), minY), maxY);
			const c16 = i16x8.min_s(i16x8.max_s(i16x8.narrow_i32x4_s(uv, uv), minC), maxC);
			const packed = i8x16.narrow_i16x8_u(y16, c16);
			store<u16>(dy0 + lx, <u16>i16x8.extract_lane_u(packed, 0));
			store<u16>(dy1 + lx, <u16>i16x8.extract_lane_u(packed, 1));
			store<u8>(du + <usize>bx, <u8>i8x16.extract_lane_u(packed, 8));
			store<u8>(dv + <usize>bx, <u8>i8x16.extract_lane_u(packed, 9));
		}
	}
}

/** Convert limited-range BT.709 I420 planes to opaque sRGB RGBA bytes (even dimensions). */
export function bt709I420ToRgba(
	srcY: usize,
	srcU: usize,
	srcV: usize,
	srcYStride: i32,
	srcUvStride: i32,
	dstRgba: usize,
	width: i32,
	height: i32
): void {
	// Fixed-point 14-bit BT.709 limited-range YUV -> RGB:
	//   Y' = (Y - 16) * (255 / 219) = (Y - 16) * 19077 >> 14
	//   R  = Y' + (V - 128) * 29377 >> 14
	//   G  = Y' - (U - 128) * 3495 - (V - 128) * 8735 >> 14
	//   B  = Y' + (U - 128) * 34617 >> 14
	const halfW = width >> 1;
	const halfH = height >> 1;
	for (let by = 0; by < halfH; by++) {
		const yRow0 = srcY + <usize>(by << 1) * <usize>srcYStride;
		const yRow1 = yRow0 + <usize>srcYStride;
		const uRow = srcU + <usize>by * <usize>srcUvStride;
		const vRow = srcV + <usize>by * <usize>srcUvStride;
		const dRow0 = dstRgba + <usize>((by << 1) * width) * 4;
		const dRow1 = dRow0 + <usize>(width * 4);
		for (let bx = 0; bx < halfW; bx++) {
			const u = <i32>load<u8>(uRow + <usize>bx) - 128;
			const v = <i32>load<u8>(vRow + <usize>bx) - 128;
			const rAdd = 29377 * v + 8192;
			const gAdd = -3495 * u - 8735 * v + 8192;
			const bAdd = 34617 * u + 8192;
			const lx = <usize>(bx << 1);
			const dx = <usize>(bx << 3);

			for (let r = 0; r < 2; r++) {
				const yr = r == 0 ? yRow0 : yRow1;
				const dr = r == 0 ? dRow0 : dRow1;
				for (let c = 0; c < 2; c++) {
					const y = (<i32>load<u8>(yr + lx + <usize>c) - 16) * 19077;
					let rr = (y + rAdd) >> 14;
					let gg = (y + gAdd) >> 14;
					let bb = (y + bAdd) >> 14;
					rr = rr < 0 ? 0 : rr > 255 ? 255 : rr;
					gg = gg < 0 ? 0 : gg > 255 ? 255 : gg;
					bb = bb < 0 ? 0 : bb > 255 ? 255 : bb;
					store<u32>(dr + dx + <usize>(c << 2), <u32>(0xff000000 | (bb << 16) | (gg << 8) | rr));
				}
			}
		}
	}
}
