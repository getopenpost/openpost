/**
 * Shared per-thread WebAssembly SIMD runtime for audio DSP inner loops
 * (BS.1770 loudness, 4x true-peak detection/limiting, EQ cascade, compressor,
 * and spectral noise reduction). Built from `assembly/` by
 * `bun run --cwd apps/web generate:audio-kernel`.
 *
 * Uses a single fixed 1.25 MB linear memory per thread so hours of audio stay flat in RAM.
 * Falls back cleanly to `null` in runtimes without WebAssembly SIMD.
 */
import { AUDIO_KERNEL } from './kernel-binary.ts';

export type AudioKernelExports = {
	kernelDataEnd(): number;
	noiseReductionInitTables(
		bitrevPtr: number,
		hannPtr: number,
		twFwdPtr: number,
		twInvPtr: number
	): void;
	voiceSpectrumInitSineWindow(sineWinPtr: number): void;
	voiceSpectrumFrameFwd(
		inLeftPtr: number,
		inRightPtr: number,
		isStereo: number,
		frameStart: number,
		bitrevPtr: number,
		sineWinPtr: number,
		twFwdPtr: number,
		bandOfBinPtr: number,
		bandCount: number,
		powersOutPtr: number,
		buf1Ptr: number
	): void;
	voiceSpectrumFrameInv(
		outLeftPtr: number,
		outRightPtr: number,
		isStereo: number,
		frameStart: number,
		bitrevPtr: number,
		sineWinPtr: number,
		twInvPtr: number,
		lowerPtr: number,
		sharePtr: number,
		bandsInPtr: number,
		ovLeftPtr: number,
		ovRightPtr: number,
		buf1Ptr: number,
		buf2Ptr: number
	): void;
	noiseReductionStereoHops(
		inLeftPtr: number,
		inRightPtr: number,
		outLeftPtr: number,
		outRightPtr: number,
		hopCount: number,
		ovLeftPtr: number,
		ovRightPtr: number,
		prevGainPtr: number,
		hissBiasPtr: number,
		statePtr: number,
		overSubtraction: number,
		floorGain: number,
		scalarFloorMult: number,
		bitrevPtr: number,
		hannPtr: number,
		twFwdPtr: number,
		twInvPtr: number,
		scratchPtr: number
	): void;
	noiseReductionChannelHops(
		inPtr: number,
		outPtr: number,
		hopCount: number,
		ovPtr: number,
		prevGainPtr: number,
		hissBiasPtr: number,
		statePtr: number,
		overSubtraction: number,
		floorGain: number,
		scalarFloorMult: number,
		bitrevPtr: number,
		hannPtr: number,
		twFwdPtr: number,
		twInvPtr: number,
		scratchPtr: number
	): void;
	kWeightMeterStereo(
		leftPtr: number,
		rightPtr: number,
		frames: number,
		stepSamples: number,
		coeffPtr: number,
		statePtr: number,
		outStepsPtr: number
	): number;
	kWeightMeterMono(
		inPtr: number,
		frames: number,
		stepSamples: number,
		coeffPtr: number,
		statePtr: number,
		outStepsPtr: number
	): number;
	truePeakMaxChannel(
		bufPtr: number,
		frames: number,
		tapsPtr: number,
		l1Norm: number,
		currentPeak: number
	): number;
	scanMixStereo(leftPtr: number, rightPtr: number, frames: number, outPeaksPtr: number): void;
	truePeakLimiterStereo(
		leftBufPtr: number,
		rightBufPtr: number,
		outLeftPtr: number,
		outRightPtr: number,
		frames: number,
		ceiling: number,
		l1Norm: number,
		window: number,
		latency: number,
		releaseCoeff: number,
		tapsPtr: number,
		delayLeftPtr: number,
		delayRightPtr: number,
		minIdxPtr: number,
		minValPtr: number,
		avgRingPtr: number,
		statePtr: number
	): void;
	truePeakLimiterMono(
		bufPtr: number,
		outPtr: number,
		frames: number,
		ceiling: number,
		l1Norm: number,
		window: number,
		latency: number,
		releaseCoeff: number,
		tapsPtr: number,
		delayPtr: number,
		minIdxPtr: number,
		minValPtr: number,
		avgRingPtr: number,
		statePtr: number
	): void;
	eqProcessChannel(samplesPtr: number, frames: number, stagesPtr: number, stageCount: number): void;
	eqProcessStereo(
		leftPtr: number,
		rightPtr: number,
		frames: number,
		stagesPtr: number,
		stageCount: number
	): void;
	compressorProcessChannel(
		samplesPtr: number,
		frames: number,
		thresholdDb: number,
		ratio: number,
		kneeDb: number,
		makeupGain: number,
		mix: number,
		attackCoeff: number,
		releaseCoeff: number,
		envelopeDbInit: number,
		applyClamp: number,
		scratchPtr: number
	): number;
};

/** Max frames processed per synchronous WASM call (~1.36 s at 48 kHz). */
export const AUDIO_KERNEL_BLOCK_FRAMES = 65_536;

const MEMORY_PAGES = 22; // 1.375 MB fixed per thread (page 0 reserved for WASM static data)

/** Fixed byte offsets in linear memory (page 1+, all 64-byte aligned, safely above __heap_base). */
export const AUDIO_KERNEL_LAYOUT = {
	BITREV: 65_536,
	HANN: 69_632,
	TW_FWD: 77_824,
	TW_INV: 94_208,
	TP_TAPS: 110_592,
	SCRATCH_WORK: 114_688,
	SCRATCH_STATE: 180_224,
	SCRATCH_IN_L: 245_760,
	SCRATCH_IN_R: 516_096,
	SCRATCH_OUT_L: 786_432,
	SCRATCH_OUT_R: 1_056_768,
	SINE_WIN: 1_327_104
} as const;

export interface AudioKernelRuntime {
	readonly exports: AudioKernelExports;
	readonly memory: WebAssembly.Memory;
	readonly f32: Float32Array;
	readonly f64: Float64Array;
	readonly i32: Int32Array;
	/** Max L1 norm across Kaiser-sinc phases 1..3 (+ epsilon), for exact true-peak skip bounds. */
	readonly truePeakL1Norm: number;
}

const BASE64_TABLE = (() => {
	const table = new Uint8Array(128).fill(255);
	const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
	for (let i = 0; i < alphabet.length; i++) table[alphabet.charCodeAt(i)] = i;
	return table;
})();

/** Pure-JS base64 decoder that works in Window, Worker, AudioWorklet, and Node without `atob`. */
function decodeBase64(input: string): Uint8Array<ArrayBuffer> {
	let len = input.length;
	while (len > 0 && input.charCodeAt(len - 1) === 61) len--;
	const byteLength = (len * 3) >> 2;
	const out = new Uint8Array(byteLength);
	let o = 0;
	for (let i = 0; i < len;) {
		const c0 = BASE64_TABLE[input.charCodeAt(i++)]!;
		const c1 = BASE64_TABLE[input.charCodeAt(i++)]!;
		out[o++] = (c0 << 2) | (c1 >> 4);
		if (i < len) {
			const c2 = BASE64_TABLE[input.charCodeAt(i++)]!;
			out[o++] = ((c1 & 0x0f) << 4) | (c2 >> 2);
			if (i < len) {
				const c3 = BASE64_TABLE[input.charCodeAt(i++)]!;
				out[o++] = ((c2 & 0x03) << 6) | c3;
			}
		}
	}
	return out;
}

function besselI0(x: number): number {
	let sum = 1;
	let term = 1;
	for (let k = 1; k < 32; k++) {
		term *= (x / (2 * k)) * (x / (2 * k));
		sum += term;
		if (term < 1e-12 * sum) break;
	}
	return sum;
}

/** Write Kaiser-windowed sinc 4x oversampling taps (phases 1..3, 12 taps each) and return L1 bound. */
function initTruePeakTaps(f64: Float64Array, offsetBytes: number): number {
	const beta = 6;
	const halfTaps = 6;
	const taps = halfTaps * 2;
	const halfWidth = halfTaps + 0.5;
	const norm = besselI0(beta);
	const base = offsetBytes >> 3;
	let maxL1 = 0;
	for (let phase = 1; phase <= 3; phase++) {
		const raw = new Float64Array(taps);
		let sum = 0;
		for (let j = 0; j < taps; j++) {
			const offset = phase / 4 + halfTaps - 1 - j;
			const ratio = offset / halfWidth;
			const window =
				Math.abs(ratio) >= 1 ? 0 : besselI0(beta * Math.sqrt(1 - ratio * ratio)) / norm;
			const sinc = offset === 0 ? 1 : Math.sin(Math.PI * offset) / (Math.PI * offset);
			raw[j] = sinc * window;
			sum += raw[j]!;
		}
		let l1 = 0;
		for (let j = 0; j < taps; j++) {
			const v = raw[j]! / sum;
			l1 += Math.abs(v);
			f64[base + (phase - 1) * taps + j] = v;
		}
		if (l1 > maxL1) maxL1 = l1;
	}
	// Tiny margin ensures floating-point rounding never skips a genuine peak.
	return maxL1 + 1e-12;
}

let compiledModule: WebAssembly.Module | null | undefined;
let threadRuntime: AudioKernelRuntime | null | undefined;

function compileModule(): WebAssembly.Module | null {
	if (compiledModule !== undefined) return compiledModule;
	if (typeof WebAssembly === 'undefined') {
		compiledModule = null;
		return null;
	}
	try {
		compiledModule = new WebAssembly.Module(decodeBase64(AUDIO_KERNEL));
	} catch {
		compiledModule = null;
	}
	return compiledModule;
}

/** Pre-compiles and initializes the thread-local WASM audio kernel without throwing if unsupported. */
export function warmAudioKernel(): void {
	getAudioKernel();
}

/** Shared per-thread WASM audio kernel runtime, or null when WebAssembly SIMD is unavailable. */
export function getAudioKernel(): AudioKernelRuntime | null {
	if (threadRuntime !== undefined) return threadRuntime;
	const mod = compileModule();
	if (!mod) {
		threadRuntime = null;
		return null;
	}
	try {
		const memory = new WebAssembly.Memory({ initial: MEMORY_PAGES });
		// SAFETY: exports match assembly/index.as declared in AudioKernelExports.
		const exports = new WebAssembly.Instance(mod, { env: { memory } })
			.exports as AudioKernelExports;
		if (exports.kernelDataEnd() > AUDIO_KERNEL_LAYOUT.BITREV) {
			throw new Error('Audio kernel static data overlaps scratch layout');
		}
		const f32 = new Float32Array(memory.buffer);
		const f64 = new Float64Array(memory.buffer);
		const i32 = new Int32Array(memory.buffer);
		exports.noiseReductionInitTables(
			AUDIO_KERNEL_LAYOUT.BITREV,
			AUDIO_KERNEL_LAYOUT.HANN,
			AUDIO_KERNEL_LAYOUT.TW_FWD,
			AUDIO_KERNEL_LAYOUT.TW_INV
		);
		exports.voiceSpectrumInitSineWindow(AUDIO_KERNEL_LAYOUT.SINE_WIN);
		const truePeakL1Norm = initTruePeakTaps(f64, AUDIO_KERNEL_LAYOUT.TP_TAPS);
		threadRuntime = { exports, memory, f32, f64, i32, truePeakL1Norm };
	} catch {
		threadRuntime = null;
	}
	return threadRuntime;
}
