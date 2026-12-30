/**
 * WASM-accelerated STFT backend for StreamingNoiseReduction (1 or 2 channels).
 * Lives outside audio-noise-reduction.ts so edits to the main noise-reduction file stay minimal.
 */
import {
	AUDIO_KERNEL_BLOCK_FRAMES,
	AUDIO_KERNEL_LAYOUT,
	getAudioKernel,
	type AudioKernelRuntime
} from './kernel';

const FRAME_SIZE = 1024;
const HOP_SIZE = 512;
const BIN_COUNT = FRAME_SIZE / 2 + 1;

/** Max hops processed per WASM call while keeping input + pending inside SCRATCH_IN_L. */
const MAX_HOPS_PER_CALL = Math.floor((AUDIO_KERNEL_BLOCK_FRAMES - FRAME_SIZE) / HOP_SIZE);

export interface NoiseReductionWasmState {
	readonly channelCount: 1 | 2;
	readonly sampleRate: number;
	readonly overSubtraction: number;
	readonly floorGain: number;
	readonly scalarFloorMult: number;
	readonly hissBias: Float64Array;
	readonly prevGain: Float64Array;
	readonly statePair: Float64Array; // [hasFloor (0|1), persistentFloor]
	readonly overlap: Float32Array[];
	readonly pending: Float32Array[];
	pendingLen: number;
	totalInput: number;
	totalEmitted: number;
	readonly outQueue: Float32Array[][];
	readonly outOffsets: number[];
	outAvailable: number;
}

export function createNoiseReductionWasm(
	channelCount: number,
	sampleRate: number,
	amount: number
): NoiseReductionWasmState | null {
	if (channelCount !== 1 && channelCount !== 2) return null;
	if (!getAudioKernel()) return null;
	const normalized = amount / 100;
	const hissBias = new Float64Array(BIN_COUNT);
	for (let k = 0; k < BIN_COUNT; k++) {
		const freqHz = (k * sampleRate) / FRAME_SIZE;
		hissBias[k] = freqHz > 4000 ? 1.2 : freqHz < 200 ? 0.7 : 1;
	}
	const prevGain = new Float64Array(BIN_COUNT);
	prevGain.fill(1);
	return {
		channelCount,
		sampleRate,
		overSubtraction: 1 + normalized * 2,
		floorGain: 0.02 + (1 - normalized) * 0.12,
		scalarFloorMult: 0.9 + normalized * 0.6,
		hissBias,
		prevGain,
		statePair: new Float64Array(2),
		overlap: Array.from({ length: channelCount }, () => new Float32Array(HOP_SIZE)),
		pending: Array.from({ length: channelCount }, () => new Float32Array(FRAME_SIZE)),
		pendingLen: 0,
		totalInput: 0,
		totalEmitted: 0,
		outQueue: Array.from({ length: channelCount }, () => []),
		outOffsets: Array.from({ length: channelCount }, () => 0),
		outAvailable: 0
	};
}

function runHops(
	rt: AudioKernelRuntime,
	st: NoiseReductionWasmState,
	srcChannels: Float32Array[],
	srcOffset: number,
	srcLen: number
): void {
	const totalAvail = st.pendingLen + srcLen;
	const totalHops =
		totalAvail >= FRAME_SIZE ? Math.floor((totalAvail - FRAME_SIZE) / HOP_SIZE) + 1 : 0;
	if (totalHops <= 0) {
		for (let c = 0; c < st.channelCount; c++) {
			st.pending[c]!.set(srcChannels[c]!.subarray(srcOffset, srcOffset + srcLen), st.pendingLen);
		}
		st.pendingLen = totalAvail;
		return;
	}

	const { exports: k, f32, f64 } = rt;
	const stateBase = AUDIO_KERNEL_LAYOUT.SCRATCH_STATE;
	const hissBiasPtr = stateBase;
	const prevGainPtr = hissBiasPtr + 4_160;
	const statePairPtr = prevGainPtr + 4_160;
	const ovLeftPtr = statePairPtr + 64;
	const ovRightPtr = ovLeftPtr + 2_048;

	// Load persistent state once for this entire chunk
	f64.set(st.hissBias, hissBiasPtr >> 3);
	f64.set(st.prevGain, prevGainPtr >> 3);
	f64.set(st.statePair, statePairPtr >> 3);
	f32.set(st.overlap[0]!, ovLeftPtr >> 2);
	if (st.channelCount === 2) f32.set(st.overlap[1]!, ovRightPtr >> 2);

	const totalOutSamples = totalHops * HOP_SIZE;
	const outBufs = Array.from({ length: st.channelCount }, () => new Float32Array(totalOutSamples));

	const inLIdx = AUDIO_KERNEL_LAYOUT.SCRATCH_IN_L >> 2;
	const inRIdx = AUDIO_KERNEL_LAYOUT.SCRATCH_IN_R >> 2;
	const outLIdx = AUDIO_KERNEL_LAYOUT.SCRATCH_OUT_L >> 2;
	const outRIdx = AUDIO_KERNEL_LAYOUT.SCRATCH_OUT_R >> 2;

	let consumedFromSrc = 0;
	let outCursor = 0;
	let hopsLeft = totalHops;
	let carryLen = st.pendingLen;
	if (carryLen > 0) {
		f32.set(st.pending[0]!.subarray(0, carryLen), inLIdx);
		if (st.channelCount === 2) f32.set(st.pending[1]!.subarray(0, carryLen), inRIdx);
	}

	while (hopsLeft > 0) {
		const batchHops = Math.min(hopsLeft, MAX_HOPS_PER_CALL);
		const neededInput = (batchHops - 1) * HOP_SIZE + FRAME_SIZE;
		const copyCount = Math.max(0, Math.min(srcLen - consumedFromSrc, neededInput - carryLen));
		if (copyCount > 0) {
			f32.set(
				srcChannels[0]!.subarray(
					srcOffset + consumedFromSrc,
					srcOffset + consumedFromSrc + copyCount
				),
				inLIdx + carryLen
			);
			if (st.channelCount === 2) {
				f32.set(
					srcChannels[1]!.subarray(
						srcOffset + consumedFromSrc,
						srcOffset + consumedFromSrc + copyCount
					),
					inRIdx + carryLen
				);
			}
			carryLen += copyCount;
			consumedFromSrc += copyCount;
		}
		if (st.channelCount === 2) {
			k.noiseReductionStereoHops(
				AUDIO_KERNEL_LAYOUT.SCRATCH_IN_L,
				AUDIO_KERNEL_LAYOUT.SCRATCH_IN_R,
				AUDIO_KERNEL_LAYOUT.SCRATCH_OUT_L,
				AUDIO_KERNEL_LAYOUT.SCRATCH_OUT_R,
				batchHops,
				ovLeftPtr,
				ovRightPtr,
				prevGainPtr,
				hissBiasPtr,
				statePairPtr,
				st.overSubtraction,
				st.floorGain,
				st.scalarFloorMult,
				AUDIO_KERNEL_LAYOUT.BITREV,
				AUDIO_KERNEL_LAYOUT.HANN,
				AUDIO_KERNEL_LAYOUT.TW_FWD,
				AUDIO_KERNEL_LAYOUT.TW_INV,
				AUDIO_KERNEL_LAYOUT.SCRATCH_WORK
			);
		} else {
			k.noiseReductionChannelHops(
				AUDIO_KERNEL_LAYOUT.SCRATCH_IN_L,
				AUDIO_KERNEL_LAYOUT.SCRATCH_OUT_L,
				batchHops,
				ovLeftPtr,
				prevGainPtr,
				hissBiasPtr,
				statePairPtr,
				st.overSubtraction,
				st.floorGain,
				st.scalarFloorMult,
				AUDIO_KERNEL_LAYOUT.BITREV,
				AUDIO_KERNEL_LAYOUT.HANN,
				AUDIO_KERNEL_LAYOUT.TW_FWD,
				AUDIO_KERNEL_LAYOUT.TW_INV,
				AUDIO_KERNEL_LAYOUT.SCRATCH_WORK
			);
		}
		const produced = batchHops * HOP_SIZE;
		outBufs[0]!.set(f32.subarray(outLIdx, outLIdx + produced), outCursor);
		if (st.channelCount === 2) {
			outBufs[1]!.set(f32.subarray(outRIdx, outRIdx + produced), outCursor);
		}
		outCursor += produced;
		carryLen -= produced;
		if (carryLen > 0) {
			f32.copyWithin(inLIdx, inLIdx + produced, inLIdx + produced + carryLen);
			if (st.channelCount === 2) {
				f32.copyWithin(inRIdx, inRIdx + produced, inRIdx + produced + carryLen);
			}
		}
		hopsLeft -= batchHops;
	}

	// Copy any unconsumed tail into pending
	const tailFromSrc = srcLen - consumedFromSrc;
	if (carryLen > 0) {
		st.pending[0]!.set(f32.subarray(inLIdx, inLIdx + carryLen), 0);
		if (st.channelCount === 2) st.pending[1]!.set(f32.subarray(inRIdx, inRIdx + carryLen), 0);
	}
	if (tailFromSrc > 0) {
		st.pending[0]!.set(
			srcChannels[0]!.subarray(srcOffset + consumedFromSrc, srcOffset + srcLen),
			carryLen
		);
		if (st.channelCount === 2) {
			st.pending[1]!.set(
				srcChannels[1]!.subarray(srcOffset + consumedFromSrc, srcOffset + srcLen),
				carryLen
			);
		}
	}
	st.pendingLen = carryLen + tailFromSrc;

	// Save updated persistent state
	st.prevGain.set(f64.subarray(prevGainPtr >> 3, (prevGainPtr >> 3) + BIN_COUNT));
	st.statePair.set(f64.subarray(statePairPtr >> 3, (statePairPtr >> 3) + 2));
	st.overlap[0]!.set(f32.subarray(ovLeftPtr >> 2, (ovLeftPtr >> 2) + HOP_SIZE));
	if (st.channelCount === 2) {
		st.overlap[1]!.set(f32.subarray(ovRightPtr >> 2, (ovRightPtr >> 2) + HOP_SIZE));
	}

	for (let c = 0; c < st.channelCount; c++) st.outQueue[c]!.push(outBufs[c]!);
	st.outAvailable += totalOutSamples;
}

function takeOutput(st: NoiseReductionWasmState, want: number, clampUnit: boolean): Float32Array[] {
	const result: Float32Array[] = [];
	for (let c = 0; c < st.channelCount; c++) {
		const take = Math.min(want, st.outAvailable);
		const buf = new Float32Array(take);
		let pos = 0;
		const queue = st.outQueue[c]!;
		while (pos < take && queue.length > 0) {
			const first = queue[0]!;
			const off = st.outOffsets[c]!;
			const avail = first.length - off;
			const need = take - pos;
			if (avail <= need) {
				buf.set(first.subarray(off), pos);
				pos += avail;
				queue.shift();
				st.outOffsets[c] = 0;
			} else {
				buf.set(first.subarray(off, off + need), pos);
				st.outOffsets[c] = off + need;
				pos += need;
			}
		}
		if (clampUnit) {
			for (let i = 0; i < buf.length; i++) {
				const v = buf[i]!;
				if (v > 1) buf[i] = 1;
				else if (v < -1) buf[i] = -1;
			}
		}
		result.push(buf);
	}
	st.outAvailable = Math.max(0, st.outAvailable - want);
	return result;
}

function resetWasmState(st: NoiseReductionWasmState): void {
	st.pendingLen = 0;
	st.outAvailable = 0;
	for (let c = 0; c < st.channelCount; c++) {
		st.outQueue[c] = [];
		st.outOffsets[c] = 0;
		st.overlap[c]!.fill(0);
	}
}

export function processNoiseReductionWasm(
	st: NoiseReductionWasmState,
	channels: Float32Array[],
	isLast: boolean,
	signal?: AbortSignal
): Float32Array[] {
	if (signal?.aborted) throw new DOMException('Noise reduction cancelled.', 'AbortError');
	const rt = getAudioKernel()!;
	const inputLen = channels[0]?.length ?? 0;

	if (channels.length === 0 && !isLast) return [];
	if (inputLen === 0 && !isLast) return channels.map(() => new Float32Array(0));

	const srcChannels =
		st.channelCount === 2
			? [channels[0] ?? new Float32Array(0), channels[1] ?? channels[0] ?? new Float32Array(0)]
			: [channels[0] ?? new Float32Array(0)];

	st.totalInput += inputLen;

	if (isLast && st.totalInput > 0 && st.totalInput < FRAME_SIZE) {
		const result = Array.from({ length: st.channelCount }, (_, c) => {
			const buf = new Float32Array(st.pendingLen + inputLen);
			if (st.pendingLen > 0) buf.set(st.pending[c]!.subarray(0, st.pendingLen), 0);
			if (inputLen > 0) buf.set(srcChannels[c]!, st.pendingLen);
			return buf;
		});
		st.totalEmitted = st.totalInput;
		resetWasmState(st);
		return result;
	}

	if (inputLen > 0) {
		runHops(rt, st, srcChannels, 0, inputLen);
	}

	if (isLast) {
		while (st.totalEmitted + st.outAvailable < st.totalInput) {
			if (signal?.aborted) throw new DOMException('Noise reduction cancelled.', 'AbortError');
			const padLen = Math.max(0, FRAME_SIZE - st.pendingLen);
			const prevAvail = st.outAvailable;
			const zeros = Array.from({ length: st.channelCount }, () => new Float32Array(padLen));
			runHops(rt, st, zeros, 0, padLen);
			if (st.outAvailable === prevAvail) break;
		}
		const want = st.totalInput - st.totalEmitted;
		if (want <= 0) {
			resetWasmState(st);
			return Array.from({ length: st.channelCount }, () => new Float32Array(0));
		}
		const result = takeOutput(st, want, true);
		st.totalEmitted += want;
		if (st.totalEmitted >= st.totalInput) resetWasmState(st);
		return result;
	}

	const want = Math.min(inputLen, st.outAvailable);
	if (want === 0) return channels.map(() => new Float32Array(0));
	const result = takeOutput(st, want, false);
	st.totalEmitted += want;
	return result;
}
