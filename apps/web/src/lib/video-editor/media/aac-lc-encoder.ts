/**
 * Fast, flat-array ISO/IEC 13818-7 / 14496-3 AAC-LC encoder (mono and stereo).
 *
 * Uses radix-2 N/4-point FFT MDCTs with long/short window switching (KBD and Sine),
 * a 49-band Bark psychoacoustic model with M/S stereo, closed-form perceptual
 * scalefactor shaping, fast binary-search rate control with bit reservoir, and
 * exact 1024-sample encoder delay.
 */

import {
	AAC_SAMPLE_RATES,
	KBD_HALF_1024,
	KBD_HALF_128,
	QUANT_SCALE,
	SF_HUFF_BITS,
	SF_HUFF_CODES,
	SINE_HALF_1024,
	SINE_HALF_128,
	SPECTRAL_HUFF_BITS,
	SPECTRAL_HUFF_CODES,
	SWB_OFFSET_LONG,
	SWB_OFFSET_SHORT
} from './aac-lc-tables';

export const AAC_FRAME_SAMPLES = 1024;
export const WINDOW_ONLY_LONG = 0;
export const WINDOW_LONG_START = 1;
export const WINDOW_EIGHT_SHORT = 2;
export const WINDOW_LONG_STOP = 3;
export const SHAPE_SINE = 0;
export const SHAPE_KBD = 1;

const MAX_QUANT = 8191;
const QUANT_ROUND = 0.4054;
const MAX_SF_DELTA = 60;
const MIN_SF = 0;
const MAX_SF = 255;
const PCM_SCALE = 32768;
const MAX_GROUPS = 8;
const MAX_SFB_LONG = 51;

export interface AacFrameHint {
	/** Force ONLY_LONG_SEQUENCE when transitioning across a copied AAC boundary. */
	forceLong?: boolean;
	/** Override window shape (0 = Sine, 1 = KBD) to match an adjacent copied packet. */
	windowShape?: 0 | 1;
}

export interface AacLcEncoderConfig {
	sampleRate: number;
	numberOfChannels: number;
	bitrate: number;
	adts?: boolean;
}

/** Build the 2-byte ISO 14496-3 AudioSpecificConfig for AAC-LC (objectType=2). */
export function buildAacLcAudioSpecificConfig(
	sampleRate: number,
	numberOfChannels: number
): Uint8Array<ArrayBuffer> {
	const srIdx = AAC_SAMPLE_RATES.indexOf(sampleRate);
	if (srIdx < 0) throw new Error(`Unsupported AAC sample rate: ${sampleRate}`);
	if (numberOfChannels !== 1 && numberOfChannels !== 2) {
		throw new Error(`Unsupported AAC channel count: ${numberOfChannels}`);
	}
	const out = new Uint8Array(2);
	const word = (2 << 11) | (srIdx << 7) | (numberOfChannels << 3);
	out[0] = (word >> 8) & 0xff;
	out[1] = word & 0xff;
	return out;
}

/** Precomputed radix-2 complex FFT plan of power-of-two size `n` (with specialized stages 2 and 4). */
class FftPlan {
	readonly n: number;
	readonly bitrev: Uint16Array;
	readonly stageTwRe: Float64Array[];
	readonly stageTwIm: Float64Array[];
	readonly preCos: Float64Array;
	readonly preSin: Float64Array;

	constructor(n: number) {
		this.n = n;
		const bits = Math.round(Math.log2(n));
		this.bitrev = new Uint16Array(n);
		for (let i = 0; i < n; i++) {
			let r = 0;
			let x = i;
			for (let b = 0; b < bits; b++) {
				r = (r << 1) | (x & 1);
				x >>= 1;
			}
			this.bitrev[i] = r;
		}
		this.stageTwRe = [];
		this.stageTwIm = [];
		for (let len = 8; len <= n; len <<= 1) {
			const half = len >> 1;
			const tr = new Float64Array(half);
			const ti = new Float64Array(half);
			const angStep = (-2 * Math.PI) / len;
			for (let j = 0; j < half; j++) {
				const angle = angStep * j;
				tr[j] = Math.cos(angle);
				ti[j] = Math.sin(angle);
			}
			this.stageTwRe.push(tr);
			this.stageTwIm.push(ti);
		}
		this.preCos = new Float64Array(n);
		this.preSin = new Float64Array(n);
		const step = -Math.PI / (2 * n);
		for (let i = 0; i < n; i++) {
			const angle = step * (i + 0.125);
			this.preCos[i] = Math.cos(angle);
			this.preSin[i] = Math.sin(angle);
		}
	}

	/** Forward length-`4*n` MDCT producing `2*n` spectral coefficients in `out`. */
	mdct(
		xw: Float64Array,
		re: Float64Array,
		im: Float64Array,
		folded: Float64Array,
		out: Float64Array,
		outOffset: number
	): void {
		const q = this.n;
		const m = q << 1;
		const q3 = m + q;
		const { preCos, preSin, bitrev, stageTwRe, stageTwIm } = this;
		for (let i = 0; i < q; i++) {
			folded[i] = -xw[q3 - 1 - i]! - xw[q3 + i]!;
			folded[q + i] = xw[i]! - xw[m - 1 - i]!;
		}
		// Fused pre-rotation and bit-reversal permutation
		for (let j = 0; j < q; j++) {
			const a = folded[j << 1]!;
			const b = folded[m - 1 - (j << 1)]!;
			const c = preCos[j]!;
			const s = preSin[j]!;
			const dst = bitrev[j]!;
			re[dst] = a * c - b * s;
			im[dst] = a * s + b * c;
		}
		// Stage len = 2 (twiddle = 1)
		for (let i = 0; i < q; i += 2) {
			const r0 = re[i]!;
			const i0 = im[i]!;
			const r1 = re[i + 1]!;
			const i1 = im[i + 1]!;
			re[i] = r0 + r1;
			im[i] = i0 + i1;
			re[i + 1] = r0 - r1;
			im[i + 1] = i0 - i1;
		}
		// Stage len = 4 (twiddles = 1, -i)
		for (let i = 0; i < q; i += 4) {
			const r0 = re[i]!;
			const i0 = im[i]!;
			const r2 = re[i + 2]!;
			const i2 = im[i + 2]!;
			re[i] = r0 + r2;
			im[i] = i0 + i2;
			re[i + 2] = r0 - r2;
			im[i + 2] = i0 - i2;
			const r1 = re[i + 1]!;
			const i1 = im[i + 1]!;
			const r3 = re[i + 3]!;
			const i3 = im[i + 3]!;
			re[i + 1] = r1 + i3;
			im[i + 1] = i1 - r3;
			re[i + 3] = r1 - i3;
			im[i + 3] = i1 + r3;
		}
		// Stages len = 8..q with contiguous stage twiddles
		let stage = 0;
		for (let len = 8; len <= q; len <<= 1, stage++) {
			const half = len >> 1;
			const twRe = stageTwRe[stage]!;
			const twIm = stageTwIm[stage]!;
			for (let i = 0; i < q; i += len) {
				// j = 0: twiddle = (1, 0)
				const r0 = re[i]!;
				const i0 = im[i]!;
				const rh = re[i + half]!;
				const ih = im[i + half]!;
				re[i] = r0 + rh;
				im[i] = i0 + ih;
				re[i + half] = r0 - rh;
				im[i + half] = i0 - ih;
				for (let j = 1; j < half; j++) {
					const wr = twRe[j]!;
					const wi = twIm[j]!;
					const i1 = i + j;
					const i2 = i1 + half;
					const tr = re[i2]! * wr - im[i2]! * wi;
					const ti = re[i2]! * wi + im[i2]! * wr;
					re[i2] = re[i1]! - tr;
					im[i2] = im[i1]! - ti;
					re[i1] = re[i1]! + tr;
					im[i1] = im[i1]! + ti;
				}
			}
		}
		for (let r = 0; r < q; r++) {
			const c = preCos[r]!;
			const s = preSin[r]!;
			const tr = re[r]! * c - im[r]! * s;
			const ti = re[r]! * s + im[r]! * c;
			out[outOffset + (r << 1)] = 2 * tr;
			out[outOffset + m - 1 - (r << 1)] = -2 * ti;
		}
	}
}

const FFT_512 = new FftPlan(512);
const FFT_64 = new FftPlan(64);

/** Flat grow-free bit writer into a preallocated Uint8Array. */
class BitWriter {
	readonly buf = new Uint8Array(8192);
	private bytePos = 0;
	private bitBuf = 0;
	private bitCount = 0;

	reset(): void {
		this.bytePos = 0;
		this.bitBuf = 0;
		this.bitCount = 0;
	}

	write(bits: number, count: number): void {
		let v = bits;
		let c = count;
		while (c > 0) {
			const room = 32 - this.bitCount;
			if (c < room) {
				this.bitBuf = (this.bitBuf << c) | (v & ((1 << c) - 1));
				this.bitCount += c;
				return;
			}
			const take = room;
			c -= take;
			const chunk = (v >>> c) & (take === 32 ? 0xffffffff : (1 << take) - 1);
			this.bitBuf = take === 32 ? chunk : (this.bitBuf << take) | chunk;
			this.buf[this.bytePos++] = (this.bitBuf >>> 24) & 0xff;
			this.buf[this.bytePos++] = (this.bitBuf >>> 16) & 0xff;
			this.buf[this.bytePos++] = (this.bitBuf >>> 8) & 0xff;
			this.buf[this.bytePos++] = this.bitBuf & 0xff;
			this.bitBuf = 0;
			this.bitCount = 0;
			v &= (1 << c) - 1;
		}
	}

	flushToBytes(): Uint8Array<ArrayBuffer> {
		while (this.bitCount >= 8) {
			this.bitCount -= 8;
			this.buf[this.bytePos++] = (this.bitBuf >>> this.bitCount) & 0xff;
		}
		if (this.bitCount > 0) {
			this.buf[this.bytePos++] = (this.bitBuf << (8 - this.bitCount)) & 0xff;
			this.bitCount = 0;
		}
		this.bitBuf = 0;
		return this.buf.slice(0, this.bytePos);
	}
}

function athDb(freqHz: number): number {
	const fk = Math.max(0.02, freqHz * 0.001);
	return (
		3.64 * Math.pow(fk, -0.8) -
		6.5 * Math.exp(-0.6 * (fk - 3.3) * (fk - 3.3)) +
		0.001 * Math.pow(fk, 4)
	);
}

function hzToBark(freqHz: number): number {
	const fk = freqHz * 0.001;
	return 13 * Math.atan(0.76 * fk) + 3.5 * Math.atan((fk / 7.5) * (fk / 7.5));
}

interface BandPsyTables {
	ath: Float64Array;
	selfMask: Float64Array;
	upSpread: Float64Array;
	downSpread: Float64Array;
}

function buildBandTables(swb: Uint16Array, sampleRate: number, frameBins: number): BandPsyTables {
	const numBands = swb.length - 1;
	const ath = new Float64Array(numBands);
	const selfMask = new Float64Array(numBands);
	const bark = new Float64Array(numBands);
	const binHz = sampleRate / (2 * frameBins);
	// Full-scale single-bin MDCT energy is around (PCM_SCALE * frameBins)^2 / 2.
	const fullScaleBinE = PCM_SCALE * PCM_SCALE * frameBins * frameBins * 0.25;
	for (let b = 0; b < numBands; b++) {
		const lo = swb[b]!;
		const hi = swb[b + 1]!;
		const width = hi - lo;
		const centerHz = (lo + hi) * 0.5 * binHz;
		bark[b] = hzToBark(centerHz);
		// Cap ATH rise at high frequencies so 12-19 kHz detail is preserved at 192 kbps
		const db = Math.min(18, Math.max(-8, athDb(centerHz)));
		ath[b] = Math.pow(10, (db - 114) / 10) * fullScaleBinE * (width / frameBins);
		// Perceptual self-masking curve: finest in 0..6 kHz where hearing is most acute,
		// gently tapering above 10 kHz while keeping 16-20 kHz clean at 192 kbps.
		const maskDb =
			centerHz < 1200
				? -48
				: centerHz < 5000
					? -48 + ((centerHz - 1200) / 3800) * 8
					: centerHz < 11000
						? -40 + ((centerHz - 5000) / 6000) * 6
						: centerHz < 16000
							? -34 + ((centerHz - 11000) / 5000) * 6
							: -28 + Math.min(4, ((centerHz - 16000) / 4000) * 4);
		selfMask[b] = Math.pow(10, maskDb / 10);
	}
	const upSpread = new Float64Array(numBands);
	const downSpread = new Float64Array(numBands);
	for (let b = 1; b < numBands; b++) {
		const dBark = Math.max(0.05, bark[b]! - bark[b - 1]!);
		// Bark spreading slopes (~22 dB/Bark upward, ~32 dB/Bark downward)
		upSpread[b] = Math.pow(10, -2.2 * dBark);
		downSpread[b] = Math.pow(10, -3.2 * dBark);
	}
	return { ath, selfMask, upSpread, downSpread };
}

const ESCAPE_BITS_LUT = Uint8Array.from({ length: MAX_QUANT + 1 }, (_, v) => {
	if (v < 16) return 0;
	let n = 4;
	while (v >= 1 << (n + 1)) n++;
	return (n << 1) - 3;
});

function writeEscape(bw: BitWriter, absVal: number): void {
	let n = 4;
	while (absVal >= 1 << (n + 1)) n++;
	const prefixOnes = n - 4;
	if (prefixOnes > 0) bw.write((1 << prefixOnes) - 1, prefixOnes);
	bw.write(0, 1);
	bw.write(absVal - (1 << n), n);
}

/** Bit count of a quantized band (unsigned magnitudes in `aq`, signs in `sp`) under codebook `cb` (1..11). */
function bandCodebookBits(
	aq: Int16Array,
	sp: Float64Array,
	bandStart: number,
	bandWidth: number,
	groupLen: number,
	winStride: number,
	cb: number
): number {
	const bitsTbl = SPECTRAL_HUFF_BITS[cb]!;
	let total = 0;
	if (cb <= 2) {
		for (let w = 0; w < groupLen; w++) {
			const base = w * winStride + bandStart;
			const end = base + bandWidth;
			for (let i = base; i < end; i += 4) {
				const q0 = aq[i]!;
				const q1 = aq[i + 1]!;
				const q2 = aq[i + 2]!;
				const q3 = aq[i + 3]!;
				const s0 = q0 === 0 ? 1 : sp[i]! < 0 ? 0 : 2;
				const s1 = q1 === 0 ? 1 : sp[i + 1]! < 0 ? 0 : 2;
				const s2 = q2 === 0 ? 1 : sp[i + 2]! < 0 ? 0 : 2;
				const s3 = q3 === 0 ? 1 : sp[i + 3]! < 0 ? 0 : 2;
				total += bitsTbl[s0 * 27 + s1 * 9 + s2 * 3 + s3]!;
			}
		}
		return total;
	}
	if (cb <= 4) {
		for (let w = 0; w < groupLen; w++) {
			const base = w * winStride + bandStart;
			const end = base + bandWidth;
			for (let i = base; i < end; i += 4) {
				const aa = aq[i]!;
				const ab = aq[i + 1]!;
				const ac = aq[i + 2]!;
				const ad = aq[i + 3]!;
				total += bitsTbl[aa * 27 + ab * 9 + ac * 3 + ad]!;
				if (aa) total++;
				if (ab) total++;
				if (ac) total++;
				if (ad) total++;
			}
		}
		return total;
	}
	if (cb <= 6) {
		for (let w = 0; w < groupLen; w++) {
			const base = w * winStride + bandStart;
			const end = base + bandWidth;
			for (let i = base; i < end; i += 2) {
				const q0 = aq[i]!;
				const q1 = aq[i + 1]!;
				const s0 = (sp[i]! < 0 ? -q0 : q0) + 4;
				const s1 = (sp[i + 1]! < 0 ? -q1 : q1) + 4;
				total += bitsTbl[s0 * 9 + s1]!;
			}
		}
		return total;
	}
	if (cb <= 8) {
		for (let w = 0; w < groupLen; w++) {
			const base = w * winStride + bandStart;
			const end = base + bandWidth;
			for (let i = base; i < end; i += 2) {
				const aa = aq[i]!;
				const ab = aq[i + 1]!;
				total += bitsTbl[(aa << 3) | ab]!;
				if (aa) total++;
				if (ab) total++;
			}
		}
		return total;
	}
	if (cb <= 10) {
		for (let w = 0; w < groupLen; w++) {
			const base = w * winStride + bandStart;
			const end = base + bandWidth;
			for (let i = base; i < end; i += 2) {
				const aa = aq[i]!;
				const ab = aq[i + 1]!;
				total += bitsTbl[aa * 13 + ab]!;
				if (aa) total++;
				if (ab) total++;
			}
		}
		return total;
	}
	for (let w = 0; w < groupLen; w++) {
		const base = w * winStride + bandStart;
		const end = base + bandWidth;
		for (let i = base; i < end; i += 2) {
			const aa = aq[i]!;
			const ab = aq[i + 1]!;
			const ca = aa > 16 ? 16 : aa;
			const cbv = ab > 16 ? 16 : ab;
			total += bitsTbl[ca * 17 + cbv]!;
			if (aa) total++;
			if (ab) total++;
			if (aa >= 16) total += ESCAPE_BITS_LUT[aa]!;
			if (ab >= 16) total += ESCAPE_BITS_LUT[ab]!;
		}
	}
	return total;
}

/** Write quantized coefficients (unsigned magnitudes in `aq`, signs in `sp`) of one band under codebook `cb`. */
function writeBandSpectral(
	bw: BitWriter,
	aq: Int16Array,
	sp: Float64Array,
	bandStart: number,
	bandWidth: number,
	groupLen: number,
	winStride: number,
	cb: number
): void {
	if (cb === 0) return;
	const bitsTbl = SPECTRAL_HUFF_BITS[cb]!;
	const codeTbl = SPECTRAL_HUFF_CODES[cb]!;
	if (cb <= 2) {
		for (let w = 0; w < groupLen; w++) {
			const base = w * winStride + bandStart;
			const end = base + bandWidth;
			for (let i = base; i < end; i += 4) {
				const q0 = aq[i]!;
				const q1 = aq[i + 1]!;
				const q2 = aq[i + 2]!;
				const q3 = aq[i + 3]!;
				const s0 = q0 === 0 ? 1 : sp[i]! < 0 ? 0 : 2;
				const s1 = q1 === 0 ? 1 : sp[i + 1]! < 0 ? 0 : 2;
				const s2 = q2 === 0 ? 1 : sp[i + 2]! < 0 ? 0 : 2;
				const s3 = q3 === 0 ? 1 : sp[i + 3]! < 0 ? 0 : 2;
				const idx = s0 * 27 + s1 * 9 + s2 * 3 + s3;
				bw.write(codeTbl[idx]!, bitsTbl[idx]!);
			}
		}
		return;
	}
	if (cb <= 4) {
		for (let w = 0; w < groupLen; w++) {
			const base = w * winStride + bandStart;
			const end = base + bandWidth;
			for (let i = base; i < end; i += 4) {
				const aa = aq[i]!;
				const ab = aq[i + 1]!;
				const ac = aq[i + 2]!;
				const ad = aq[i + 3]!;
				const idx = aa * 27 + ab * 9 + ac * 3 + ad;
				bw.write(codeTbl[idx]!, bitsTbl[idx]!);
				if (aa) bw.write(sp[i]! < 0 ? 1 : 0, 1);
				if (ab) bw.write(sp[i + 1]! < 0 ? 1 : 0, 1);
				if (ac) bw.write(sp[i + 2]! < 0 ? 1 : 0, 1);
				if (ad) bw.write(sp[i + 3]! < 0 ? 1 : 0, 1);
			}
		}
		return;
	}
	if (cb <= 6) {
		for (let w = 0; w < groupLen; w++) {
			const base = w * winStride + bandStart;
			const end = base + bandWidth;
			for (let i = base; i < end; i += 2) {
				const q0 = aq[i]!;
				const q1 = aq[i + 1]!;
				const idx = ((sp[i]! < 0 ? -q0 : q0) + 4) * 9 + ((sp[i + 1]! < 0 ? -q1 : q1) + 4);
				bw.write(codeTbl[idx]!, bitsTbl[idx]!);
			}
		}
		return;
	}
	if (cb <= 8) {
		for (let w = 0; w < groupLen; w++) {
			const base = w * winStride + bandStart;
			const end = base + bandWidth;
			for (let i = base; i < end; i += 2) {
				const aa = aq[i]!;
				const ab = aq[i + 1]!;
				const idx = (aa << 3) | ab;
				bw.write(codeTbl[idx]!, bitsTbl[idx]!);
				if (aa) bw.write(sp[i]! < 0 ? 1 : 0, 1);
				if (ab) bw.write(sp[i + 1]! < 0 ? 1 : 0, 1);
			}
		}
		return;
	}
	if (cb <= 10) {
		for (let w = 0; w < groupLen; w++) {
			const base = w * winStride + bandStart;
			const end = base + bandWidth;
			for (let i = base; i < end; i += 2) {
				const aa = aq[i]!;
				const ab = aq[i + 1]!;
				const idx = aa * 13 + ab;
				bw.write(codeTbl[idx]!, bitsTbl[idx]!);
				if (aa) bw.write(sp[i]! < 0 ? 1 : 0, 1);
				if (ab) bw.write(sp[i + 1]! < 0 ? 1 : 0, 1);
			}
		}
		return;
	}
	for (let w = 0; w < groupLen; w++) {
		const base = w * winStride + bandStart;
		const end = base + bandWidth;
		for (let i = base; i < end; i += 2) {
			const aa = aq[i]!;
			const ab = aq[i + 1]!;
			const ca = aa > 16 ? 16 : aa;
			const cbv = ab > 16 ? 16 : ab;
			const idx = ca * 17 + cbv;
			bw.write(codeTbl[idx]!, bitsTbl[idx]!);
			if (aa) bw.write(sp[i]! < 0 ? 1 : 0, 1);
			if (ab) bw.write(sp[i + 1]! < 0 ? 1 : 0, 1);
			if (aa >= 16) writeEscape(bw, aa);
			if (ab >= 16) writeEscape(bw, ab);
		}
	}
}

/** Minimum codebook pair start for `maxAbs`; writes result directly to state arrays without allocating. */
function chooseBandCodebookInto(
	state: ChannelState,
	idx: number,
	bandStart: number,
	bandWidth: number,
	groupLen: number,
	winStride: number,
	maxAbs: number,
	exactPair: boolean
): number {
	const aq = state.quant;
	const sp = state.spec;
	if (maxAbs === 0) {
		state.cb[idx] = 0;
		state.bandBits[idx] = 0;
		return 0;
	}
	if (maxAbs > 12) {
		const bits = bandCodebookBits(aq, sp, bandStart, bandWidth, groupLen, winStride, 11);
		state.cb[idx] = 11;
		state.bandBits[idx] = bits;
		return bits;
	}
	const cbLo = maxAbs === 1 ? 1 : maxAbs === 2 ? 3 : maxAbs <= 4 ? 5 : maxAbs <= 7 ? 7 : 9;
	const bLo = bandCodebookBits(aq, sp, bandStart, bandWidth, groupLen, winStride, cbLo);
	if (!exactPair) {
		state.cb[idx] = cbLo;
		state.bandBits[idx] = bLo;
		return bLo;
	}
	const bHi = bandCodebookBits(aq, sp, bandStart, bandWidth, groupLen, winStride, cbLo + 1);
	if (bLo <= bHi) {
		state.cb[idx] = cbLo;
		state.bandBits[idx] = bLo;
		return bLo;
	}
	state.cb[idx] = cbLo + 1;
	state.bandBits[idx] = bHi;
	return bHi;
}

const CB_MAX_LAV = new Int16Array([0, 1, 1, 2, 2, 4, 4, 7, 7, 12, 12, MAX_QUANT]);

class ChannelState {
	readonly pcm = new Float64Array(3072);
	readonly spec = new Float64Array(1024);
	readonly x34 = new Float64Array(1024);
	readonly quant = new Int16Array(1024);
	readonly bandEnergy = new Float64Array(MAX_GROUPS * MAX_SFB_LONG);
	readonly bandSqrtSum = new Float64Array(MAX_GROUPS * MAX_SFB_LONG);
	readonly bandMaxAbs = new Float64Array(MAX_GROUPS * MAX_SFB_LONG);
	readonly bandMinSf = new Int16Array(MAX_GROUPS * MAX_SFB_LONG);
	readonly prevLongEnergy = new Float64Array(MAX_SFB_LONG);
	readonly sfRel = new Int16Array(MAX_GROUPS * MAX_SFB_LONG);
	readonly sf = new Int16Array(MAX_GROUPS * MAX_SFB_LONG);
	readonly cb = new Uint8Array(MAX_GROUPS * MAX_SFB_LONG);
	readonly bandBits = new Int32Array(MAX_GROUPS * MAX_SFB_LONG);
	readonly bandMaxQ = new Int16Array(MAX_GROUPS * MAX_SFB_LONG);
	globalGain = 128;
	hpEnergyAvg = 1e-6;
	hpPrev = 0;
}

export class AacLcEncoder {
	readonly sampleRate: number;
	readonly numberOfChannels: number;
	readonly bitrate: number;
	readonly adts: boolean;
	readonly srIndex: number;
	readonly audioSpecificConfig: Uint8Array<ArrayBuffer>;

	private readonly swbLong: Uint16Array;
	private readonly swbShort: Uint16Array;
	private readonly maxSfbLong: number;
	private readonly maxSfbShort: number;
	private readonly psyLong: BandPsyTables;
	private readonly psyShort: BandPsyTables;
	private readonly channels: ChannelState[];

	private readonly xw = new Float64Array(2048);
	private readonly folded = new Float64Array(1024);
	private readonly fftRe = new Float64Array(512);
	private readonly fftIm = new Float64Array(512);
	private readonly spread = new Float64Array(MAX_SFB_LONG);
	private readonly spreadR = new Float64Array(MAX_SFB_LONG);
	private readonly msUsed = new Uint8Array(MAX_GROUPS * MAX_SFB_LONG);
	private readonly groupLens = new Uint8Array(MAX_GROUPS);
	private readonly groupStarts = new Uint8Array(MAX_GROUPS);
	private readonly subEnergy = new Float64Array(8);
	private readonly bw = new BitWriter();
	private readonly adtsHeader = new Uint8Array(7);

	private prevWindowSeq = WINDOW_ONLY_LONG;
	// ISO 13818-7 decoder starts with prev_window_shape = 0 (Sine) before frame 0.
	private prevWindowShape: 0 | 1 = SHAPE_SINE;
	private currIsShort = false;
	private hasLookahead = false;
	private pendingHint: AacFrameHint | undefined;
	private blocksFed = 0;
	private lastDeltaLong = 0;
	private lastDeltaShort = 0;
	private lastSlope = 240;

	private readonly avgFrameBits: number;
	private readonly maxFrameBits: number;
	private readonly maxReservoir: number;
	private reservoir: number;

	constructor(config: AacLcEncoderConfig) {
		this.sampleRate = config.sampleRate;
		this.numberOfChannels = config.numberOfChannels;
		this.bitrate = config.bitrate;
		this.adts = config.adts === true;
		this.srIndex = AAC_SAMPLE_RATES.indexOf(config.sampleRate);
		if (this.srIndex < 0) throw new Error(`Unsupported AAC sample rate: ${config.sampleRate}`);
		if (config.numberOfChannels !== 1 && config.numberOfChannels !== 2) {
			throw new Error(`Unsupported AAC channel count: ${config.numberOfChannels}`);
		}
		this.audioSpecificConfig = buildAacLcAudioSpecificConfig(
			config.sampleRate,
			config.numberOfChannels
		);
		this.swbLong = SWB_OFFSET_LONG[this.srIndex]!;
		this.swbShort = SWB_OFFSET_SHORT[this.srIndex]!;

		const bpsPerCh = config.bitrate / config.numberOfChannels;
		const cutoffHz =
			bpsPerCh >= 90_000
				? Math.min(20_200, config.sampleRate * 0.45)
				: bpsPerCh >= 60_000
					? Math.min(17_000, config.sampleRate * 0.41)
					: Math.min(14_000, config.sampleRate * 0.36);
		this.maxSfbLong = this.bandCountForCutoff(this.swbLong, cutoffHz, 1024);
		this.maxSfbShort = this.bandCountForCutoff(this.swbShort, cutoffHz, 128);
		this.psyLong = buildBandTables(this.swbLong, config.sampleRate, 1024);
		this.psyShort = buildBandTables(this.swbShort, config.sampleRate, 128);
		this.channels = Array.from({ length: config.numberOfChannels }, () => new ChannelState());

		this.avgFrameBits = (config.bitrate * AAC_FRAME_SAMPLES) / config.sampleRate;
		this.maxFrameBits = Math.min(
			6144 * config.numberOfChannels - 64,
			Math.max(Math.round(this.avgFrameBits * 1.9), Math.round(this.avgFrameBits + 1200))
		);
		this.maxReservoir = Math.max(
			0,
			Math.min(5000 * config.numberOfChannels, this.maxFrameBits - Math.round(this.avgFrameBits))
		);
		this.reservoir = Math.round(this.maxReservoir * 0.5);

		if (this.adts) this.initAdtsTemplate();
	}

	private bandCountForCutoff(swb: Uint16Array, cutoffHz: number, bins: number): number {
		const maxBin = Math.round((cutoffHz * 2 * bins) / this.sampleRate);
		let count = swb.length - 1;
		while (count > 1 && swb[count - 1]! >= maxBin) count--;
		return count;
	}

	private initAdtsTemplate(): void {
		const h = this.adtsHeader;
		const profile = 1;
		h[0] = 0xff;
		h[1] = 0xf1;
		h[2] = ((profile & 3) << 6) | ((this.srIndex & 0xf) << 2) | ((this.numberOfChannels >> 2) & 1);
		h[3] = (this.numberOfChannels & 3) << 6;
		h[4] = 0;
		h[5] = 0x1f;
		h[6] = 0xfc;
	}

	/**
	 * Feed 1024 planar float32 samples per channel (scaled [-1, 1]).
	 * Returns an encoded AAC frame once the 1-frame lookahead is primed, or null for the first call.
	 */
	encodeBlock(
		planes: readonly Float32Array[],
		offset: number,
		hint?: AacFrameHint
	): Uint8Array<ArrayBuffer> | null {
		for (let ch = 0; ch < this.numberOfChannels; ch++) {
			const pcm = this.channels[ch]!.pcm;
			pcm.copyWithin(0, 1024, 3072);
			const src = planes[ch]!;
			for (let i = 0; i < 1024; i++) pcm[2048 + i] = src[offset + i]! * PCM_SCALE;
		}
		this.blocksFed++;
		if (!this.hasLookahead) {
			this.hasLookahead = true;
			this.pendingHint = hint;
			return null;
		}
		const packet = this.encodeBufferedFrame(this.pendingHint, hint);
		this.pendingHint = hint;
		return packet;
	}

	/** Flush remaining buffered frame(s) so total emitted packets equals blocksFed + 1. */
	flush(lastHint?: AacFrameHint): Uint8Array<ArrayBuffer>[] {
		if (!this.hasLookahead) return [];
		const out: Uint8Array<ArrayBuffer>[] = [];
		for (let step = 0; step < 2; step++) {
			for (let ch = 0; ch < this.numberOfChannels; ch++) {
				const pcm = this.channels[ch]!.pcm;
				pcm.copyWithin(0, 1024, 3072);
				pcm.fill(0, 2048, 3072);
			}
			const hint = step === 0 ? this.pendingHint : lastHint;
			const nextHint = step === 0 ? lastHint : { forceLong: true };
			out.push(this.encodeBufferedFrame(hint, nextHint));
			this.pendingHint = nextHint;
		}
		this.reset();
		return out;
	}

	reset(): void {
		for (const ch of this.channels) {
			ch.pcm.fill(0);
			ch.prevLongEnergy.fill(0);
			ch.hpEnergyAvg = 1e-6;
			ch.hpPrev = 0;
		}
		this.prevWindowSeq = WINDOW_ONLY_LONG;
		this.prevWindowShape = SHAPE_SINE;
		this.currIsShort = false;
		this.hasLookahead = false;
		this.pendingHint = undefined;
		this.blocksFed = 0;
		this.lastDeltaLong = 0;
		this.lastDeltaShort = 0;
		this.lastSlope = 120 * this.numberOfChannels;
		this.reservoir = Math.round(this.maxReservoir * 0.5);
	}

	/** Detect sharp transients in lookahead block [1536..2560) using high-passed 128-sample energy. */
	private detectTransientInNext(): boolean {
		let transient = false;
		for (let ch = 0; ch < this.numberOfChannels; ch++) {
			const state = this.channels[ch]!;
			const pcm = state.pcm;
			let prev = state.hpPrev;
			let avg = state.hpEnergyAvg;
			for (let b = 0; b < 8; b++) {
				const base = 1536 + (b << 7);
				let e = 0;
				for (let i = 0; i < 128; i++) {
					const s = pcm[base + i]!;
					const d = s - prev;
					prev = s;
					e += d * d;
				}
				this.subEnergy[b] = e;
				if (e > 22 * avg && e > 5e5) transient = true;
				avg = avg * 0.75 + e * 0.25 + 1e-6;
			}
			state.hpPrev = prev;
			state.hpEnergyAvg = avg;
		}
		return transient;
	}

	private encodeBufferedFrame(
		hint: AacFrameHint | undefined,
		nextHint: AacFrameHint | undefined
	): Uint8Array<ArrayBuffer> {
		const forceLong = hint?.forceLong === true;
		const nextForceLong = nextHint?.forceLong === true;
		const nextIsShort = !nextForceLong && this.detectTransientInNext();
		const isShort = !forceLong && this.currIsShort;

		let winSeq: number;
		if (isShort) {
			winSeq = WINDOW_EIGHT_SHORT;
		} else if (
			this.prevWindowSeq === WINDOW_EIGHT_SHORT ||
			this.prevWindowSeq === WINDOW_LONG_START
		) {
			winSeq = nextIsShort ? WINDOW_EIGHT_SHORT : WINDOW_LONG_STOP;
		} else {
			winSeq = nextIsShort ? WINDOW_LONG_START : WINDOW_ONLY_LONG;
		}
		if (forceLong && winSeq === WINDOW_EIGHT_SHORT) winSeq = WINDOW_LONG_STOP;

		const winShape: 0 | 1 =
			hint?.windowShape !== undefined
				? hint.windowShape
				: winSeq === WINDOW_EIGHT_SHORT || winSeq === WINDOW_LONG_START
					? SHAPE_SINE
					: SHAPE_KBD;

		const prevLongWin = this.prevWindowShape === SHAPE_KBD ? KBD_HALF_1024 : SINE_HALF_1024;
		const currLongWin = winShape === SHAPE_KBD ? KBD_HALF_1024 : SINE_HALF_1024;
		const prevShortWin = this.prevWindowShape === SHAPE_KBD ? KBD_HALF_128 : SINE_HALF_128;
		const currShortWin = winShape === SHAPE_KBD ? KBD_HALF_128 : SINE_HALF_128;

		// Detect identical L/R frames (dual-mono voice/podcast in stereo timeline) to halve MDCT & psy work.
		let stereoIdentical = false;
		if (this.numberOfChannels === 2) {
			const pcmL = this.channels[0]!.pcm;
			const pcmR = this.channels[1]!.pcm;
			stereoIdentical = true;
			for (let i = 0; i < 2048; i++) {
				if (pcmL[i] !== pcmR[i]) {
					stereoIdentical = false;
					break;
				}
			}
		}

		// 1. Window + MDCT per channel
		const xw = this.xw;
		const mdctChannels = stereoIdentical ? 1 : this.numberOfChannels;
		for (let ch = 0; ch < mdctChannels; ch++) {
			const state = this.channels[ch]!;
			const pcm = state.pcm;
			if (winSeq === WINDOW_EIGHT_SHORT) {
				for (let w = 0; w < 8; w++) {
					const base = 448 + (w << 7);
					const leftWin = w === 0 ? prevShortWin : currShortWin;
					for (let i = 0; i < 128; i++) {
						xw[i] = pcm[base + i]! * leftWin[i]!;
						xw[128 + i] = pcm[base + 128 + i]! * currShortWin[127 - i]!;
					}
					FFT_64.mdct(xw, this.fftRe, this.fftIm, this.folded, state.spec, w << 7);
				}
			} else {
				if (winSeq === WINDOW_ONLY_LONG) {
					for (let i = 0; i < 1024; i++) {
						xw[i] = pcm[i]! * prevLongWin[i]!;
						xw[1024 + i] = pcm[1024 + i]! * currLongWin[1023 - i]!;
					}
				} else if (winSeq === WINDOW_LONG_START) {
					for (let i = 0; i < 1024; i++) xw[i] = pcm[i]! * prevLongWin[i]!;
					for (let i = 0; i < 448; i++) xw[1024 + i] = pcm[1024 + i]!;
					for (let i = 0; i < 128; i++) xw[1472 + i] = pcm[1472 + i]! * currShortWin[127 - i]!;
					xw.fill(0, 1600, 2048);
				} else {
					xw.fill(0, 0, 448);
					for (let i = 0; i < 128; i++) xw[448 + i] = pcm[448 + i]! * prevShortWin[i]!;
					for (let i = 0; i < 448; i++) xw[576 + i] = pcm[576 + i]!;
					for (let i = 0; i < 1024; i++) xw[1024 + i] = pcm[1024 + i]! * currLongWin[1023 - i]!;
				}
				FFT_512.mdct(xw, this.fftRe, this.fftIm, this.folded, state.spec, 0);
			}
		}

		// 2. Short-window grouping
		let numGroups = 1;
		let groupingBits = 0;
		this.groupStarts[0] = 0;
		this.groupLens[0] = winSeq === WINDOW_EIGHT_SHORT ? 8 : 1;
		if (winSeq === WINDOW_EIGHT_SHORT) {
			const eWin = this.subEnergy;
			for (let w = 0; w < 8; w++) {
				let e = 0;
				const off = w << 7;
				for (let ch = 0; ch < mdctChannels; ch++) {
					const sp = this.channels[ch]!.spec;
					for (let i = 0; i < 128; i++) {
						const v = sp[off + i]!;
						e += v * v;
					}
				}
				if (stereoIdentical) e *= 2;
				eWin[w] = e + 1;
			}
			numGroups = 1;
			this.groupStarts[0] = 0;
			this.groupLens[0] = 1;
			let groupRefE = eWin[0]!;
			for (let w = 1; w < 8; w++) {
				const ratio = eWin[w]! / groupRefE;
				if (ratio >= 0.4 && ratio <= 2.5) {
					this.groupLens[numGroups - 1]!++;
					groupingBits |= 1 << (7 - w);
				} else {
					this.groupStarts[numGroups] = w;
					this.groupLens[numGroups] = 1;
					numGroups++;
					groupRefE = eWin[w]!;
				}
			}
		}

		const isEightShort = winSeq === WINDOW_EIGHT_SHORT;
		const swb = isEightShort ? this.swbShort : this.swbLong;
		const maxSfb = isEightShort ? this.maxSfbShort : this.maxSfbLong;
		const winStride = isEightShort ? 128 : 1024;
		const psy = isEightShort ? this.psyShort : this.psyLong;

		// 3. M/S stereo decision per (group, sfb)
		let msMaskPresent = 0;
		if (this.numberOfChannels === 2) {
			if (stereoIdentical) {
				// M = (L + L)/2 = L (already in spec[0]), S = 0 across all bands (ms_mask_present = 2).
				msMaskPresent = 2;
				this.msUsed.fill(1, 0, numGroups * maxSfb);
				this.channels[1]!.spec.fill(0);
			} else {
				const spL = this.channels[0]!.spec;
				const spR = this.channels[1]!.spec;
				let msOnCount = 0;
				let msTotal = 0;
				for (let g = 0; g < numGroups; g++) {
					const gStart = this.groupStarts[g]!;
					const gLen = this.groupLens[g]!;
					for (let sfb = 0; sfb < maxSfb; sfb++) {
						const bStart = swb[sfb]!;
						const bEnd = swb[sfb + 1]!;
						let normLR = 0;
						let normMS = 0;
						for (let w = 0; w < gLen; w++) {
							const off = (gStart + w) * winStride;
							for (let i = bStart; i < bEnd; i++) {
								const l = spL[off + i]!;
								const r = spR[off + i]!;
								const m = (l + r) * 0.5;
								const s = (l - r) * 0.5;
								normLR += (l < 0 ? -l : l) + (r < 0 ? -r : r);
								normMS += (m < 0 ? -m : m) + (s < 0 ? -s : s);
							}
						}
						const useMs = normMS < normLR * 0.94 ? 1 : 0;
						this.msUsed[g * maxSfb + sfb] = useMs;
						if (useMs) {
							msOnCount++;
							for (let w = 0; w < gLen; w++) {
								const off = (gStart + w) * winStride;
								for (let i = bStart; i < bEnd; i++) {
									const l = spL[off + i]!;
									const r = spR[off + i]!;
									spL[off + i] = (l + r) * 0.5;
									spR[off + i] = (l - r) * 0.5;
								}
							}
						}
						msTotal++;
					}
				}
				msMaskPresent = msOnCount === 0 ? 0 : msOnCount === msTotal ? 2 : 1;
			}
		}

		// 4. Psychoacoustic band thresholds + x^(3/4) precompute + closed-form relative scalefactors
		let totalComplexity = 0;
		const totalBandSlots = numGroups * maxSfb;
		// First pass: band energy, sqrtSum, maxAbs, bandMinSf, and per-channel spreading
		for (let ch = 0; ch < mdctChannels; ch++) {
			const state = this.channels[ch]!;
			const sp = state.spec;
			const x34 = state.x34;
			for (let g = 0; g < numGroups; g++) {
				const gStart = this.groupStarts[g]!;
				const gLen = this.groupLens[g]!;
				const gOff = g * maxSfb;
				for (let sfb = 0; sfb < maxSfb; sfb++) {
					const bStart = swb[sfb]!;
					const bEnd = swb[sfb + 1]!;
					let energy = 0;
					let sqrtSum = 0;
					let maxAbs = 0;
					for (let w = 0; w < gLen; w++) {
						const off = (gStart + w) * winStride;
						for (let i = bStart; i < bEnd; i++) {
							const v = sp[off + i]!;
							const a = v < 0 ? -v : v;
							const sq = Math.sqrt(a);
							x34[off + i] = Math.sqrt(a * sq);
							energy += v * v;
							sqrtSum += sq;
							if (a > maxAbs) maxAbs = a;
						}
					}
					const idx = gOff + sfb;
					state.bandEnergy[idx] = energy;
					state.bandSqrtSum[idx] = sqrtSum;
					state.bandMaxAbs[idx] = maxAbs;
					// Minimum sf that keeps max(|q|) <= 8191: sf >= 100 + 4*log2(maxAbs) - 69.2
					state.bandMinSf[idx] =
						maxAbs > 1e-9 ? Math.max(MIN_SF, Math.ceil(30.8 + 4 * Math.log2(maxAbs))) : MIN_SF;
				}
			}
		}
		if (stereoIdentical) {
			const side = this.channels[1]!;
			side.bandEnergy.fill(0, 0, totalBandSlots);
			side.bandSqrtSum.fill(0, 0, totalBandSlots);
			side.bandMaxAbs.fill(0, 0, totalBandSlots);
			side.bandMinSf.fill(MIN_SF, 0, totalBandSlots);
			side.sfRel.fill(32000, 0, totalBandSlots);
			if (!isEightShort) side.prevLongEnergy.fill(0, 0, maxSfb);
		}

		// Second pass: spreading + joint M/S threshold + closed-form equal-NMR scalefactors
		const usePreEchoGuard = winSeq === WINDOW_ONLY_LONG && this.prevWindowSeq === WINDOW_ONLY_LONG;
		for (let g = 0; g < numGroups; g++) {
			const gLen = this.groupLens[g]!;
			const gOff = g * maxSfb;
			for (let ch = 0; ch < mdctChannels; ch++) {
				const state = this.channels[ch]!;
				const dst = ch === 0 ? this.spread : this.spreadR;
				dst[0] = state.bandEnergy[gOff]!;
				for (let sfb = 1; sfb < maxSfb; sfb++) {
					dst[sfb] = state.bandEnergy[gOff + sfb]! + dst[sfb - 1]! * psy.upSpread[sfb]!;
				}
				for (let sfb = maxSfb - 2; sfb >= 0; sfb--) {
					dst[sfb] = dst[sfb]! + dst[sfb + 1]! * psy.downSpread[sfb + 1]!;
				}
				for (let sfb = 0; sfb < maxSfb; sfb++) {
					const idx = gOff + sfb;
					const e = state.bandEnergy[idx]!;
					let thr = Math.max(psy.ath[sfb]! * gLen, dst[sfb]! * psy.selfMask[sfb]!);
					if (
						usePreEchoGuard &&
						e > state.prevLongEnergy[sfb]! * 8 &&
						state.prevLongEnergy[sfb]! > 0
					) {
						const floor = Math.max(thr * 0.0625, psy.ath[sfb]!, state.prevLongEnergy[sfb]! * 0.05);
						if (floor < thr) thr = floor;
					}
					if (!isEightShort) state.prevLongEnergy[sfb] = e;
					dst[sfb] = thr;
				}
			}
			// For M/S bands, L = M+S and R = M-S share additive distortion D_M + D_S,
			// so matching M and S thresholds prevents a quiet Side channel from stealing bits from Mid.
			if (!stereoIdentical && this.numberOfChannels === 2 && msMaskPresent !== 0) {
				for (let sfb = 0; sfb < maxSfb; sfb++) {
					if (this.msUsed[gOff + sfb]) {
						const joint = Math.max(this.spread[sfb]!, this.spreadR[sfb]!);
						this.spread[sfb] = joint;
						this.spreadR[sfb] = joint;
					}
				}
			}
			for (let ch = 0; ch < mdctChannels; ch++) {
				const state = this.channels[ch]!;
				const thrArr = ch === 0 ? this.spread : this.spreadR;
				let minRel = 10000;
				for (let sfb = 0; sfb < maxSfb; sfb++) {
					const idx = gOff + sfb;
					const e = state.bandEnergy[idx]!;
					const thr = thrArr[sfb]!;
					const noiseFloor = psy.ath[sfb]! * gLen * 0.01;
					if (e > noiseFloor && state.bandSqrtSum[idx]! > 1e-9) {
						// D_sfb ~ (4/27) * 2^((3/8)*(sf - 100)) * sum(sqrt(|X|))
						const sfOpt = Math.round(
							100 + (8 / 3) * Math.log2((6.75 * thr) / state.bandSqrtSum[idx]!)
						);
						state.sfRel[idx] = sfOpt;
						if (e > thr && sfOpt < minRel) minRel = sfOpt;
						if (e > thr) totalComplexity += Math.log2(e / thr + 1);
					} else {
						state.sfRel[idx] = 32000;
					}
				}
				if (minRel < 10000) {
					const maxAllowedRel = minRel + 56;
					for (let sfb = 0; sfb < maxSfb; sfb++) {
						const idx = gOff + sfb;
						if (state.sfRel[idx]! < 30000 && state.sfRel[idx]! > maxAllowedRel) {
							state.sfRel[idx] = maxAllowedRel;
						}
					}
				}
			}
		}

		// 5. Frame bit budget using bit reservoir
		const overheadBits =
			(this.numberOfChannels === 2
				? 12 + (isEightShort ? 14 : 10) + (msMaskPresent === 1 ? numGroups * maxSfb : 0)
				: 7 + (isEightShort ? 14 : 10)) +
			this.numberOfChannels * 12 +
			3;
		let targetBits = this.avgFrameBits;
		if (isEightShort) {
			targetBits = Math.min(this.maxFrameBits, this.avgFrameBits + this.reservoir * 0.6);
		} else if (totalComplexity > 280) {
			targetBits = Math.min(this.maxFrameBits, this.avgFrameBits + this.reservoir * 0.35);
		} else if (this.reservoir < this.maxReservoir * 0.25) {
			targetBits = this.avgFrameBits * 0.88;
		} else if (this.reservoir > this.maxReservoir * 0.85) {
			targetBits = Math.min(
				this.maxFrameBits,
				this.avgFrameBits + (this.reservoir - this.maxReservoir * 0.75) * 0.4
			);
		}
		const maxAllowedBits = Math.min(
			this.maxFrameBits,
			Math.floor(this.avgFrameBits + this.reservoir)
		);
		const targetSpectralBits = Math.max(
			64,
			Math.min(maxAllowedBits, Math.round(targetBits)) - overheadBits
		);

		// 6. Fast secant search on global deltaSf (typically 1-2 evaluations using tracked slope).
		// Each band enforces its own bandMinSf individually inside quantizeAndCount; global
		// minDelta only needs to keep every band's floor within +MAX_SF_DELTA of the lowest
		// band's sf so +-60 DPCM never pulls a loud band below its bandMinSf.
		let minDelta = -120;
		for (let ch = 0; ch < this.numberOfChannels; ch++) {
			const state = this.channels[ch]!;
			for (let g = 0; g < numGroups; g++) {
				const gOff = g * maxSfb;
				let gMinRel = 32000;
				let gMaxMinSf = 0;
				for (let sfb = 0; sfb < maxSfb; sfb++) {
					const idx = gOff + sfb;
					const rel = state.sfRel[idx]!;
					if (rel >= 30000) continue;
					if (rel < gMinRel) gMinRel = rel;
					if (state.bandMinSf[idx]! > gMaxMinSf) gMaxMinSf = state.bandMinSf[idx]!;
				}
				if (gMinRel < 30000) {
					const need = gMaxMinSf - gMinRel - MAX_SF_DELTA;
					if (need > minDelta) minDelta = need;
				}
			}
		}
		const maxAllowedSpectral = Math.max(64, maxAllowedBits - overheadBits);
		const prevDelta = isEightShort ? this.lastDeltaShort : this.lastDeltaLong;
		let d = Math.max(minDelta, Math.min(200, prevDelta));
		let b = this.quantizeAndCount(d, numGroups, maxSfb, swb, winStride, isEightShort, false);
		let lastEvalDelta = d;
		let lo = minDelta;
		let hi = 200;
		let bestDelta = 200;
		let bestBits = -1;
		const consider = (candD: number, candB: number): void => {
			if (candB > maxAllowedSpectral) return;
			if (bestBits < 0) {
				bestDelta = candD;
				bestBits = candB;
				return;
			}
			const candUnder = candB <= targetSpectralBits;
			const bestUnder = bestBits <= targetSpectralBits;
			if (candUnder && (!bestUnder || candB > bestBits)) {
				bestDelta = candD;
				bestBits = candB;
			} else if (!candUnder && !bestUnder && candB < bestBits) {
				bestDelta = candD;
				bestBits = candB;
			}
		};
		consider(d, b);
		if (b <= targetSpectralBits) hi = d - 1;
		else lo = d + 1;

		let slope = this.lastSlope;
		const tol = Math.max(180, Math.round(this.avgFrameBits * 0.075));
		for (let step = 0; step < 3 && lo <= hi; step++) {
			if (
				bestBits >= 0 &&
				bestBits <= maxAllowedSpectral &&
				Math.abs(bestBits - targetSpectralBits) <= tol
			) {
				break;
			}
			const diff = Math.round((b - targetSpectralBits) / slope);
			const est = d + (diff === 0 ? (b > targetSpectralBits ? 1 : -1) : diff);
			const nextD = Math.max(lo, Math.min(hi, est));
			const nextB = this.quantizeAndCount(
				nextD,
				numGroups,
				maxSfb,
				swb,
				winStride,
				isEightShort,
				false
			);
			lastEvalDelta = nextD;
			if (nextD !== d) {
				const measured = (b - nextB) / (nextD - d);
				if (measured > 20 && measured < 1200) {
					slope = slope * 0.5 + measured * 0.5;
					this.lastSlope = this.lastSlope * 0.75 + measured * 0.25;
				}
			}
			d = nextD;
			b = nextB;
			consider(d, b);
			if (b <= targetSpectralBits) hi = d - 1;
			else lo = d + 1;
		}
		// Finish with exact binary search whenever secant did not land within budget/tolerance
		let iter = 0;
		while (
			lo <= hi &&
			iter < 10 &&
			(bestBits < 0 ||
				bestBits > maxAllowedSpectral ||
				Math.abs(bestBits - targetSpectralBits) > tol * 2)
		) {
			iter++;
			const mid = (lo + hi) >> 1;
			b = this.quantizeAndCount(mid, numGroups, maxSfb, swb, winStride, isEightShort, false);
			lastEvalDelta = mid;
			consider(mid, b);
			if (b <= targetSpectralBits) hi = mid - 1;
			else lo = mid + 1;
		}
		if (isEightShort) this.lastDeltaShort = bestDelta;
		else this.lastDeltaLong = bestDelta;

		// Reuse the already-quantized state when bestDelta was the last evaluation.
		if (lastEvalDelta !== bestDelta) {
			this.quantizeAndCount(bestDelta, numGroups, maxSfb, swb, winStride, isEightShort, false);
		}
		this.mergeSections(numGroups, maxSfb, swb, winStride, isEightShort);

		// 7. Pack ISO 14496-3 raw_data_block
		const bw = this.bw;
		bw.reset();
		if (this.numberOfChannels === 1) {
			bw.write(0, 3);
			bw.write(0, 4);
			this.writeIcs(
				bw,
				this.channels[0]!,
				false,
				winSeq,
				winShape,
				numGroups,
				groupingBits,
				maxSfb,
				swb,
				winStride,
				isEightShort
			);
		} else {
			bw.write(1, 3);
			bw.write(0, 4);
			bw.write(1, 1);
			this.writeIcsInfo(bw, winSeq, winShape, groupingBits, maxSfb, isEightShort);
			bw.write(msMaskPresent, 2);
			if (msMaskPresent === 1) {
				for (let idx = 0; idx < numGroups * maxSfb; idx++) bw.write(this.msUsed[idx]!, 1);
			}
			this.writeIcs(
				bw,
				this.channels[0]!,
				true,
				winSeq,
				winShape,
				numGroups,
				groupingBits,
				maxSfb,
				swb,
				winStride,
				isEightShort
			);
			this.writeIcs(
				bw,
				this.channels[1]!,
				true,
				winSeq,
				winShape,
				numGroups,
				groupingBits,
				maxSfb,
				swb,
				winStride,
				isEightShort
			);
		}
		bw.write(7, 3);
		const raw = bw.flushToBytes();

		const actualBits = raw.byteLength * 8;
		this.reservoir = Math.max(
			0,
			Math.min(this.maxReservoir, this.reservoir + this.avgFrameBits - actualBits)
		);
		this.prevWindowSeq = winSeq;
		this.prevWindowShape = winShape;
		this.currIsShort = nextIsShort;

		if (!this.adts) return raw;
		const totalLen = 7 + raw.byteLength;
		const adtsFrame = new Uint8Array(totalLen);
		const h = this.adtsHeader;
		h[3] = (h[3]! & 0xfc) | ((totalLen >> 11) & 3);
		h[4] = (totalLen >> 3) & 0xff;
		h[5] = ((totalLen & 7) << 5) | 0x1f;
		adtsFrame.set(h, 0);
		adtsFrame.set(raw, 7);
		return adtsFrame;
	}

	private quantizeAndCount(
		deltaSf: number,
		numGroups: number,
		maxSfb: number,
		swb: Uint16Array,
		winStride: number,
		isEightShort: boolean,
		exactPair: boolean
	): number {
		const sectBitsPerRun = isEightShort ? 7 : 9;
		const sectEsc = isEightShort ? 7 : 31;
		let totalBits = 0;

		for (let ch = 0; ch < this.numberOfChannels; ch++) {
			const state = this.channels[ch]!;
			const x34 = state.x34;
			const aq = state.quant;
			let lastSf = -1;
			let firstActiveSf = 128;

			for (let g = 0; g < numGroups; g++) {
				const gStart = this.groupStarts[g]!;
				const gLen = this.groupLens[g]!;
				const gOff = g * maxSfb;
				let prevCb = -1;
				let runLen = 0;

				for (let sfb = 0; sfb < maxSfb; sfb++) {
					const idx = gOff + sfb;
					const rel = state.sfRel[idx]!;
					const bStart = swb[sfb]!;
					const bEnd = swb[sfb + 1]!;
					const bWidth = bEnd - bStart;

					if (rel >= 30000) {
						state.cb[idx] = 0;
						state.bandBits[idx] = 0;
						state.bandMaxQ[idx] = 0;
						state.sf[idx] = lastSf >= 0 ? lastSf : 128;
					} else {
						let sfVal = rel + deltaSf;
						const minSf = state.bandMinSf[idx]!;
						if (sfVal < minSf) sfVal = minSf;
						if (sfVal > MAX_SF) sfVal = MAX_SF;
						if (lastSf >= 0) {
							if (sfVal > lastSf + MAX_SF_DELTA) sfVal = lastSf + MAX_SF_DELTA;
							else if (sfVal < lastSf - MAX_SF_DELTA) sfVal = lastSf - MAX_SF_DELTA;
						}
						const qScale = QUANT_SCALE[sfVal]!;
						let maxQ = 0;
						if (gLen === 1) {
							const off = gStart * winStride;
							for (let i = off + bStart, end = off + bEnd; i < end; i++) {
								const mag = (x34[i]! * qScale + QUANT_ROUND) | 0;
								const clamped = mag > MAX_QUANT ? MAX_QUANT : mag;
								aq[i] = clamped;
								if (clamped > maxQ) maxQ = clamped;
							}
						} else {
							for (let w = 0; w < gLen; w++) {
								const off = (gStart + w) * winStride;
								for (let i = bStart; i < bEnd; i++) {
									const mag = (x34[off + i]! * qScale + QUANT_ROUND) | 0;
									const clamped = mag > MAX_QUANT ? MAX_QUANT : mag;
									aq[off + i] = clamped;
									if (clamped > maxQ) maxQ = clamped;
								}
							}
						}
						if (maxQ === 0) {
							state.cb[idx] = 0;
							state.bandBits[idx] = 0;
							state.bandMaxQ[idx] = 0;
							state.sf[idx] = lastSf >= 0 ? lastSf : sfVal;
						} else {
							const bits = chooseBandCodebookInto(
								state,
								idx,
								gStart * winStride + bStart,
								bWidth,
								gLen,
								winStride,
								maxQ,
								exactPair
							);
							state.bandMaxQ[idx] = maxQ;
							state.sf[idx] = sfVal;
							totalBits += bits;
							if (lastSf < 0) {
								firstActiveSf = sfVal;
							} else {
								totalBits += SF_HUFF_BITS[sfVal - lastSf + 60]!;
							}
							lastSf = sfVal;
						}
					}

					const cb = state.cb[idx]!;
					if (cb === prevCb) {
						runLen++;
					} else {
						if (prevCb >= 0) {
							totalBits += sectBitsPerRun + Math.floor(runLen / sectEsc) * (isEightShort ? 3 : 5);
						}
						prevCb = cb;
						runLen = 1;
					}
				}
				if (prevCb >= 0) {
					totalBits += sectBitsPerRun + Math.floor(runLen / sectEsc) * (isEightShort ? 3 : 5);
				}
			}
			state.globalGain = firstActiveSf;
		}
		return totalBits;
	}

	private mergeSections(
		numGroups: number,
		maxSfb: number,
		swb: Uint16Array,
		winStride: number,
		isEightShort: boolean
	): void {
		const sectCost = isEightShort ? 7 : 9;
		for (let ch = 0; ch < this.numberOfChannels; ch++) {
			const state = this.channels[ch]!;
			const aq = state.quant;
			const sp = state.spec;
			for (let g = 0; g < numGroups; g++) {
				const gStart = this.groupStarts[g]!;
				const gLen = this.groupLens[g]!;
				const gOff = g * maxSfb;
				for (let sfb = 1; sfb < maxSfb; sfb++) {
					const prevIdx = gOff + sfb - 1;
					const curIdx = gOff + sfb;
					const cbPrev = state.cb[prevIdx]!;
					const cbCur = state.cb[curIdx]!;
					if (cbPrev === cbCur || cbPrev === 0 || cbCur === 0) continue;
					if (state.bandMaxQ[curIdx]! <= CB_MAX_LAV[cbPrev]!) {
						const altBits = bandCodebookBits(
							aq,
							sp,
							gStart * winStride + swb[sfb]!,
							swb[sfb + 1]! - swb[sfb]!,
							gLen,
							winStride,
							cbPrev
						);
						if (altBits - state.bandBits[curIdx]! < sectCost) {
							state.cb[curIdx] = cbPrev;
							state.bandBits[curIdx] = altBits;
						}
					}
				}
			}
		}
	}

	private writeIcsInfo(
		bw: BitWriter,
		winSeq: number,
		winShape: 0 | 1,
		groupingBits: number,
		maxSfb: number,
		isEightShort: boolean
	): void {
		bw.write(0, 1);
		bw.write(winSeq, 2);
		bw.write(winShape, 1);
		if (isEightShort) {
			bw.write(maxSfb, 4);
			bw.write(groupingBits, 7);
		} else {
			bw.write(maxSfb, 6);
			bw.write(0, 1);
		}
	}

	private writeIcs(
		bw: BitWriter,
		state: ChannelState,
		commonWindow: boolean,
		winSeq: number,
		winShape: 0 | 1,
		numGroups: number,
		groupingBits: number,
		maxSfb: number,
		swb: Uint16Array,
		winStride: number,
		isEightShort: boolean
	): void {
		bw.write(state.globalGain & 0xff, 8);
		if (!commonWindow) {
			this.writeIcsInfo(bw, winSeq, winShape, groupingBits, maxSfb, isEightShort);
		}
		const lenBits = isEightShort ? 3 : 5;
		const escVal = isEightShort ? 7 : 31;
		for (let g = 0; g < numGroups; g++) {
			const gOff = g * maxSfb;
			let sfb = 0;
			while (sfb < maxSfb) {
				const cb = state.cb[gOff + sfb]!;
				let len = 1;
				while (sfb + len < maxSfb && state.cb[gOff + sfb + len] === cb) len++;
				bw.write(cb, 4);
				let rem = len;
				while (rem >= escVal) {
					bw.write(escVal, lenBits);
					rem -= escVal;
				}
				bw.write(rem, lenBits);
				sfb += len;
			}
		}
		let lastSf = state.globalGain;
		for (let g = 0; g < numGroups; g++) {
			const gOff = g * maxSfb;
			for (let sfb = 0; sfb < maxSfb; sfb++) {
				const idx = gOff + sfb;
				if (state.cb[idx] === 0) continue;
				const sf = state.sf[idx]!;
				const delta = sf - lastSf;
				bw.write(SF_HUFF_CODES[delta + 60]!, SF_HUFF_BITS[delta + 60]!);
				lastSf = sf;
			}
		}
		bw.write(0, 3);
		const aq = state.quant;
		const sp = state.spec;
		for (let g = 0; g < numGroups; g++) {
			const gStart = this.groupStarts[g]!;
			const gLen = this.groupLens[g]!;
			const gOff = g * maxSfb;
			for (let sfb = 0; sfb < maxSfb; sfb++) {
				const cb = state.cb[gOff + sfb]!;
				if (cb === 0) continue;
				writeBandSpectral(
					bw,
					aq,
					sp,
					gStart * winStride + swb[sfb]!,
					swb[sfb + 1]! - swb[sfb]!,
					gLen,
					winStride,
					cb
				);
			}
		}
	}
}
