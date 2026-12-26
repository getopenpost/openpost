/**
 * WebAssembly SIMD kernels for live RGBA colour tables, separable tent blur and shadow blur.
 *
 * No static data segments: all lookup tables and scratch buffers live in caller-owned
 * WebAssembly.Memory passed through addresses.
 */

@inline
function loadU16x4AsI32x4(addr: usize): v128 {
	return i32x4.extend_low_i16x8_u(v128.load64_zero(addr));
}

@inline
function storeI32x4AsU16x4(addr: usize, vec: v128): void {
	v128.store64_lane(addr, i16x8.narrow_i32x4_u(vec, vec), 0);
}

/**
 * Apply three 256-entry channel tables packed as 256 RGBA bytes `[r, g, b, _]` to RGBA8 pixels
 * in place, preserving alpha.
 */
export function applyRgbaLut1d(rgba: usize, pixelCount: i32, lut: usize): void {
	const end = rgba + ((pixelCount as usize) << 2);
	let at = rgba;
	while (at < end) {
		const px = load<u32>(at);
		const r = load<u8>(lut + (((px & 255) as usize) << 2)) as u32;
		const g = load<u8>(lut + ((((px >> 8) & 255) as usize) << 2), 1) as u32;
		const b = load<u8>(lut + ((((px >> 16) & 255) as usize) << 2), 2) as u32;
		store<u32>(at, (px & 0xff000000) | (b << 16) | (g << 8) | r);
		at += 4;
	}
}

/**
 * Apply a uniform `size^3` RGBA8 3D colour cube (R fastest, G middle, B slowest) to RGBA8 pixels
 * in place using SIMD trilinear interpolation, preserving alpha.
 *
 * `coords` holds 256 pairs of `(u8 idx, u8 frac16)` with `idx in [0, size - 2]` and
 * `frac16 in [0, 16]` so endpoints 0 and 255 hit the outer cube knots exactly.
 */
export function applyRgbaLut3d(
	rgba: usize,
	pixelCount: i32,
	cube: usize,
	size: i32,
	coords: usize
): void {
	const strideG = (size as usize) << 2;
	const strideB = ((size * size) as usize) << 2;
	const round2 = i16x8.splat(2);
	const round8 = i16x8.splat(8);
	const round32 = i16x8.splat(32);
	const end = rgba + ((pixelCount as usize) << 2);
	let at = rgba;

	while (at < end) {
		const px = load<u32>(at);
		const cr = load<u16>(coords + (((px & 255) as usize) << 1)) as i32;
		const cg = load<u16>(coords + ((((px >> 8) & 255) as usize) << 1)) as i32;
		const cb = load<u16>(coords + ((((px >> 16) & 255) as usize) << 1)) as i32;

		const r0 = cr & 255;
		const fr = cr >> 8;
		const g0 = cg & 255;
		const fg = cg >> 8;
		const b0 = cb & 255;
		const fb = cb >> 8;

		const base = cube + (b0 as usize) * strideB + (g0 as usize) * strideG + ((r0 as usize) << 2);
		const c00 = i16x8.extend_low_i8x16_u(v128.load64_zero(base));
		const c01 = i16x8.extend_low_i8x16_u(v128.load64_zero(base + strideG));
		const c10 = i16x8.extend_low_i8x16_u(v128.load64_zero(base + strideB));
		const c11 = i16x8.extend_low_i8x16_u(v128.load64_zero(base + strideB + strideG));

		const fbv = i16x8.splat(fb as i16);
		const m0 = i16x8.shr_s(
			i16x8.add(i16x8.add(i16x8.shl(c00, 4), i16x8.mul(i16x8.sub(c10, c00), fbv)), round2),
			2
		);
		const m1 = i16x8.shr_s(
			i16x8.add(i16x8.add(i16x8.shl(c01, 4), i16x8.mul(i16x8.sub(c11, c01), fbv)), round2),
			2
		);

		const fgv = i16x8.splat(fg as i16);
		const gVec = i16x8.shr_s(
			i16x8.add(i16x8.add(i16x8.shl(m0, 4), i16x8.mul(i16x8.sub(m1, m0), fgv)), round8),
			4
		);

		const gHi = v128.shuffle<i16>(gVec, gVec, 4, 5, 6, 7, 4, 5, 6, 7);
		const frv = i16x8.splat(fr as i16);
		const out16 = i16x8.shr_s(
			i16x8.add(i16x8.add(i16x8.shl(gVec, 4), i16x8.mul(i16x8.sub(gHi, gVec), frv)), round32),
			6
		);

		const out8 = i8x16.narrow_i16x8_u(out16, out16);
		const rgb = i32x4.extract_lane(out8, 0) as u32;
		store<u32>(at, (px & 0xff000000) | (rgb & 0x00ffffff));
		at += 4;
	}
}

@noinline
function boxPassRgbaH(
	src: usize,
	dst: usize,
	width: i32,
	height: i32,
	m: i32,
	alpha: f32,
	invW: f32
): void {
	const rowBytes = (width as usize) << 3;
	const lastX = width - 1;
	const m1 = m + 1;
	const m1Vec = i32x4.splat(m1);
	const alphaVec = f32x4.splat(alpha);
	const invWVec = f32x4.splat(invW);
	const innerStart = m1;
	const innerEnd = width - m1;

	for (let y = 0; y < height; y++) {
		const srcRow = src + (y as usize) * rowBytes;
		const dstRow = dst + (y as usize) * rowBytes;
		const firstPx = loadU16x4AsI32x4(srcRow);
		const lastPx = loadU16x4AsI32x4(srcRow + ((lastX as usize) << 3));

		let sum = i32x4.mul(firstPx, m1Vec);
		for (let k = 1; k <= m; k++) {
			const idx = k < lastX ? k : lastX;
			sum = i32x4.add(sum, loadU16x4AsI32x4(srcRow + ((idx as usize) << 3)));
		}

		if (innerStart < innerEnd) {
			let x = 0;
			for (; x < innerStart; x++) {
				const wingR = loadU16x4AsI32x4(srcRow + (((x + m1) as usize) << 3));
				const wings = i32x4.add(firstPx, wingR);
				const out = i32x4.trunc_sat_f32x4_u(
					f32x4.nearest(
						f32x4.mul(
							f32x4.add(f32x4.convert_i32x4_s(sum), f32x4.mul(f32x4.convert_i32x4_s(wings), alphaVec)),
							invWVec
						)
					)
				);
				storeI32x4AsU16x4(dstRow + ((x as usize) << 3), out);
				const rem = x >= m ? loadU16x4AsI32x4(srcRow + (((x - m) as usize) << 3)) : firstPx;
				sum = i32x4.sub(i32x4.add(sum, wingR), rem);
			}
			for (; x < innerEnd; x++) {
				const wingL = loadU16x4AsI32x4(srcRow + (((x - m1) as usize) << 3));
				const wingR = loadU16x4AsI32x4(srcRow + (((x + m1) as usize) << 3));
				const wings = i32x4.add(wingL, wingR);
				const out = i32x4.trunc_sat_f32x4_u(
					f32x4.nearest(
						f32x4.mul(
							f32x4.add(f32x4.convert_i32x4_s(sum), f32x4.mul(f32x4.convert_i32x4_s(wings), alphaVec)),
							invWVec
						)
					)
				);
				storeI32x4AsU16x4(dstRow + ((x as usize) << 3), out);
				const rem = loadU16x4AsI32x4(srcRow + (((x - m) as usize) << 3));
				sum = i32x4.sub(i32x4.add(sum, wingR), rem);
			}
			for (; x < width; x++) {
				const wingL = loadU16x4AsI32x4(srcRow + (((x - m1) as usize) << 3));
				const wings = i32x4.add(wingL, lastPx);
				const out = i32x4.trunc_sat_f32x4_u(
					f32x4.nearest(
						f32x4.mul(
							f32x4.add(f32x4.convert_i32x4_s(sum), f32x4.mul(f32x4.convert_i32x4_s(wings), alphaVec)),
							invWVec
						)
					)
				);
				storeI32x4AsU16x4(dstRow + ((x as usize) << 3), out);
				const rem = loadU16x4AsI32x4(srcRow + (((x - m) as usize) << 3));
				sum = i32x4.sub(i32x4.add(sum, lastPx), rem);
			}
		} else {
			for (let x = 0; x < width; x++) {
				const lIdx = x - m1 > 0 ? x - m1 : 0;
				const rIdx = x + m1 < lastX ? x + m1 : lastX;
				const remIdx = x - m > 0 ? x - m : 0;
				const wingL = loadU16x4AsI32x4(srcRow + ((lIdx as usize) << 3));
				const wingR = loadU16x4AsI32x4(srcRow + ((rIdx as usize) << 3));
				const wings = i32x4.add(wingL, wingR);
				const out = i32x4.trunc_sat_f32x4_u(
					f32x4.nearest(
						f32x4.mul(
							f32x4.add(f32x4.convert_i32x4_s(sum), f32x4.mul(f32x4.convert_i32x4_s(wings), alphaVec)),
							invWVec
						)
					)
				);
				storeI32x4AsU16x4(dstRow + ((x as usize) << 3), out);
				const rem = loadU16x4AsI32x4(srcRow + ((remIdx as usize) << 3));
				sum = i32x4.sub(i32x4.add(sum, wingR), rem);
			}
		}
	}
}

@noinline
function boxPassRgbaV(
	src: usize,
	dst: usize,
	width: i32,
	height: i32,
	m: i32,
	alpha: f32,
	invW: f32,
	colSums: usize
): void {
	const rowBytes = (width as usize) << 3;
	const lastY = height - 1;
	const m1 = m + 1;
	const m1Vec = i32x4.splat(m1);
	const alphaVec = f32x4.splat(alpha);
	const invWVec = f32x4.splat(invW);

	for (let x = 0; x < width; x++) {
		const px = loadU16x4AsI32x4(src + ((x as usize) << 3));
		v128.store(colSums + ((x as usize) << 4), i32x4.mul(px, m1Vec));
	}
	for (let k = 1; k <= m; k++) {
		const row = src + ((k < lastY ? k : lastY) as usize) * rowBytes;
		for (let x = 0; x < width; x++) {
			const sumAddr = colSums + ((x as usize) << 4);
			v128.store(sumAddr, i32x4.add(v128.load(sumAddr), loadU16x4AsI32x4(row + ((x as usize) << 3))));
		}
	}

	for (let y = 0; y < height; y++) {
		const dstRow = dst + (y as usize) * rowBytes;
		const wingLY = y - m1 > 0 ? y - m1 : 0;
		const wingRY = y + m1 < lastY ? y + m1 : lastY;
		const remY = y - m > 0 ? y - m : 0;
		const wingLRow = src + (wingLY as usize) * rowBytes;
		const wingRRow = src + (wingRY as usize) * rowBytes;
		const remRow = src + (remY as usize) * rowBytes;

		for (let x = 0; x < width; x++) {
			const xOff = (x as usize) << 3;
			const sumAddr = colSums + ((x as usize) << 4);
			const sum = v128.load(sumAddr);
			const wingL = loadU16x4AsI32x4(wingLRow + xOff);
			const wingR = loadU16x4AsI32x4(wingRRow + xOff);
			const wings = i32x4.add(wingL, wingR);
			const out = i32x4.trunc_sat_f32x4_u(
				f32x4.nearest(
					f32x4.mul(
						f32x4.add(f32x4.convert_i32x4_s(sum), f32x4.mul(f32x4.convert_i32x4_s(wings), alphaVec)),
						invWVec
					)
				)
			);
			storeI32x4AsU16x4(dstRow + xOff, out);
			const rem = loadU16x4AsI32x4(remRow + xOff);
			v128.store(sumAddr, i32x4.sub(i32x4.add(sum, wingR), rem));
		}
	}
}

@inline
function loadU8x4AsI32x4(addr: usize): v128 {
	return i32x4.extend_low_i16x8_u(i16x8.extend_low_i8x16_u(v128.load32_zero(addr)));
}

@inline
function storeI32x4AsU8x4(addr: usize, vec: v128): void {
	const w16 = i16x8.narrow_i32x4_u(vec, vec);
	const w8 = i8x16.narrow_i16x8_u(w16, w16);
	store<u32>(addr, i32x4.extract_lane(w8, 0) as u32);
}

@inline
function isOpaqueRgba(src: usize, count: i32): bool {
	const alphaMask = i32x4.splat(0xff000000);
	let i = 0;
	for (; i + 4 <= count; i += 4) {
		const px = v128.load(src + ((i as usize) << 2));
		if (!i32x4.all_true(i32x4.eq(v128.and(px, alphaMask), alphaMask))) return false;
	}
	for (; i < count; i++) {
		if (load<u8>(src + ((i as usize) << 2), 3) != 255) return false;
	}
	return true;
}

@noinline
function boxPassU8x4H(
	src: usize,
	dst: usize,
	width: i32,
	height: i32,
	m: i32,
	wSum: i32,
	wWing: i32
): void {
	const rowBytes = (width as usize) << 2;
	const lastX = width - 1;
	const m1 = m + 1;
	const m1Vec = i32x4.splat(m1);
	const wSumVec = i32x4.splat(wSum);
	const wWingVec = i32x4.splat(wWing);
	const half16 = i32x4.splat(32768);
	const innerStart = m1;
	const innerEnd = width - m1;

	for (let y = 0; y < height; y++) {
		const srcRow = src + (y as usize) * rowBytes;
		const dstRow = dst + (y as usize) * rowBytes;
		const firstPx = loadU8x4AsI32x4(srcRow);
		const lastPx = loadU8x4AsI32x4(srcRow + ((lastX as usize) << 2));

		let sum = i32x4.mul(firstPx, m1Vec);
		for (let k = 1; k <= m; k++) {
			const idx = k < lastX ? k : lastX;
			sum = i32x4.add(sum, loadU8x4AsI32x4(srcRow + ((idx as usize) << 2)));
		}

		if (innerStart < innerEnd) {
			let x = 0;
			for (; x < innerStart; x++) {
				const wingR = loadU8x4AsI32x4(srcRow + (((x + m1) as usize) << 2));
				const out = i32x4.shr_u(
					i32x4.add(
						i32x4.add(i32x4.mul(sum, wSumVec), i32x4.mul(i32x4.add(firstPx, wingR), wWingVec)),
						half16
					),
					16
				);
				storeI32x4AsU8x4(dstRow + ((x as usize) << 2), out);
				const rem = x >= m ? loadU8x4AsI32x4(srcRow + (((x - m) as usize) << 2)) : firstPx;
				sum = i32x4.sub(i32x4.add(sum, wingR), rem);
			}
			for (; x < innerEnd; x++) {
				const wingL = loadU8x4AsI32x4(srcRow + (((x - m1) as usize) << 2));
				const wingR = loadU8x4AsI32x4(srcRow + (((x + m1) as usize) << 2));
				const out = i32x4.shr_u(
					i32x4.add(
						i32x4.add(i32x4.mul(sum, wSumVec), i32x4.mul(i32x4.add(wingL, wingR), wWingVec)),
						half16
					),
					16
				);
				storeI32x4AsU8x4(dstRow + ((x as usize) << 2), out);
				const rem = loadU8x4AsI32x4(srcRow + (((x - m) as usize) << 2));
				sum = i32x4.sub(i32x4.add(sum, wingR), rem);
			}
			for (; x < width; x++) {
				const wingL = loadU8x4AsI32x4(srcRow + (((x - m1) as usize) << 2));
				const out = i32x4.shr_u(
					i32x4.add(
						i32x4.add(i32x4.mul(sum, wSumVec), i32x4.mul(i32x4.add(wingL, lastPx), wWingVec)),
						half16
					),
					16
				);
				storeI32x4AsU8x4(dstRow + ((x as usize) << 2), out);
				const rem = loadU8x4AsI32x4(srcRow + (((x - m) as usize) << 2));
				sum = i32x4.sub(i32x4.add(sum, lastPx), rem);
			}
		} else {
			for (let x = 0; x < width; x++) {
				const lIdx = x - m1 > 0 ? x - m1 : 0;
				const rIdx = x + m1 < lastX ? x + m1 : lastX;
				const remIdx = x - m > 0 ? x - m : 0;
				const wingL = loadU8x4AsI32x4(srcRow + ((lIdx as usize) << 2));
				const wingR = loadU8x4AsI32x4(srcRow + ((rIdx as usize) << 2));
				const out = i32x4.shr_u(
					i32x4.add(
						i32x4.add(i32x4.mul(sum, wSumVec), i32x4.mul(i32x4.add(wingL, wingR), wWingVec)),
						half16
					),
					16
				);
				storeI32x4AsU8x4(dstRow + ((x as usize) << 2), out);
				const rem = loadU8x4AsI32x4(srcRow + ((remIdx as usize) << 2));
				sum = i32x4.sub(i32x4.add(sum, wingR), rem);
			}
		}
	}
}

@noinline
function boxPassU8x4V(
	src: usize,
	dst: usize,
	width: i32,
	height: i32,
	m: i32,
	wSum: i32,
	wWing: i32,
	colSums: usize
): void {
	const rowBytes = (width as usize) << 2;
	const lastY = height - 1;
	const m1 = m + 1;
	const m1Vec = i32x4.splat(m1);
	const wSumVec = i32x4.splat(wSum);
	const wWingVec = i32x4.splat(wWing);
	const half16 = i32x4.splat(32768);

	for (let x = 0; x < width; x++) {
		const px = loadU8x4AsI32x4(src + ((x as usize) << 2));
		v128.store(colSums + ((x as usize) << 4), i32x4.mul(px, m1Vec));
	}
	for (let k = 1; k <= m; k++) {
		const row = src + ((k < lastY ? k : lastY) as usize) * rowBytes;
		for (let x = 0; x < width; x++) {
			const sumAddr = colSums + ((x as usize) << 4);
			v128.store(sumAddr, i32x4.add(v128.load(sumAddr), loadU8x4AsI32x4(row + ((x as usize) << 2))));
		}
	}

	for (let y = 0; y < height; y++) {
		const dstRow = dst + (y as usize) * rowBytes;
		const wingLY = y - m1 > 0 ? y - m1 : 0;
		const wingRY = y + m1 < lastY ? y + m1 : lastY;
		const remY = y - m > 0 ? y - m : 0;
		const wingLRow = src + (wingLY as usize) * rowBytes;
		const wingRRow = src + (wingRY as usize) * rowBytes;
		const remRow = src + (remY as usize) * rowBytes;

		for (let x = 0; x < width; x++) {
			const xOff = (x as usize) << 2;
			const sumAddr = colSums + ((x as usize) << 4);
			const sum = v128.load(sumAddr);
			const wingL = loadU8x4AsI32x4(wingLRow + xOff);
			const wingR = loadU8x4AsI32x4(wingRRow + xOff);
			const out = i32x4.shr_u(
				i32x4.add(
					i32x4.add(i32x4.mul(sum, wSumVec), i32x4.mul(i32x4.add(wingL, wingR), wWingVec)),
					half16
				),
				16
			);
			storeI32x4AsU8x4(dstRow + xOff, out);
			const rem = loadU8x4AsI32x4(remRow + xOff);
			v128.store(sumAddr, i32x4.sub(i32x4.add(sum, wingR), rem));
		}
	}
}

/**
 * Separable premultiplied-alpha tent blur matching Fabric's Blur filter (`radius = blur * 0.12 * min(w, h)`).
 * Implemented as 2 passes of a continuous-width fractional box filter (exact triangle kernel).
 *
 * `scratch` needs `width * height * 16 + width * 16 + 64` bytes. Safe in place (`src == dst`).
 */
export function blurRgba(
	src: usize,
	dst: usize,
	width: i32,
	height: i32,
	radius: f32,
	scratch: usize
): void {
	const count = width * height;
	if (count <= 0) return;
	if (width <= 1 || height <= 1 || radius <= 0.05) {
		if (src != dst) memory.copy(dst, src, (count as usize) << 2);
		return;
	}

	const targetVar: f32 = (radius * radius) / 12.0;
	let m: i32 = 0;
	while ((<f32>((m + 1) * (m + 2))) / 3.0 <= targetVar) {
		m++;
	}
	const mF: f32 = <f32>m;
	const wInt: f32 = <f32>((m << 1) + 1);
	const m1F: f32 = <f32>(m + 1);
	const denom: f32 = 2.0 * (m1F * m1F - targetVar);
	let alpha: f32 = denom > 1e-6 ? (targetVar * wInt - (mF * m1F * wInt) / 3.0) / denom : 0.0;
	if (alpha < 0.0) alpha = 0.0;
	else if (alpha > 1.0) alpha = 1.0;
	if (m == 0 && alpha < 1e-4) {
		if (src != dst) memory.copy(dst, src, (count as usize) << 2);
		return;
	}
	const invW: f32 = 1.0 / (wInt + 2.0 * alpha);

	// Fast integer RGBA8 path when every pixel is opaque (all photos without transparency).
	if (m <= 64 && isOpaqueRgba(src, count)) {
		const wSum = <i32>Mathf.round(65536.0 * invW);
		const wWing = <i32>Mathf.round(65536.0 * alpha * invW);
		const planeBytes = (((count as usize) << 2) + 15) & ~15;
		const bufA = scratch;
		const bufB = bufA + planeBytes;
		const colSums = bufB + planeBytes;
		boxPassU8x4H(src, bufA, width, height, m, wSum, wWing);
		boxPassU8x4H(bufA, bufB, width, height, m, wSum, wWing);
		boxPassU8x4V(bufB, bufA, width, height, m, wSum, wWing, colSums);
		boxPassU8x4V(bufA, dst, width, height, m, wSum, wWing, colSums);
		return;
	}

	const planeBytes = (((count as usize) << 3) + 15) & ~15;
	const bufA = scratch;
	const bufB = bufA + planeBytes;
	const colSums = bufB + planeBytes;

	// Premultiply RGBA8 -> u16x4 [r*a, g*a, b*a, a*255].
	let srcAt = src;
	let dstAt = bufA;
	const srcEnd = src + ((count as usize) << 2);
	while (srcAt < srcEnd) {
		const px16 = i16x8.extend_low_i8x16_u(v128.load32_zero(srcAt));
		const a = i16x8.extract_lane_u(px16, 3);
		const mult = i16x8.replace_lane(i16x8.splat(a as i16), 3, 255);
		v128.store64_lane(dstAt, i16x8.mul(px16, mult), 0);
		srcAt += 4;
		dstAt += 8;
	}

	// Two horizontal fractional box passes = triangle (tent) kernel along X.
	boxPassRgbaH(bufA, bufB, width, height, m, alpha, invW);
	boxPassRgbaH(bufB, bufA, width, height, m, alpha, invW);
	// Two vertical fractional box passes = triangle (tent) kernel along Y.
	boxPassRgbaV(bufA, bufB, width, height, m, alpha, invW, colSums);
	boxPassRgbaV(bufB, bufA, width, height, m, alpha, invW, colSums);

	// Unpremultiply u16x4 -> RGBA8.
	const inv255: f32 = 1.0 / 255.0;
	let inAt = bufA;
	let outAt = dst;
	const outEnd = dst + ((count as usize) << 2);
	while (outAt < outEnd) {
		const v = f32x4.convert_i32x4_s(loadU16x4AsI32x4(inAt));
		const pA = f32x4.extract_lane(v, 3);
		if (pA < 127.5) {
			store<u32>(outAt, 0);
		} else {
			const scale = f32x4.replace_lane(f32x4.splat(255.0 / pA), 3, inv255);
			const rgbaI = i32x4.trunc_sat_f32x4_u(f32x4.nearest(f32x4.mul(v, scale)));
			const rgba16 = i16x8.narrow_i32x4_u(rgbaI, rgbaI);
			const rgba8 = i8x16.narrow_i16x8_u(rgba16, rgba16);
			store<u32>(outAt, i32x4.extract_lane(rgba8, 0) as u32);
		}
		inAt += 8;
		outAt += 4;
	}
}

@noinline
function boxPassU16H(
	src: usize,
	dst: usize,
	width: i32,
	height: i32,
	m: i32,
	alpha: f32,
	invW: f32
): void {
	const rowBytes = (width as usize) << 1;
	const lastX = width - 1;
	const m1 = m + 1;
	const innerStart = m1;
	const innerEnd = width - m1;

	for (let y = 0; y < height; y++) {
		const srcRow = src + (y as usize) * rowBytes;
		const dstRow = dst + (y as usize) * rowBytes;
		const firstPx = load<u16>(srcRow) as i32;
		const lastPx = load<u16>(srcRow + ((lastX as usize) << 1)) as i32;
		let sum: i32 = firstPx * m1;
		for (let k = 1; k <= m; k++) {
			sum += load<u16>(srcRow + (((k < lastX ? k : lastX) as usize) << 1)) as i32;
		}
		if (innerStart < innerEnd) {
			let x = 0;
			for (; x < innerStart; x++) {
				const wingR = load<u16>(srcRow + (((x + m1) as usize) << 1)) as i32;
				const out = Mathf.round((<f32>sum + <f32>(firstPx + wingR) * alpha) * invW);
				store<u16>(dstRow + ((x as usize) << 1), <u16>(out < 0.0 ? 0 : out > 65535.0 ? 65535 : <i32>out));
				const rem = x >= m ? (load<u16>(srcRow + (((x - m) as usize) << 1)) as i32) : firstPx;
				sum += wingR - rem;
			}
			for (; x < innerEnd; x++) {
				const wingL = load<u16>(srcRow + (((x - m1) as usize) << 1)) as i32;
				const wingR = load<u16>(srcRow + (((x + m1) as usize) << 1)) as i32;
				const out = Mathf.round((<f32>sum + <f32>(wingL + wingR) * alpha) * invW);
				store<u16>(dstRow + ((x as usize) << 1), <u16>(out < 0.0 ? 0 : out > 65535.0 ? 65535 : <i32>out));
				sum += wingR - (load<u16>(srcRow + (((x - m) as usize) << 1)) as i32);
			}
			for (; x < width; x++) {
				const wingL = load<u16>(srcRow + (((x - m1) as usize) << 1)) as i32;
				const out = Mathf.round((<f32>sum + <f32>(wingL + lastPx) * alpha) * invW);
				store<u16>(dstRow + ((x as usize) << 1), <u16>(out < 0.0 ? 0 : out > 65535.0 ? 65535 : <i32>out));
				sum += lastPx - (load<u16>(srcRow + (((x - m) as usize) << 1)) as i32);
			}
		} else {
			for (let x = 0; x < width; x++) {
				const lIdx = x - m1 > 0 ? x - m1 : 0;
				const rIdx = x + m1 < lastX ? x + m1 : lastX;
				const remIdx = x - m > 0 ? x - m : 0;
				const wingL = load<u16>(srcRow + ((lIdx as usize) << 1)) as i32;
				const wingR = load<u16>(srcRow + ((rIdx as usize) << 1)) as i32;
				const out = Mathf.round((<f32>sum + <f32>(wingL + wingR) * alpha) * invW);
				store<u16>(dstRow + ((x as usize) << 1), <u16>(out < 0.0 ? 0 : out > 65535.0 ? 65535 : <i32>out));
				sum += wingR - (load<u16>(srcRow + ((remIdx as usize) << 1)) as i32);
			}
		}
	}
}

@noinline
function boxPassU16V(
	src: usize,
	dst: usize,
	width: i32,
	height: i32,
	m: i32,
	alpha: f32,
	invW: f32,
	colSums: usize
): void {
	const rowBytes = (width as usize) << 1;
	const lastY = height - 1;
	const m1 = m + 1;
	const m1Vec = i32x4.splat(m1);
	const alphaVec = f32x4.splat(alpha);
	const invWVec = f32x4.splat(invW);

	let xi = 0;
	for (; xi + 4 <= width; xi += 4) {
		const px = loadU16x4AsI32x4(src + ((xi as usize) << 1));
		v128.store(colSums + ((xi as usize) << 2), i32x4.mul(px, m1Vec));
	}
	for (; xi < width; xi++) {
		store<i32>(colSums + ((xi as usize) << 2), (load<u16>(src + ((xi as usize) << 1)) as i32) * m1);
	}
	for (let k = 1; k <= m; k++) {
		const row = src + ((k < lastY ? k : lastY) as usize) * rowBytes;
		let x = 0;
		for (; x + 4 <= width; x += 4) {
			const sumAddr = colSums + ((x as usize) << 2);
			v128.store(sumAddr, i32x4.add(v128.load(sumAddr), loadU16x4AsI32x4(row + ((x as usize) << 1))));
		}
		for (; x < width; x++) {
			const sumAddr = colSums + ((x as usize) << 2);
			store<i32>(sumAddr, load<i32>(sumAddr) + (load<u16>(row + ((x as usize) << 1)) as i32));
		}
	}

	for (let y = 0; y < height; y++) {
		const dstRow = dst + (y as usize) * rowBytes;
		const wingLY = y - m1 > 0 ? y - m1 : 0;
		const wingRY = y + m1 < lastY ? y + m1 : lastY;
		const remY = y - m > 0 ? y - m : 0;
		const wingLRow = src + (wingLY as usize) * rowBytes;
		const wingRRow = src + (wingRY as usize) * rowBytes;
		const remRow = src + (remY as usize) * rowBytes;

		let x = 0;
		for (; x + 4 <= width; x += 4) {
			const xOff = (x as usize) << 1;
			const sumAddr = colSums + ((x as usize) << 2);
			const sum = v128.load(sumAddr);
			const wingL = loadU16x4AsI32x4(wingLRow + xOff);
			const wingR = loadU16x4AsI32x4(wingRRow + xOff);
			const wings = i32x4.add(wingL, wingR);
			const out = i32x4.trunc_sat_f32x4_u(
				f32x4.nearest(
					f32x4.mul(
						f32x4.add(f32x4.convert_i32x4_s(sum), f32x4.mul(f32x4.convert_i32x4_s(wings), alphaVec)),
						invWVec
					)
				)
			);
			storeI32x4AsU16x4(dstRow + xOff, out);
			const rem = loadU16x4AsI32x4(remRow + xOff);
			v128.store(sumAddr, i32x4.sub(i32x4.add(sum, wingR), rem));
		}
		for (; x < width; x++) {
			const xOff = (x as usize) << 1;
			const sumAddr = colSums + ((x as usize) << 2);
			const sum = load<i32>(sumAddr);
			const wingL = load<u16>(wingLRow + xOff) as i32;
			const wingR = load<u16>(wingRRow + xOff) as i32;
			const out = Mathf.round((<f32>sum + <f32>(wingL + wingR) * alpha) * invW);
			store<u16>(dstRow + xOff, <u16>(out < 0.0 ? 0 : out > 65535.0 ? 65535 : <i32>out));
			store<i32>(sumAddr, sum + wingR - (load<u16>(remRow + xOff) as i32));
		}
	}
}

/**
 * 3-pass separable Gaussian-approximation blur of an 8-bit alpha mask tinted to RGBA8.
 * Matches Canvas2D `shadowBlur = blur` (stdDev = blur / 2).
 *
 * `rgb` is `0x00BBGGRR`, `shadowAlpha` is in `[0, 1]`.
 * `scratch` needs `width * height * 4 + width * 4 + 64` bytes.
 */
export function blurAlphaShadow(
	srcAlpha: usize,
	dstRgba: usize,
	width: i32,
	height: i32,
	blur: f32,
	rgb: u32,
	shadowAlpha: f32,
	scratch: usize
): void {
	const count = width * height;
	if (count <= 0) return;

	const planeBytes = (((count as usize) << 1) + 15) & ~15;
	const bufA = scratch;
	const bufB = bufA + planeBytes;
	const colSums = bufB + planeBytes;

	for (let i = 0; i < count; i++) {
		store<u16>(bufA + ((i as usize) << 1), ((load<u8>(srcAlpha + (i as usize)) as u32) * 255) as u16);
	}

	if (width > 1 && height > 1 && blur > 0.05) {
		const targetVar: f32 = (blur * blur) / 12.0;
		let m: i32 = 0;
		while ((<f32>((m + 1) * (m + 2))) / 3.0 <= targetVar) {
			m++;
		}
		const mF: f32 = <f32>m;
		const wInt: f32 = <f32>((m << 1) + 1);
		const m1F: f32 = <f32>(m + 1);
		const denom: f32 = 2.0 * (m1F * m1F - targetVar);
		let alpha: f32 = denom > 1e-6 ? (targetVar * wInt - (mF * m1F * wInt) / 3.0) / denom : 0.0;
		if (alpha < 0.0) alpha = 0.0;
		else if (alpha > 1.0) alpha = 1.0;
		if (m > 0 || alpha >= 1e-4) {
			const invW: f32 = 1.0 / (wInt + 2.0 * alpha);
			for (let pass = 0; pass < 3; pass++) {
				boxPassU16H(bufA, bufB, width, height, m, alpha, invW);
				boxPassU16V(bufB, bufA, width, height, m, alpha, invW, colSums);
			}
		}
	}

	const scale: f32 = shadowAlpha / 255.0;
	const rgbMask = rgb & 0x00ffffff;
	for (let i = 0; i < count; i++) {
		const a = Mathf.round((<f32>load<u16>(bufA + ((i as usize) << 1))) * scale);
		const aByte = a <= 0.0 ? 0 : a >= 255.0 ? 255 : <u32>a;
		store<u32>(dstRgba + ((i as usize) << 2), aByte == 0 ? 0 : (aByte << 24) | rgbMask);
	}
}
