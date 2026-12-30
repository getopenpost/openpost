/**
 * BS.1770 K-weighting meter, exact 4x Kaiser-sinc true peak (with L1-norm skip + f64x2 SIMD),
 * look-ahead TruePeakLimiter, and stereo peak scanner in WebAssembly.
 */

@inline
function truePeakAt(bufPtr: usize, base: i32, tapsPtr: usize): f64 {
	const p = bufPtr + (<usize>base << 2);
	let peak = Math.abs(<f64>load<f32>(p + 20)); // phase 0 = tap index 5

	const x01 = f64x2.promote_low_f32x4(v128.load64_zero(p));
	const x23 = f64x2.promote_low_f32x4(v128.load64_zero(p + 8));
	const x45 = f64x2.promote_low_f32x4(v128.load64_zero(p + 16));
	const x67 = f64x2.promote_low_f32x4(v128.load64_zero(p + 24));
	const x89 = f64x2.promote_low_f32x4(v128.load64_zero(p + 32));
	const xab = f64x2.promote_low_f32x4(v128.load64_zero(p + 40));

	// Phase 1
	let acc = f64x2.mul(x01, v128.load(tapsPtr));
	acc = f64x2.add(acc, f64x2.mul(x23, v128.load(tapsPtr + 16)));
	acc = f64x2.add(acc, f64x2.mul(x45, v128.load(tapsPtr + 32)));
	acc = f64x2.add(acc, f64x2.mul(x67, v128.load(tapsPtr + 48)));
	acc = f64x2.add(acc, f64x2.mul(x89, v128.load(tapsPtr + 64)));
	acc = f64x2.add(acc, f64x2.mul(xab, v128.load(tapsPtr + 80)));
	const v1 = Math.abs(f64x2.extract_lane(acc, 0) + f64x2.extract_lane(acc, 1));
	if (v1 > peak) peak = v1;

	// Phase 2
	const t2 = tapsPtr + 96;
	acc = f64x2.mul(x01, v128.load(t2));
	acc = f64x2.add(acc, f64x2.mul(x23, v128.load(t2 + 16)));
	acc = f64x2.add(acc, f64x2.mul(x45, v128.load(t2 + 32)));
	acc = f64x2.add(acc, f64x2.mul(x67, v128.load(t2 + 48)));
	acc = f64x2.add(acc, f64x2.mul(x89, v128.load(t2 + 64)));
	acc = f64x2.add(acc, f64x2.mul(xab, v128.load(t2 + 80)));
	const v2 = Math.abs(f64x2.extract_lane(acc, 0) + f64x2.extract_lane(acc, 1));
	if (v2 > peak) peak = v2;

	// Phase 3
	const t3 = tapsPtr + 192;
	acc = f64x2.mul(x01, v128.load(t3));
	acc = f64x2.add(acc, f64x2.mul(x23, v128.load(t3 + 16)));
	acc = f64x2.add(acc, f64x2.mul(x45, v128.load(t3 + 32)));
	acc = f64x2.add(acc, f64x2.mul(x67, v128.load(t3 + 48)));
	acc = f64x2.add(acc, f64x2.mul(x89, v128.load(t3 + 64)));
	acc = f64x2.add(acc, f64x2.mul(xab, v128.load(t3 + 80)));
	const v3 = Math.abs(f64x2.extract_lane(acc, 0) + f64x2.extract_lane(acc, 1));
	if (v3 > peak) peak = v3;

	return peak;
}

/**
 * Exact maximum 4x true peak over `frames` samples of one channel.
 * `bufPtr` holds 11 prior f32 samples at [0..10] followed by `frames` new samples at [11..11+frames-1].
 */
export function truePeakMaxChannel(
	bufPtr: usize,
	frames: i32,
	tapsPtr: usize,
	l1Norm: f64,
	currentPeak: f64
): f64 {
	let peak = currentPeak;
	const invL1 = 1.0 / l1Norm;
	const block = 64;
	let i: i32 = 0;
	while (i < frames) {
		const end = i + block < frames ? i + block : frames;
		const p0Start = i + 5;
		const p0End = end + 5;
		const winEnd = end + 11;
		let k: i32 = i;
		let vMax = f32x4.splat(0.0);
		for (; k + 4 <= winEnd; k += 4) {
			vMax = f32x4.max(vMax, f32x4.abs(v128.load(bufPtr + (<usize>k << 2))));
		}
		let bMax = f32x4.extract_lane(vMax, 0);
		const m1 = f32x4.extract_lane(vMax, 1);
		const m2 = f32x4.extract_lane(vMax, 2);
		const m3 = f32x4.extract_lane(vMax, 3);
		if (m1 > bMax) bMax = m1;
		const bMax2 = m2 > m3 ? m2 : m3;
		if (bMax2 > bMax) bMax = bMax2;
		for (; k < winEnd; k++) {
			const a = Mathf.abs(load<f32>(bufPtr + (<usize>k << 2)));
			if (a > bMax) bMax = a;
		}
		if (<f64>bMax > peak) {
			let pMax: f32 = 0.0;
			for (let j = p0Start; j < p0End; j++) {
				const a = Mathf.abs(load<f32>(bufPtr + (<usize>j << 2)));
				if (a > pMax) pMax = a;
			}
			if (<f64>pMax > peak) peak = <f64>pMax;
		}
		if (<f64>bMax > peak * invL1) {
			for (let j = i; j < end; j++) {
				const tp = truePeakAt(bufPtr, j, tapsPtr);
				if (tp > peak) peak = tp;
			}
		}
		i = end;
	}
	return peak;
}

/**
 * Scan stereo samples for channel peak amplitudes (SIMD f32x4).
 * Writes [leftPeak, rightPeak] to `outPeaksPtr` (2 x f64).
 */
export function scanMixStereo(
	leftPtr: usize,
	rightPtr: usize,
	frames: i32,
	outPeaksPtr: usize
): void {
	let vL = f32x4.splat(0.0);
	let vR = f32x4.splat(0.0);
	let i: i32 = 0;
	for (; i + 4 <= frames; i += 4) {
		const off = <usize>i << 2;
		vL = f32x4.max(vL, f32x4.abs(v128.load(leftPtr + off)));
		vR = f32x4.max(vR, f32x4.abs(v128.load(rightPtr + off)));
	}
	let lMax = f32x4.extract_lane(vL, 0);
	let t = f32x4.extract_lane(vL, 1);
	if (t > lMax) lMax = t;
	t = f32x4.extract_lane(vL, 2);
	if (t > lMax) lMax = t;
	t = f32x4.extract_lane(vL, 3);
	if (t > lMax) lMax = t;

	let rMax = f32x4.extract_lane(vR, 0);
	t = f32x4.extract_lane(vR, 1);
	if (t > rMax) rMax = t;
	t = f32x4.extract_lane(vR, 2);
	if (t > rMax) rMax = t;
	t = f32x4.extract_lane(vR, 3);
	if (t > rMax) rMax = t;

	for (; i < frames; i++) {
		const off = <usize>i << 2;
		const al = Mathf.abs(load<f32>(leftPtr + off));
		const ar = Mathf.abs(load<f32>(rightPtr + off));
		if (al > lMax) lMax = al;
		if (ar > rMax) rMax = ar;
	}
	store<f64>(outPeaksPtr, <f64>lMax);
	store<f64>(outPeaksPtr + 8, <f64>rMax);
}

/**
 * BS.1770 K-weighting and 100ms step energy accumulation for stereo channels using f64x2 SIMD.
 * `coeffPtr`: 10 x f64: [sb0, sb1, sb2, sa1, sa2, hb0, hb1, hb2, ha1, ha2]
 * `statePtr`: 10 x f64:
 *   [L_sz1, R_sz1, L_sz2, R_sz2, L_hz1, R_hz1, L_hz2, R_hz2, currentEnergy, currentCount]
 */
export function kWeightMeterStereo(
	leftPtr: usize,
	rightPtr: usize,
	frames: i32,
	stepSamples: i32,
	coeffPtr: usize,
	statePtr: usize,
	outStepsPtr: usize
): i32 {
	const vsb0 = f64x2.splat(load<f64>(coeffPtr));
	const vsb1 = f64x2.splat(load<f64>(coeffPtr + 8));
	const vsb2 = f64x2.splat(load<f64>(coeffPtr + 16));
	const vsa1 = f64x2.splat(load<f64>(coeffPtr + 24));
	const vsa2 = f64x2.splat(load<f64>(coeffPtr + 32));
	const vhb0 = f64x2.splat(load<f64>(coeffPtr + 40));
	const vhb1 = f64x2.splat(load<f64>(coeffPtr + 48));
	const vhb2 = f64x2.splat(load<f64>(coeffPtr + 56));
	const vha1 = f64x2.splat(load<f64>(coeffPtr + 64));
	const vha2 = f64x2.splat(load<f64>(coeffPtr + 72));

	let vsz1 = v128.load(statePtr);
	let vsz2 = v128.load(statePtr + 16);
	let vhz1 = v128.load(statePtr + 32);
	let vhz2 = v128.load(statePtr + 48);
	let curEnergy = load<f64>(statePtr + 64);
	let curCount: i32 = <i32>load<f64>(statePtr + 72);
	let written: i32 = 0;

	let i: i32 = 0;
	while (i < frames) {
		const rem = stepSamples - curCount;
		const take = frames - i < rem ? frames - i : rem;
		const end = i + take;
		let e = curEnergy;
		for (; i < end; i++) {
			const off = <usize>i << 2;
			const vs = f64x2(<f64>load<f32>(leftPtr + off), <f64>load<f32>(rightPtr + off));
			const vy1 = f64x2.add(f64x2.mul(vsb0, vs), vsz1);
			vsz1 = f64x2.add(f64x2.sub(f64x2.mul(vsb1, vs), f64x2.mul(vsa1, vy1)), vsz2);
			vsz2 = f64x2.sub(f64x2.mul(vsb2, vs), f64x2.mul(vsa2, vy1));

			const vy2 = f64x2.add(f64x2.mul(vhb0, vy1), vhz1);
			vhz1 = f64x2.add(f64x2.sub(f64x2.mul(vhb1, vy1), f64x2.mul(vha1, vy2)), vhz2);
			vhz2 = f64x2.sub(f64x2.mul(vhb2, vy1), f64x2.mul(vha2, vy2));

			const sq = f64x2.mul(vy2, vy2);
			e += f64x2.extract_lane(sq, 0) + f64x2.extract_lane(sq, 1);
		}
		curCount += take;
		if (curCount == stepSamples) {
			store<f64>(outStepsPtr + (<usize>written << 3), e);
			written++;
			curEnergy = 0.0;
			curCount = 0;
		} else {
			curEnergy = e;
		}
	}

	v128.store(statePtr, vsz1);
	v128.store(statePtr + 16, vsz2);
	v128.store(statePtr + 32, vhz1);
	v128.store(statePtr + 48, vhz2);
	store<f64>(statePtr + 64, curEnergy);
	store<f64>(statePtr + 72, <f64>curCount);
	return written;
}

export function kWeightMeterMono(
	inPtr: usize,
	frames: i32,
	stepSamples: i32,
	coeffPtr: usize,
	statePtr: usize,
	outStepsPtr: usize
): i32 {
	const sb0 = load<f64>(coeffPtr);
	const sb1 = load<f64>(coeffPtr + 8);
	const sb2 = load<f64>(coeffPtr + 16);
	const sa1 = load<f64>(coeffPtr + 24);
	const sa2 = load<f64>(coeffPtr + 32);
	const hb0 = load<f64>(coeffPtr + 40);
	const hb1 = load<f64>(coeffPtr + 48);
	const hb2 = load<f64>(coeffPtr + 56);
	const ha1 = load<f64>(coeffPtr + 64);
	const ha2 = load<f64>(coeffPtr + 72);

	let sz1 = load<f64>(statePtr);
	let sz2 = load<f64>(statePtr + 16);
	let hz1 = load<f64>(statePtr + 32);
	let hz2 = load<f64>(statePtr + 48);
	let curEnergy = load<f64>(statePtr + 64);
	let curCount: i32 = <i32>load<f64>(statePtr + 72);
	let written: i32 = 0;

	let i: i32 = 0;
	while (i < frames) {
		const rem = stepSamples - curCount;
		const take = frames - i < rem ? frames - i : rem;
		const end = i + take;
		let e = curEnergy;
		for (; i < end; i++) {
			const s = <f64>load<f32>(inPtr + (<usize>i << 2));
			const y1 = sb0 * s + sz1;
			sz1 = sb1 * s - sa1 * y1 + sz2;
			sz2 = sb2 * s - sa2 * y1;
			const y2 = hb0 * y1 + hz1;
			hz1 = hb1 * y1 - ha1 * y2 + hz2;
			hz2 = hb2 * y1 - ha2 * y2;
			e += y2 * y2;
		}
		curCount += take;
		if (curCount == stepSamples) {
			store<f64>(outStepsPtr + (<usize>written << 3), e);
			written++;
			curEnergy = 0.0;
			curCount = 0;
		} else {
			curEnergy = e;
		}
	}

	store<f64>(statePtr, sz1);
	store<f64>(statePtr + 16, sz2);
	store<f64>(statePtr + 32, hz1);
	store<f64>(statePtr + 48, hz2);
	store<f64>(statePtr + 64, curEnergy);
	store<f64>(statePtr + 72, <f64>curCount);
	return written;
}

/**
 * Stereo TruePeakLimiter writing to `outLeftPtr`/`outRightPtr` (distinct from `leftBufPtr`/`rightBufPtr`).
 */
export function truePeakLimiterStereo(
	leftBufPtr: usize,
	rightBufPtr: usize,
	outLeftPtr: usize,
	outRightPtr: usize,
	frames: i32,
	ceiling: f64,
	l1Norm: f64,
	window: i32,
	latency: i32,
	releaseCoeff: f64,
	tapsPtr: usize,
	delayLeftPtr: usize,
	delayRightPtr: usize,
	minIdxPtr: usize,
	minValPtr: usize,
	avgRingPtr: usize,
	statePtr: usize
): void {
	let gain = load<f64>(statePtr);
	let averageSum = load<f64>(statePtr + 8);
	let idx: i32 = <i32>load<f64>(statePtr + 16);
	let head: i32 = <i32>load<f64>(statePtr + 24);
	let size: i32 = <i32>load<f64>(statePtr + 32);
	let unityRun: i32 = <i32>load<f64>(statePtr + 40);

	const delayLen = latency + 1;
	const capacity = window + 1;
	const threshold: f32 = <f32>(ceiling / l1Norm);
	const invWindow: f64 = 1.0 / <f64>window;
	const steadyThreshold = window * 2 + 2;

	let frame: i32 = 0;
	while (frame < frames) {
		const blockEnd = frame + 32 < frames ? frame + 32 : frames;
		const winEnd = blockEnd + 11;

		let vMax = f32x4.splat(0.0);
		let k = frame;
		for (; k + 4 <= winEnd; k += 4) {
			const off = <usize>k << 2;
			const vl = f32x4.abs(v128.load(leftBufPtr + off));
			const vr = f32x4.abs(v128.load(rightBufPtr + off));
			vMax = f32x4.max(vMax, f32x4.max(vl, vr));
		}
		let m0 = f32x4.extract_lane(vMax, 0);
		const m1 = f32x4.extract_lane(vMax, 1);
		const m2 = f32x4.extract_lane(vMax, 2);
		const m3 = f32x4.extract_lane(vMax, 3);
		if (m1 > m0) m0 = m1;
		const m23 = m2 > m3 ? m2 : m3;
		if (m23 > m0) m0 = m23;
		for (; k < winEnd; k++) {
			const off = <usize>k << 2;
			const al = Mathf.abs(load<f32>(leftBufPtr + off));
			const ar = Mathf.abs(load<f32>(rightBufPtr + off));
			if (al > m0) m0 = al;
			if (ar > m0) m0 = ar;
		}

		if (m0 <= threshold) {
			if (unityRun >= steadyThreshold && gain == 1.0) {
				for (; frame < blockEnd; frame++) {
					const inOff = <usize>(frame + 11) << 2;
					const outOff = <usize>frame << 2;
					const write = idx % delayLen;
					const read = (idx + 1) % delayLen;
					const wOff = <usize>write << 2;
					const rOff = <usize>read << 2;
					store<f32>(delayLeftPtr + wOff, load<f32>(leftBufPtr + inOff));
					store<f32>(delayRightPtr + wOff, load<f32>(rightBufPtr + inOff));
					store<f32>(outLeftPtr + outOff, load<f32>(delayLeftPtr + rOff));
					store<f32>(outRightPtr + outOff, load<f32>(delayRightPtr + rOff));
					idx++;
				}
				head = 0;
				size = 1;
				store<i32>(minIdxPtr, idx - 1);
				store<f64>(minValPtr, 1.0);
				continue;
			}
			for (; frame < blockEnd; frame++) {
				while (size > 0) {
					const tail = (head + size - 1) % capacity;
					if (load<f64>(minValPtr + (<usize>tail << 3)) < 1.0) break;
					size--;
				}
				const slot = (head + size) % capacity;
				store<i32>(minIdxPtr + (<usize>slot << 2), idx);
				store<f64>(minValPtr + (<usize>slot << 3), 1.0);
				size++;
				while (load<i32>(minIdxPtr + (<usize>head << 2)) <= idx - window) {
					head = (head + 1) % capacity;
					size--;
				}
				const winMin = load<f64>(minValPtr + (<usize>head << 3));
				const avgSlot = idx % window;
				const avgOff = <usize>avgSlot << 3;
				averageSum += winMin - load<f64>(avgRingPtr + avgOff);
				store<f64>(avgRingPtr + avgOff, winMin);
				let target = averageSum * invWindow;
				if (target > 1.0) target = 1.0;
				gain = target < gain ? target : gain + (target - gain) * releaseCoeff;
				if (gain >= 1.0 - 1e-12 && winMin == 1.0) {
					unityRun++;
					if (unityRun >= steadyThreshold && gain >= 1.0 - 1e-9) {
						gain = 1.0;
						averageSum = <f64>window;
					}
				} else {
					unityRun = 0;
				}
				const inOff = <usize>(frame + 11) << 2;
				const outOff = <usize>frame << 2;
				const write = idx % delayLen;
				const read = (idx + 1) % delayLen;
				const wOff = <usize>write << 2;
				const rOff = <usize>read << 2;
				store<f32>(delayLeftPtr + wOff, load<f32>(leftBufPtr + inOff));
				store<f32>(delayRightPtr + wOff, load<f32>(rightBufPtr + inOff));
				store<f32>(outLeftPtr + outOff, <f32>(<f64>load<f32>(delayLeftPtr + rOff) * gain));
				store<f32>(outRightPtr + outOff, <f32>(<f64>load<f32>(delayRightPtr + rOff) * gain));
				idx++;
			}
			continue;
		}

		for (; frame < blockEnd; frame++) {
			const tpL = truePeakAt(leftBufPtr, frame, tapsPtr);
			const tpR = truePeakAt(rightBufPtr, frame, tapsPtr);
			const peak = tpL > tpR ? tpL : tpR;
			const required = peak > ceiling ? ceiling / peak : 1.0;

			while (size > 0) {
				const tail = (head + size - 1) % capacity;
				if (load<f64>(minValPtr + (<usize>tail << 3)) < required) break;
				size--;
			}
			const slot = (head + size) % capacity;
			store<i32>(minIdxPtr + (<usize>slot << 2), idx);
			store<f64>(minValPtr + (<usize>slot << 3), required);
			size++;
			while (load<i32>(minIdxPtr + (<usize>head << 2)) <= idx - window) {
				head = (head + 1) % capacity;
				size--;
			}
			const winMin = load<f64>(minValPtr + (<usize>head << 3));
			const avgSlot = idx % window;
			const avgOff = <usize>avgSlot << 3;
			averageSum += winMin - load<f64>(avgRingPtr + avgOff);
			store<f64>(avgRingPtr + avgOff, winMin);
			let target = averageSum * invWindow;
			if (target > 1.0) target = 1.0;
			gain = target < gain ? target : gain + (target - gain) * releaseCoeff;
			if (required == 1.0 && winMin == 1.0 && gain >= 1.0 - 1e-12) {
				unityRun++;
			} else {
				unityRun = 0;
			}
			const inOff = <usize>(frame + 11) << 2;
			const outOff = <usize>frame << 2;
			const write = idx % delayLen;
			const read = (idx + 1) % delayLen;
			const wOff = <usize>write << 2;
			const rOff = <usize>read << 2;
			store<f32>(delayLeftPtr + wOff, load<f32>(leftBufPtr + inOff));
			store<f32>(delayRightPtr + wOff, load<f32>(rightBufPtr + inOff));
			store<f32>(outLeftPtr + outOff, <f32>(<f64>load<f32>(delayLeftPtr + rOff) * gain));
			store<f32>(outRightPtr + outOff, <f32>(<f64>load<f32>(delayRightPtr + rOff) * gain));
			idx++;
		}
	}

	store<f64>(statePtr, gain);
	store<f64>(statePtr + 8, averageSum);
	store<f64>(statePtr + 16, <f64>idx);
	store<f64>(statePtr + 24, <f64>head);
	store<f64>(statePtr + 32, <f64>size);
	store<f64>(statePtr + 40, <f64>unityRun);
}

export function truePeakLimiterMono(
	bufPtr: usize,
	outPtr: usize,
	frames: i32,
	ceiling: f64,
	l1Norm: f64,
	window: i32,
	latency: i32,
	releaseCoeff: f64,
	tapsPtr: usize,
	delayPtr: usize,
	minIdxPtr: usize,
	minValPtr: usize,
	avgRingPtr: usize,
	statePtr: usize
): void {
	let gain = load<f64>(statePtr);
	let averageSum = load<f64>(statePtr + 8);
	let idx: i32 = <i32>load<f64>(statePtr + 16);
	let head: i32 = <i32>load<f64>(statePtr + 24);
	let size: i32 = <i32>load<f64>(statePtr + 32);
	let unityRun: i32 = <i32>load<f64>(statePtr + 40);

	const delayLen = latency + 1;
	const capacity = window + 1;
	const threshold: f32 = <f32>(ceiling / l1Norm);
	const invWindow: f64 = 1.0 / <f64>window;
	const steadyThreshold = window * 2 + 2;

	let frame: i32 = 0;
	while (frame < frames) {
		const blockEnd = frame + 32 < frames ? frame + 32 : frames;
		const winEnd = blockEnd + 11;
		let m0: f32 = 0.0;
		for (let k = frame; k < winEnd; k++) {
			const a = Mathf.abs(load<f32>(bufPtr + (<usize>k << 2)));
			if (a > m0) m0 = a;
		}
		if (m0 <= threshold && unityRun >= steadyThreshold && gain == 1.0) {
			for (; frame < blockEnd; frame++) {
				const inOff = <usize>(frame + 11) << 2;
				const outOff = <usize>frame << 2;
				const write = idx % delayLen;
				const read = (idx + 1) % delayLen;
				store<f32>(delayPtr + (<usize>write << 2), load<f32>(bufPtr + inOff));
				store<f32>(outPtr + outOff, load<f32>(delayPtr + (<usize>read << 2)));
				idx++;
			}
			head = 0;
			size = 1;
			store<i32>(minIdxPtr, idx - 1);
			store<f64>(minValPtr, 1.0);
			continue;
		}
		for (; frame < blockEnd; frame++) {
			const peak = m0 <= threshold ? 0.0 : truePeakAt(bufPtr, frame, tapsPtr);
			const required = peak > ceiling ? ceiling / peak : 1.0;
			while (size > 0) {
				const tail = (head + size - 1) % capacity;
				if (load<f64>(minValPtr + (<usize>tail << 3)) < required) break;
				size--;
			}
			const slot = (head + size) % capacity;
			store<i32>(minIdxPtr + (<usize>slot << 2), idx);
			store<f64>(minValPtr + (<usize>slot << 3), required);
			size++;
			while (load<i32>(minIdxPtr + (<usize>head << 2)) <= idx - window) {
				head = (head + 1) % capacity;
				size--;
			}
			const winMin = load<f64>(minValPtr + (<usize>head << 3));
			const avgSlot = idx % window;
			const avgOff = <usize>avgSlot << 3;
			averageSum += winMin - load<f64>(avgRingPtr + avgOff);
			store<f64>(avgRingPtr + avgOff, winMin);
			let target = averageSum * invWindow;
			if (target > 1.0) target = 1.0;
			gain = target < gain ? target : gain + (target - gain) * releaseCoeff;
			if (required == 1.0 && winMin == 1.0 && gain >= 1.0 - 1e-12) {
				unityRun++;
				if (unityRun >= steadyThreshold && gain >= 1.0 - 1e-9) {
					gain = 1.0;
					averageSum = <f64>window;
				}
			} else {
				unityRun = 0;
			}
			const inOff = <usize>(frame + 11) << 2;
			const outOff = <usize>frame << 2;
			const write = idx % delayLen;
			const read = (idx + 1) % delayLen;
			store<f32>(delayPtr + (<usize>write << 2), load<f32>(bufPtr + inOff));
			store<f32>(outPtr + outOff, <f32>(<f64>load<f32>(delayPtr + (<usize>read << 2)) * gain));
			idx++;
		}
	}

	store<f64>(statePtr, gain);
	store<f64>(statePtr + 8, averageSum);
	store<f64>(statePtr + 16, <f64>idx);
	store<f64>(statePtr + 24, <f64>head);
	store<f64>(statePtr + 32, <f64>size);
	store<f64>(statePtr + 40, <f64>unityRun);
}
