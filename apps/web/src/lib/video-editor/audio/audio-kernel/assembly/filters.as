/**
 * Cache-tiled in-place EQ filter cascade (with f64x2 stereo SIMD)
 * and SIMD-accelerated OfflineCompressor (f32x4 log2 + f32x4 exp2).
 */

const TILE_FRAMES: i32 = 2048;
// Each mono stage descriptor is 10 x f64 (80 bytes):
// [0] kind (0 = biquad, 1 = onepole, 2 = gain)
// [1] b0  [2] b1  [3] b2  [4] a1  [5] a2
// [6] x1  [7] x2  [8] y1  [9] y2
const STAGE_STRIDE: usize = 80;

// Each stereo stage descriptor is 14 x f64 (112 bytes):
// [0] kind  [1] b0  [2] b1  [3] b2  [4] a1  [5] a2
// [6] lx1   [7] rx1 [8] lx2 [9] rx2 [10] ly1 [11] ry1 [12] ly2 [13] ry2
const STEREO_STAGE_STRIDE: usize = 112;

export function eqProcessChannel(
	samplesPtr: usize,
	frames: i32,
	stagesPtr: usize,
	stageCount: i32
): void {
	if (stageCount <= 0 || frames <= 0) return;
	for (let tileStart: i32 = 0; tileStart < frames; tileStart += TILE_FRAMES) {
		const tileEnd = tileStart + TILE_FRAMES < frames ? tileStart + TILE_FRAMES : frames;
		for (let s: i32 = 0; s < stageCount; s++) {
			const sp = stagesPtr + <usize>s * STAGE_STRIDE;
			const kind = <i32>load<f64>(sp);
			const b0 = load<f64>(sp + 8);
			if (kind == 0) {
				const b1 = load<f64>(sp + 16);
				const b2 = load<f64>(sp + 24);
				const a1 = load<f64>(sp + 32);
				const a2 = load<f64>(sp + 40);
				let x1 = load<f64>(sp + 48);
				let x2 = load<f64>(sp + 56);
				let y1 = load<f64>(sp + 64);
				let y2 = load<f64>(sp + 72);
				for (let i = tileStart; i < tileEnd; i++) {
					const off = <usize>i << 2;
					const x0 = <f64>load<f32>(samplesPtr + off);
					const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
					store<f32>(samplesPtr + off, <f32>y0);
					x2 = x1;
					x1 = x0;
					y2 = y1;
					y1 = y0;
				}
				store<f64>(sp + 48, x1);
				store<f64>(sp + 56, x2);
				store<f64>(sp + 64, y1);
				store<f64>(sp + 72, y2);
			} else if (kind == 1) {
				const b1 = load<f64>(sp + 16);
				const a1 = load<f64>(sp + 32);
				let x1 = load<f64>(sp + 48);
				let y1 = load<f64>(sp + 64);
				for (let i = tileStart; i < tileEnd; i++) {
					const off = <usize>i << 2;
					const x0 = <f64>load<f32>(samplesPtr + off);
					const y0 = b0 * x0 + b1 * x1 - a1 * y1;
					store<f32>(samplesPtr + off, <f32>y0);
					x1 = x0;
					y1 = y0;
				}
				store<f64>(sp + 48, x1);
				store<f64>(sp + 64, y1);
			} else {
				const g = f32x4.splat(<f32>b0);
				let i = tileStart;
				for (; i + 4 <= tileEnd; i += 4) {
					const off = <usize>i << 2;
					v128.store(samplesPtr + off, f32x4.mul(v128.load(samplesPtr + off), g));
				}
				for (; i < tileEnd; i++) {
					const off = <usize>i << 2;
					store<f32>(samplesPtr + off, <f32>(<f64>load<f32>(samplesPtr + off) * b0));
				}
			}
		}
	}
}

export function eqProcessStereo(
	leftPtr: usize,
	rightPtr: usize,
	frames: i32,
	stagesPtr: usize,
	stageCount: i32
): void {
	if (stageCount <= 0 || frames <= 0) return;
	for (let tileStart: i32 = 0; tileStart < frames; tileStart += TILE_FRAMES) {
		const tileEnd = tileStart + TILE_FRAMES < frames ? tileStart + TILE_FRAMES : frames;
		for (let s: i32 = 0; s < stageCount; s++) {
			const sp = stagesPtr + <usize>s * STEREO_STAGE_STRIDE;
			const kind = <i32>load<f64>(sp);
			const b0s = load<f64>(sp + 8);
			if (kind == 0) {
				const vb0 = f64x2.splat(b0s);
				const vb1 = f64x2.splat(load<f64>(sp + 16));
				const vb2 = f64x2.splat(load<f64>(sp + 24));
				const va1 = f64x2.splat(load<f64>(sp + 32));
				const va2 = f64x2.splat(load<f64>(sp + 40));
				let vx1 = v128.load(sp + 48);
				let vx2 = v128.load(sp + 64);
				let vy1 = v128.load(sp + 80);
				let vy2 = v128.load(sp + 96);
				for (let i = tileStart; i < tileEnd; i++) {
					const off = <usize>i << 2;
					const vx0 = f64x2(<f64>load<f32>(leftPtr + off), <f64>load<f32>(rightPtr + off));
					let vy0 = f64x2.add(f64x2.mul(vb0, vx0), f64x2.mul(vb1, vx1));
					vy0 = f64x2.add(vy0, f64x2.mul(vb2, vx2));
					vy0 = f64x2.sub(vy0, f64x2.mul(va1, vy1));
					vy0 = f64x2.sub(vy0, f64x2.mul(va2, vy2));
					store<f32>(leftPtr + off, <f32>f64x2.extract_lane(vy0, 0));
					store<f32>(rightPtr + off, <f32>f64x2.extract_lane(vy0, 1));
					vx2 = vx1;
					vx1 = vx0;
					vy2 = vy1;
					vy1 = vy0;
				}
				v128.store(sp + 48, vx1);
				v128.store(sp + 64, vx2);
				v128.store(sp + 80, vy1);
				v128.store(sp + 96, vy2);
			} else if (kind == 1) {
				const vb0 = f64x2.splat(b0s);
				const vb1 = f64x2.splat(load<f64>(sp + 16));
				const va1 = f64x2.splat(load<f64>(sp + 32));
				let vx1 = v128.load(sp + 48);
				let vy1 = v128.load(sp + 80);
				for (let i = tileStart; i < tileEnd; i++) {
					const off = <usize>i << 2;
					const vx0 = f64x2(<f64>load<f32>(leftPtr + off), <f64>load<f32>(rightPtr + off));
					const vy0 = f64x2.sub(
						f64x2.add(f64x2.mul(vb0, vx0), f64x2.mul(vb1, vx1)),
						f64x2.mul(va1, vy1)
					);
					store<f32>(leftPtr + off, <f32>f64x2.extract_lane(vy0, 0));
					store<f32>(rightPtr + off, <f32>f64x2.extract_lane(vy0, 1));
					vx1 = vx0;
					vy1 = vy0;
				}
				v128.store(sp + 48, vx1);
				v128.store(sp + 80, vy1);
			} else {
				const g = f32x4.splat(<f32>b0s);
				let i = tileStart;
				for (; i + 4 <= tileEnd; i += 4) {
					const off = <usize>i << 2;
					v128.store(leftPtr + off, f32x4.mul(v128.load(leftPtr + off), g));
					v128.store(rightPtr + off, f32x4.mul(v128.load(rightPtr + off), g));
				}
				for (; i < tileEnd; i++) {
					const off = <usize>i << 2;
					store<f32>(leftPtr + off, <f32>(<f64>load<f32>(leftPtr + off) * b0s));
					store<f32>(rightPtr + off, <f32>(<f64>load<f32>(rightPtr + off) * b0s));
				}
			}
		}
	}
}

@inline
function fastLog2x4(x: v128): v128 {
	const bias = i32x4.splat(0x3f3504f3);
	const xi = i32x4.sub(x, bias);
	const exp = f32x4.convert_i32x4_s(i32x4.shr_s(xi, 23));
	const mant = i32x4.add(v128.and(xi, i32x4.splat(0x007fffff)), bias);
	const t = f32x4.sub(mant, f32x4.splat(1.0));
	let p = f32x4.splat(0.20554695);
	p = f32x4.add(f32x4.mul(p, t), f32x4.splat(-0.23989166));
	p = f32x4.add(f32x4.mul(p, t), f32x4.splat(0.28836355));
	p = f32x4.add(f32x4.mul(p, t), f32x4.splat(-0.36067532));
	p = f32x4.add(f32x4.mul(p, t), f32x4.splat(0.48089795));
	p = f32x4.add(f32x4.mul(p, t), f32x4.splat(-0.72134752));
	p = f32x4.add(f32x4.mul(p, t), f32x4.splat(1.44269504));
	return f32x4.add(exp, f32x4.mul(p, t));
}

@inline
function fastExp2x4(x: v128): v128 {
	const kf = f32x4.nearest(x);
	const ki = i32x4.trunc_sat_f32x4_s(kf);
	const f = f32x4.mul(f32x4.sub(x, kf), f32x4.splat(0.6931471805599453));
	let p = f32x4.splat(0.0083333338);
	p = f32x4.add(f32x4.mul(p, f), f32x4.splat(0.041666668));
	p = f32x4.add(f32x4.mul(p, f), f32x4.splat(0.16666667));
	p = f32x4.add(f32x4.mul(p, f), f32x4.splat(0.5));
	p = f32x4.add(f32x4.mul(p, f), f32x4.splat(1.0));
	p = f32x4.add(f32x4.mul(p, f), f32x4.splat(1.0));
	const scale = i32x4.shl(i32x4.add(ki, i32x4.splat(127)), 23);
	return f32x4.mul(p, scale);
}

/**
 * In-place OfflineCompressor using 3 cache-resident SIMD passes per 2048-sample tile.
 * `scratchPtr`: TILE_FRAMES * 4 bytes (8192 bytes) for f32 tile scratch.
 */
export function compressorProcessChannel(
	samplesPtr: usize,
	frames: i32,
	thresholdDb: f64,
	ratio: f64,
	kneeDb: f64,
	makeupGain: f64,
	mix: f64,
	attackCoeff: f64,
	releaseCoeff: f64,
	envelopeDbInit: f64,
	applyClamp: i32,
	scratchPtr: usize
): f64 {
	let envelopeDb = envelopeDbInit;
	const halfKnee = kneeDb * 0.5;
	const negHalfKnee = -halfKnee;
	const slope = 1.0 - 1.0 / ratio;
	const kneeFactor = kneeDb > 0.0 ? slope / (2.0 * kneeDb) : 0.0;
	const dryMix: f32 = <f32>(1.0 - mix);
	const wetMakeup: f32 = <f32>(makeupGain * mix);
	const dryPlusUnityWet: f32 = <f32>(1.0 - mix + makeupGain * mix);
	const gainScale: f32 = <f32>(-3.32192809488736234787 / 20.0);
	const oneMinusAttack = 1.0 - attackCoeff;
	const oneMinusRelease = 1.0 - releaseCoeff;

	const vEps = f32x4.splat(1e-9);
	const vDbScale = f32x4.splat(6.020599913279624);
	const vGainScale = f32x4.splat(gainScale);
	const vDryMix = f32x4.splat(dryMix);
	const vWetMakeup = f32x4.splat(wetMakeup);
	const vUnity = f32x4.splat(dryPlusUnityWet);
	const vClampLim = f32x4.splat(1.2);

	for (let tileStart: i32 = 0; tileStart < frames; tileStart += TILE_FRAMES) {
		const tileLen = tileStart + TILE_FRAMES < frames ? TILE_FRAMES : frames - tileStart;
		const basePtr = samplesPtr + (<usize>tileStart << 2);

		let i: i32 = 0;
		for (; i + 4 <= tileLen; i += 4) {
			const off = <usize>i << 2;
			const ax = f32x4.add(f32x4.abs(v128.load(basePtr + off)), vEps);
			v128.store(scratchPtr + off, f32x4.mul(fastLog2x4(ax), vDbScale));
		}
		for (; i < tileLen; i++) {
			const off = <usize>i << 2;
			const ax = Math.abs(<f64>load<f32>(basePtr + off)) + 1e-9;
			store<f32>(scratchPtr + off, <f32>(20.0 * Math.log10(ax)));
		}

		let anyCompressed: i32 = 0;
		for (let j: i32 = 0; j < tileLen; j++) {
			const off = <usize>j << 2;
			const inputDb = <f64>load<f32>(scratchPtr + off);
			if (inputDb > envelopeDb) {
				envelopeDb = attackCoeff * envelopeDb + oneMinusAttack * inputDb;
			} else {
				envelopeDb = releaseCoeff * envelopeDb + oneMinusRelease * inputDb;
			}
			const over = envelopeDb - thresholdDb;
			if (over <= negHalfKnee) {
				store<f32>(scratchPtr + off, 0.0);
			} else {
				anyCompressed = 1;
				let gr: f64;
				if (over <= halfKnee) {
					const kneeOver = over + halfKnee;
					gr = kneeFactor * kneeOver * kneeOver;
				} else {
					gr = over * slope;
				}
				store<f32>(scratchPtr + off, <f32>gr);
			}
		}

		let needsSlowClamp: i32 = 0;
		if (anyCompressed == 0) {
			if (dryPlusUnityWet != 1.0) {
				let j: i32 = 0;
				for (; j + 4 <= tileLen; j += 4) {
					const off = <usize>j << 2;
					const v = f32x4.mul(v128.load(basePtr + off), vUnity);
					v128.store(basePtr + off, v);
					if (applyClamp != 0 && v128.any_true(f32x4.gt(f32x4.abs(v), vClampLim))) needsSlowClamp = 1;
				}
				for (; j < tileLen; j++) {
					const off = <usize>j << 2;
					const v = load<f32>(basePtr + off) * dryPlusUnityWet;
					store<f32>(basePtr + off, v);
					if (applyClamp != 0 && (!isFinite(v) || v > 1.2 || v < -1.2)) needsSlowClamp = 1;
				}
			} else if (applyClamp != 0) {
				let j: i32 = 0;
				for (; j + 4 <= tileLen; j += 4) {
					const off = <usize>j << 2;
					const v = v128.load(basePtr + off);
					if (v128.any_true(f32x4.gt(f32x4.abs(v), vClampLim))) needsSlowClamp = 1;
				}
				for (; j < tileLen; j++) {
					const v = load<f32>(basePtr + (<usize>j << 2));
					if (!isFinite(v) || v > 1.2 || v < -1.2) needsSlowClamp = 1;
				}
			}
		} else {
			let j: i32 = 0;
			for (; j + 4 <= tileLen; j += 4) {
				const off = <usize>j << 2;
				const gr = v128.load(scratchPtr + off);
				const grGain = fastExp2x4(f32x4.mul(gr, vGainScale));
				const totalGain = f32x4.add(vDryMix, f32x4.mul(grGain, vWetMakeup));
				const v = f32x4.mul(v128.load(basePtr + off), totalGain);
				v128.store(basePtr + off, v);
				if (applyClamp != 0 && v128.any_true(f32x4.gt(f32x4.abs(v), vClampLim))) needsSlowClamp = 1;
			}
			for (; j < tileLen; j++) {
				const off = <usize>j << 2;
				const gr = <f64>load<f32>(scratchPtr + off);
				const grGain = gr == 0.0 ? 1.0 : Math.pow(10.0, -gr / 20.0);
				const v = <f32>(<f64>load<f32>(basePtr + off) * (<f64>dryMix + grGain * <f64>wetMakeup));
				store<f32>(basePtr + off, v);
				if (applyClamp != 0 && (!isFinite(v) || v > 1.2 || v < -1.2)) needsSlowClamp = 1;
			}
		}

		if (needsSlowClamp != 0) {
			for (let j: i32 = 0; j < tileLen; j++) {
				const off = <usize>j << 2;
				const v = <f64>load<f32>(basePtr + off);
				if (!isFinite(v)) store<f32>(basePtr + off, 0.0);
				else if (v > 1.2 || v < -1.2) store<f32>(basePtr + off, <f32>Math.tanh(v));
			}
		}
	}
	return envelopeDb;
}
