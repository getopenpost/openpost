/**
 * 1024-point radix-4 complex FFT using f64x2 SIMD (interleaved [re, im] per v128)
 * and StreamingNoiseReduction STFT kernel.
 * Matches audio-noise-reduction.ts f64 arithmetic to bit-exact / < -130 dBFS.
 */

const FFT_SIZE: i32 = 1024;
const HOP_SIZE: i32 = 512;
const BIN_COUNT: i32 = 513;
const QUANTILE_INDEX: i32 = 128; // 0.25 * (513 - 1) = 128 exact
const MIN_MAG_EPS: f64 = 1e-12;
const INV_FFT_SIZE: f64 = 1.0 / 1024.0;

/**
 * Initialize lookup tables in caller-provided scratch memory:
 * - bitrevPtr: 1024 x i32 (4096 bytes) — base-4 digit-reversal of 0..1023
 * - hannPtr: 1024 x f64 (8192 bytes) — periodic Hann window
 * - twFwdPtr: 1024 x f64x2 (16384 bytes) — interleaved [cos(-2pi*k/N), sin(-2pi*k/N)]
 * - twInvPtr: 1024 x f64x2 (16384 bytes) — interleaved [cos(+2pi*k/N), sin(+2pi*k/N)]
 */
export function noiseReductionInitTables(
	bitrevPtr: usize,
	hannPtr: usize,
	twFwdPtr: usize,
	twInvPtr: usize
): void {
	const twoPiOverN: f64 = (2.0 * Math.PI) / 1024.0;
	for (let i: i32 = 0; i < FFT_SIZE; i++) {
		const d0 = i & 3;
		const d1 = (i >> 2) & 3;
		const d2 = (i >> 4) & 3;
		const d3 = (i >> 6) & 3;
		const d4 = (i >> 8) & 3;
		const rev = (d0 << 8) | (d1 << 6) | (d2 << 4) | (d3 << 2) | d4;
		store<i32>(bitrevPtr + (<usize>i << 2), rev);

		const angle = twoPiOverN * <f64>i;
		const c = Math.cos(angle);
		const s = Math.sin(angle);
		store<f64>(hannPtr + (<usize>i << 3), 0.5 * (1.0 - c));
		v128.store(twFwdPtr + (<usize>i << 4), f64x2(c, -s));
		v128.store(twInvPtr + (<usize>i << 4), f64x2(c, s));
	}
}

/** Complex multiply using f64x2: (a + bi) * (wr + wi*i) = (a*wr - b*wi, a*wi + b*wr). */
@inline
function cmul(z: v128, w: v128): v128 {
	const rr = i64x2.shuffle(z, z, 0, 0);
	const ii = i64x2.shuffle(z, z, 1, 1);
	const wSwap = i64x2.shuffle(w, w, 1, 0);
	return f64x2.add(f64x2.mul(rr, w), f64x2.mul(ii, f64x2.mul(wSwap, f64x2(-1.0, 1.0))));
}

/** Multiply complex v128 (r, i) by -i -> (i, -r). */
@inline
function mulNegI(z: v128): v128 {
	return f64x2.mul(i64x2.shuffle(z, z, 1, 0), f64x2(1.0, -1.0));
}

/** Multiply complex v128 (r, i) by +i -> (-i, r). */
@inline
function mulPosI(z: v128): v128 {
	return f64x2.mul(i64x2.shuffle(z, z, 1, 0), f64x2(-1.0, 1.0));
}

@inline
function fft1024Simd(bufPtr: usize, twPtr: usize, inverse: bool): void {
	// Stage 0: length 4, stride 1
	for (let i: i32 = 0; i < FFT_SIZE; i += 4) {
		const p0 = bufPtr + (<usize>i << 4);
		const x0 = v128.load(p0);
		const x1 = v128.load(p0 + 16);
		const x2 = v128.load(p0 + 32);
		const x3 = v128.load(p0 + 48);

		const t0 = f64x2.add(x0, x2);
		const t1 = f64x2.sub(x0, x2);
		const t2 = f64x2.add(x1, x3);
		const d13 = f64x2.sub(x1, x3);
		const t3 = inverse ? mulPosI(d13) : mulNegI(d13);

		v128.store(p0, f64x2.add(t0, t2));
		v128.store(p0 + 16, f64x2.add(t1, t3));
		v128.store(p0 + 32, f64x2.sub(t0, t2));
		v128.store(p0 + 48, f64x2.sub(t1, t3));
	}

	// Stages 1..4: len = 16, 64, 256, 1024
	let twStep: i32 = 64;
	for (let len: i32 = 16; len <= FFT_SIZE; len <<= 2) {
		const q = len >> 2;
		const qBytes = <usize>q << 4;
		const q2Bytes = qBytes << 1;
		const q3Bytes = q2Bytes + qBytes;
		for (let i: i32 = 0; i < FFT_SIZE; i += len) {
			const base = bufPtr + (<usize>i << 4);
			{
				const x0 = v128.load(base);
				const x1 = v128.load(base + qBytes);
				const x2 = v128.load(base + q2Bytes);
				const x3 = v128.load(base + q3Bytes);
				const t0 = f64x2.add(x0, x2);
				const t1 = f64x2.sub(x0, x2);
				const t2 = f64x2.add(x1, x3);
				const d13 = f64x2.sub(x1, x3);
				const t3 = inverse ? mulPosI(d13) : mulNegI(d13);
				v128.store(base, f64x2.add(t0, t2));
				v128.store(base + qBytes, f64x2.add(t1, t3));
				v128.store(base + q2Bytes, f64x2.sub(t0, t2));
				v128.store(base + q3Bytes, f64x2.sub(t1, t3));
			}
			for (let j: i32 = 1; j < q; j++) {
				const k1 = j * twStep;
				const k2 = k1 << 1;
				const k3 = k2 + k1;
				const w1 = v128.load(twPtr + (<usize>k1 << 4));
				const w2 = v128.load(twPtr + (<usize>k2 << 4));
				const w3 = v128.load(twPtr + (<usize>k3 << 4));

				const p0 = base + (<usize>j << 4);
				const p1 = p0 + qBytes;
				const p2 = p0 + q2Bytes;
				const p3 = p0 + q3Bytes;

				const x0 = v128.load(p0);
				const x1 = cmul(v128.load(p1), w1);
				const x2 = cmul(v128.load(p2), w2);
				const x3 = cmul(v128.load(p3), w3);

				const t0 = f64x2.add(x0, x2);
				const t1 = f64x2.sub(x0, x2);
				const t2 = f64x2.add(x1, x3);
				const d13 = f64x2.sub(x1, x3);
				const t3 = inverse ? mulPosI(d13) : mulNegI(d13);

				v128.store(p0, f64x2.add(t0, t2));
				v128.store(p1, f64x2.add(t1, t3));
				v128.store(p2, f64x2.sub(t0, t2));
				v128.store(p3, f64x2.sub(t1, t3));
			}
		}
		twStep >>= 2;
	}
}

function quickselect(arrPtr: usize, n: i32, k: i32): f64 {
	let left: i32 = 0;
	let right: i32 = n - 1;
	while (left < right) {
		const mid = (left + right) >> 1;
		let a = load<f64>(arrPtr + (<usize>left << 3));
		let b = load<f64>(arrPtr + (<usize>mid << 3));
		let c = load<f64>(arrPtr + (<usize>right << 3));
		if (b < a) {
			const t = a;
			a = b;
			b = t;
		}
		if (c < b) {
			b = c;
			if (b < a) b = a;
		}
		const pivot = b;
		let i = left;
		let j = right;
		while (i <= j) {
			while (load<f64>(arrPtr + (<usize>i << 3)) < pivot) i++;
			while (load<f64>(arrPtr + (<usize>j << 3)) > pivot) j--;
			if (i <= j) {
				const vi = load<f64>(arrPtr + (<usize>i << 3));
				const vj = load<f64>(arrPtr + (<usize>j << 3));
				store<f64>(arrPtr + (<usize>i << 3), vj);
				store<f64>(arrPtr + (<usize>j << 3), vi);
				i++;
				j--;
			}
		}
		if (k <= j) right = j;
		else if (k >= i) left = i;
		else return load<f64>(arrPtr + (<usize>k << 3));
	}
	return load<f64>(arrPtr + (<usize>k << 3));
}

/**
 * Stereo StreamingNoiseReduction hops with packed L + j*R SIMD radix-4 FFT.
 * `scratchPtr`: 49152 bytes (buf1 16384, buf2 16384, mag 4160, sel 4160).
 */
export function noiseReductionStereoHops(
	inLeftPtr: usize,
	inRightPtr: usize,
	outLeftPtr: usize,
	outRightPtr: usize,
	hopCount: i32,
	ovLeftPtr: usize,
	ovRightPtr: usize,
	prevGainPtr: usize,
	hissBiasPtr: usize,
	statePtr: usize,
	overSubtraction: f64,
	floorGain: f64,
	scalarFloorMult: f64,
	bitrevPtr: usize,
	hannPtr: usize,
	twFwdPtr: usize,
	twInvPtr: usize,
	scratchPtr: usize
): void {
	const buf1Ptr = scratchPtr;
	const buf2Ptr = buf1Ptr + 16384;
	const magPtr = buf2Ptr + 16384;
	const selPtr = magPtr + 4160;

	let hasFloor = load<f64>(statePtr) != 0.0;
	let persistentFloor = load<f64>(statePtr + 8);
	const vInvN = f64x2.splat(INV_FFT_SIZE);

	for (let hop: i32 = 0; hop < hopCount; hop++) {
		const inOff = <usize>(hop * HOP_SIZE) << 2;
		const outOff = inOff;

		for (let i: i32 = 0; i < FFT_SIZE; i++) {
			const w = load<f64>(hannPtr + (<usize>i << 3));
			const rev = <usize>load<i32>(bitrevPtr + (<usize>i << 2)) << 4;
			const l = <f64>load<f32>(inLeftPtr + inOff + (<usize>i << 2)) * w;
			const r = <f64>load<f32>(inRightPtr + inOff + (<usize>i << 2)) * w;
			v128.store(buf1Ptr + rev, f64x2(l, r));
		}

		fft1024Simd(buf1Ptr, twFwdPtr, false);

		{
			const z0 = v128.load(buf1Ptr);
			const m0 = 0.5 * (Math.abs(f64x2.extract_lane(z0, 0)) + Math.abs(f64x2.extract_lane(z0, 1)));
			store<f64>(magPtr, m0);
			store<f64>(selPtr, m0);
		}
		for (let k: i32 = 1; k < 512; k++) {
			const zk = v128.load(buf1Ptr + (<usize>k << 4));
			const zk2 = v128.load(buf1Ptr + (<usize>(FFT_SIZE - k) << 4));
			const zkr = f64x2.extract_lane(zk, 0);
			const zki = f64x2.extract_lane(zk, 1);
			const zk2r = f64x2.extract_lane(zk2, 0);
			const zk2i = f64x2.extract_lane(zk2, 1);

			const x0r = 0.5 * (zkr + zk2r);
			const x0i = 0.5 * (zki - zk2i);
			const x1r = 0.5 * (zki + zk2i);
			const x1i = 0.5 * (zk2r - zkr);

			const mVec = f64x2.sqrt(f64x2(x0r * x0r + x0i * x0i, x1r * x1r + x1i * x1i));
			const linked = 0.5 * (f64x2.extract_lane(mVec, 0) + f64x2.extract_lane(mVec, 1));
			const pk = <usize>k << 3;
			store<f64>(magPtr + pk, linked);
			store<f64>(selPtr + pk, linked);
		}
		{
			const zn = v128.load(buf1Ptr + (<usize>512 << 4));
			const mn = 0.5 * (Math.abs(f64x2.extract_lane(zn, 0)) + Math.abs(f64x2.extract_lane(zn, 1)));
			const pn = <usize>512 << 3;
			store<f64>(magPtr + pn, mn);
			store<f64>(selPtr + pn, mn);
		}

		const candidate = quickselect(selPtr, BIN_COUNT, QUANTILE_INDEX);
		if (!hasFloor) {
			persistentFloor = candidate;
			hasFloor = true;
		} else if (candidate < persistentFloor) {
			persistentFloor = persistentFloor * 0.85 + candidate * 0.15;
		} else {
			persistentFloor = persistentFloor * 0.995 + candidate * 0.005;
		}
		const scalarFloor = persistentFloor * scalarFloorMult;

		{
			const noise = scalarFloor * load<f64>(hissBiasPtr);
			const mag = load<f64>(magPtr);
			let g = 1.0 - (overSubtraction * noise) / (mag + MIN_MAG_EPS);
			if (!isFinite(g)) g = floorGain;
			if (g < floorGain) g = floorGain;
			else if (g > 1.0) g = 1.0;
			const sm = load<f64>(prevGainPtr) * 0.65 + g * 0.35;
			store<f64>(prevGainPtr, sm);
			v128.store(buf2Ptr, f64x2.mul(v128.load(buf1Ptr), f64x2.splat(sm)));
		}
		for (let k: i32 = 1; k < 512; k++) {
			const pk = <usize>k << 3;
			const noise = scalarFloor * load<f64>(hissBiasPtr + pk);
			const mag = load<f64>(magPtr + pk);
			let g = 1.0 - (overSubtraction * noise) / (mag + MIN_MAG_EPS);
			if (!isFinite(g)) g = floorGain;
			if (g < floorGain) g = floorGain;
			else if (g > 1.0) g = 1.0;
			const sm = load<f64>(prevGainPtr + pk) * 0.65 + g * 0.35;
			store<f64>(prevGainPtr + pk, sm);

			const vSm = f64x2.splat(sm);
			const rk = <usize>load<i32>(bitrevPtr + (<usize>k << 2)) << 4;
			const rk2 = <usize>load<i32>(bitrevPtr + (<usize>(FFT_SIZE - k) << 2)) << 4;
			v128.store(buf2Ptr + rk, f64x2.mul(v128.load(buf1Ptr + (<usize>k << 4)), vSm));
			v128.store(buf2Ptr + rk2, f64x2.mul(v128.load(buf1Ptr + (<usize>(FFT_SIZE - k) << 4)), vSm));
		}
		{
			const pn = <usize>512 << 3;
			const noise = scalarFloor * load<f64>(hissBiasPtr + pn);
			const mag = load<f64>(magPtr + pn);
			let g = 1.0 - (overSubtraction * noise) / (mag + MIN_MAG_EPS);
			if (!isFinite(g)) g = floorGain;
			if (g < floorGain) g = floorGain;
			else if (g > 1.0) g = 1.0;
			const sm = load<f64>(prevGainPtr + pn) * 0.65 + g * 0.35;
			store<f64>(prevGainPtr + pn, sm);
			const rn = <usize>load<i32>(bitrevPtr + (<usize>512 << 2)) << 4;
			v128.store(buf2Ptr + rn, f64x2.mul(v128.load(buf1Ptr + (<usize>512 << 4)), f64x2.splat(sm)));
		}

		fft1024Simd(buf2Ptr, twInvPtr, true);

		for (let i: i32 = 0; i < HOP_SIZE; i++) {
			const pOut = <usize>i << 2;
			const zLo = f64x2.mul(v128.load(buf2Ptr + (<usize>i << 4)), vInvN);
			const zHi = f64x2.mul(v128.load(buf2Ptr + (<usize>(i + HOP_SIZE) << 4)), vInvN);
			const ov = f64x2(
				<f64>load<f32>(ovLeftPtr + pOut),
				<f64>load<f32>(ovRightPtr + pOut)
			);
			const sum = f64x2.add(zLo, ov);
			store<f32>(outLeftPtr + outOff + pOut, <f32>f64x2.extract_lane(sum, 0));
			store<f32>(outRightPtr + outOff + pOut, <f32>f64x2.extract_lane(sum, 1));
			store<f32>(ovLeftPtr + pOut, <f32>f64x2.extract_lane(zHi, 0));
			store<f32>(ovRightPtr + pOut, <f32>f64x2.extract_lane(zHi, 1));
		}
	}

	store<f64>(statePtr, hasFloor ? 1.0 : 0.0);
	store<f64>(statePtr + 8, persistentFloor);
}

export function noiseReductionChannelHops(
	inPtr: usize,
	outPtr: usize,
	hopCount: i32,
	ovPtr: usize,
	prevGainPtr: usize,
	hissBiasPtr: usize,
	statePtr: usize,
	overSubtraction: f64,
	floorGain: f64,
	scalarFloorMult: f64,
	bitrevPtr: usize,
	hannPtr: usize,
	twFwdPtr: usize,
	twInvPtr: usize,
	scratchPtr: usize
): void {
	const buf1Ptr = scratchPtr;
	const buf2Ptr = buf1Ptr + 16384;
	const magPtr = buf2Ptr + 16384;
	const selPtr = magPtr + 4160;

	let hasFloor = load<f64>(statePtr) != 0.0;
	let persistentFloor = load<f64>(statePtr + 8);

	for (let hop: i32 = 0; hop < hopCount; hop++) {
		const inOff = <usize>(hop * HOP_SIZE) << 2;
		const outOff = inOff;

		for (let i: i32 = 0; i < FFT_SIZE; i++) {
			const w = load<f64>(hannPtr + (<usize>i << 3));
			const rev = <usize>load<i32>(bitrevPtr + (<usize>i << 2)) << 4;
			v128.store(buf1Ptr + rev, f64x2(<f64>load<f32>(inPtr + inOff + (<usize>i << 2)) * w, 0.0));
		}

		fft1024Simd(buf1Ptr, twFwdPtr, false);

		for (let k: i32 = 0; k < BIN_COUNT; k++) {
			const z = v128.load(buf1Ptr + (<usize>k << 4));
			const r = f64x2.extract_lane(z, 0);
			const im = f64x2.extract_lane(z, 1);
			const m = Math.sqrt(r * r + im * im);
			const pk = <usize>k << 3;
			store<f64>(magPtr + pk, m);
			store<f64>(selPtr + pk, m);
		}

		const candidate = quickselect(selPtr, BIN_COUNT, QUANTILE_INDEX);
		if (!hasFloor) {
			persistentFloor = candidate;
			hasFloor = true;
		} else if (candidate < persistentFloor) {
			persistentFloor = persistentFloor * 0.85 + candidate * 0.15;
		} else {
			persistentFloor = persistentFloor * 0.995 + candidate * 0.005;
		}
		const scalarFloor = persistentFloor * scalarFloorMult;

		for (let k: i32 = 0; k < BIN_COUNT; k++) {
			const pk = <usize>k << 3;
			const noise = scalarFloor * load<f64>(hissBiasPtr + pk);
			const mag = load<f64>(magPtr + pk);
			let g = 1.0 - (overSubtraction * noise) / (mag + MIN_MAG_EPS);
			if (!isFinite(g)) g = floorGain;
			if (g < floorGain) g = floorGain;
			else if (g > 1.0) g = 1.0;
			const sm = load<f64>(prevGainPtr + pk) * 0.65 + g * 0.35;
			store<f64>(prevGainPtr + pk, sm);

			const vSm = f64x2.splat(sm);
			const rk = <usize>load<i32>(bitrevPtr + (<usize>k << 2)) << 4;
			v128.store(buf2Ptr + rk, f64x2.mul(v128.load(buf1Ptr + (<usize>k << 4)), vSm));
			if (k > 0 && k < 512) {
				const rk2 = <usize>load<i32>(bitrevPtr + (<usize>(FFT_SIZE - k) << 2)) << 4;
				v128.store(buf2Ptr + rk2, f64x2.mul(v128.load(buf1Ptr + (<usize>(FFT_SIZE - k) << 4)), vSm));
			}
		}

		fft1024Simd(buf2Ptr, twInvPtr, true);

		for (let i: i32 = 0; i < HOP_SIZE; i++) {
			const pOut = <usize>i << 2;
			const vLo = load<f64>(buf2Ptr + (<usize>i << 4)) * INV_FFT_SIZE + <f64>load<f32>(ovPtr + pOut);
			const vHi = load<f64>(buf2Ptr + (<usize>(i + HOP_SIZE) << 4)) * INV_FFT_SIZE;
			store<f32>(outPtr + outOff + pOut, <f32>vLo);
			store<f32>(ovPtr + pOut, <f32>vHi);
		}
	}

	store<f64>(statePtr, hasFloor ? 1.0 : 0.0);
	store<f64>(statePtr + 8, persistentFloor);
}

/**
 * Initialize 1024-sample half-shifted sine window `sin(pi * (i + 0.5) / 1024)` (8192 bytes)
 * used by VoiceSpectrum's 50%-overlap STFT.
 */
export function voiceSpectrumInitSineWindow(sineWinPtr: usize): void {
	const piOverN: f64 = Math.PI / 1024.0;
	for (let i: i32 = 0; i < FFT_SIZE; i++) {
		store<f64>(sineWinPtr + (<usize>i << 3), Math.sin(piOverN * (<f64>i + 0.5)));
	}
}

/**
 * Forward 1024-point packed stereo (or mono) sine-windowed STFT frame + band power accumulation.
 * Leaves complex spectrum in `buf1Ptr` (natural order) for `voiceSpectrumFrameInv`.
 */
export function voiceSpectrumFrameFwd(
	inLeftPtr: usize,
	inRightPtr: usize,
	isStereo: i32,
	frameStart: i32,
	bitrevPtr: usize,
	sineWinPtr: usize,
	twFwdPtr: usize,
	bandOfBinPtr: usize,
	bandCount: i32,
	powersOutPtr: usize,
	buf1Ptr: usize
): void {
	const inOff = <usize>frameStart << 2;
	if (isStereo != 0) {
		for (let i: i32 = 0; i < FFT_SIZE; i++) {
			const w = load<f64>(sineWinPtr + (<usize>i << 3));
			const rev = <usize>load<i32>(bitrevPtr + (<usize>i << 2)) << 4;
			const pIn = inOff + (<usize>i << 2);
			const l = <f64>load<f32>(inLeftPtr + pIn) * w;
			const r = <f64>load<f32>(inRightPtr + pIn) * w;
			v128.store(buf1Ptr + rev, f64x2(l, r));
		}
	} else {
		for (let i: i32 = 0; i < FFT_SIZE; i++) {
			const w = load<f64>(sineWinPtr + (<usize>i << 3));
			const rev = <usize>load<i32>(bitrevPtr + (<usize>i << 2)) << 4;
			const l = <f64>load<f32>(inLeftPtr + inOff + (<usize>i << 2)) * w;
			v128.store(buf1Ptr + rev, f64x2(l, 0.0));
		}
	}

	fft1024Simd(buf1Ptr, twFwdPtr, false);

	for (let b: i32 = 0; b < bandCount; b++) {
		store<f64>(powersOutPtr + (<usize>b << 3), 0.0);
	}

	const scale: f64 = isStereo != 0 ? 0.5 : 1.0;
	for (let bin: i32 = 0; bin <= HOP_SIZE; bin++) {
		const z = v128.load(buf1Ptr + (<usize>bin << 4));
		const z2 = f64x2.mul(z, z);
		const mirror = bin == 0 ? 0 : FFT_SIZE - bin;
		const m = v128.load(buf1Ptr + (<usize>mirror << 4));
		const m2 = f64x2.mul(m, m);
		const s = f64x2.add(z2, m2);
		const energy = (f64x2.extract_lane(s, 0) + f64x2.extract_lane(s, 1)) * scale;
		const bandPtr = powersOutPtr + (<usize>load<i32>(bandOfBinPtr + (<usize>bin << 2)) << 3);
		store<f64>(bandPtr, load<f64>(bandPtr) + energy);
	}
}

/**
 * Apply interpolated per-band gains to `buf1Ptr`, run inverse 1024-point SIMD FFT into `buf2Ptr`,
 * apply sine window, and overlap-add into `outLeftPtr`/`outRightPtr` keeping `f64` overlap state.
 */
export function voiceSpectrumFrameInv(
	outLeftPtr: usize,
	outRightPtr: usize,
	isStereo: i32,
	frameStart: i32,
	bitrevPtr: usize,
	sineWinPtr: usize,
	twInvPtr: usize,
	lowerPtr: usize,
	sharePtr: usize,
	bandsInPtr: usize,
	ovLeftPtr: usize,
	ovRightPtr: usize,
	buf1Ptr: usize,
	buf2Ptr: usize
): void {
	for (let bin: i32 = 0; bin <= HOP_SIZE; bin++) {
		const low = load<i32>(lowerPtr + (<usize>bin << 2));
		const share = load<f64>(sharePtr + (<usize>bin << 3));
		const b0 = load<f64>(bandsInPtr + (<usize>low << 3));
		const b1 = load<f64>(bandsInPtr + (<usize>(low + 1) << 3));
		const gain = (b0 * (1.0 - share) + b1 * share) * INV_FFT_SIZE;
		const vGain = f64x2.splat(gain);
		const rk = <usize>load<i32>(bitrevPtr + (<usize>bin << 2)) << 4;
		v128.store(buf2Ptr + rk, f64x2.mul(v128.load(buf1Ptr + (<usize>bin << 4)), vGain));
		if (bin > 0 && bin < HOP_SIZE) {
			const mir = FFT_SIZE - bin;
			const rm = <usize>load<i32>(bitrevPtr + (<usize>mir << 2)) << 4;
			v128.store(buf2Ptr + rm, f64x2.mul(v128.load(buf1Ptr + (<usize>mir << 4)), vGain));
		}
	}

	fft1024Simd(buf2Ptr, twInvPtr, true);

	const outOff = <usize>frameStart << 2;
	if (isStereo != 0) {
		for (let i: i32 = 0; i < HOP_SIZE; i++) {
			const pOv = <usize>i << 3;
			const pOut = outOff + (<usize>i << 2);
			const wLo = f64x2.splat(load<f64>(sineWinPtr + pOv));
			const wHi = f64x2.splat(load<f64>(sineWinPtr + (<usize>(i + HOP_SIZE) << 3)));
			const zLo = f64x2.mul(v128.load(buf2Ptr + (<usize>i << 4)), wLo);
			const zHi = f64x2.mul(v128.load(buf2Ptr + (<usize>(i + HOP_SIZE) << 4)), wHi);
			const ov = f64x2(load<f64>(ovLeftPtr + pOv), load<f64>(ovRightPtr + pOv));
			const sum = f64x2.add(ov, zLo);
			store<f32>(outLeftPtr + pOut, <f32>f64x2.extract_lane(sum, 0));
			store<f32>(outRightPtr + pOut, <f32>f64x2.extract_lane(sum, 1));
			store<f64>(ovLeftPtr + pOv, f64x2.extract_lane(zHi, 0));
			store<f64>(ovRightPtr + pOv, f64x2.extract_lane(zHi, 1));
		}
	} else {
		for (let i: i32 = 0; i < HOP_SIZE; i++) {
			const pOv = <usize>i << 3;
			const pOut = outOff + (<usize>i << 2);
			const wLo = load<f64>(sineWinPtr + pOv);
			const wHi = load<f64>(sineWinPtr + (<usize>(i + HOP_SIZE) << 3));
			const sLo = load<f64>(buf2Ptr + (<usize>i << 4)) * wLo;
			const sHi = load<f64>(buf2Ptr + (<usize>(i + HOP_SIZE) << 4)) * wHi;
			store<f32>(outLeftPtr + pOut, <f32>(load<f64>(ovLeftPtr + pOv) + sLo));
			store<f64>(ovLeftPtr + pOv, sHi);
		}
	}
}
