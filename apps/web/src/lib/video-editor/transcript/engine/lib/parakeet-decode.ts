import type { EngineTranscriptWord } from '@openpost/editor-shared/transcript';
import { tokenWords } from './token-words';

export const PARAKEET_SUBSAMPLING = 8;
export const PARAKEET_SEC_PER_FRAME = 0.01 * PARAKEET_SUBSAMPLING; // 80 ms per encoder frame
export const PARAKEET_MAX_TOKENS_PER_STEP = 10;
export const PARAKEET_STATE_SHAPE = [2, 1, 640] as const;

export interface DisposableTensor {
	readonly data: ArrayLike<number> | Float32Array | Int32Array | BigInt64Array;
	readonly dims: readonly number[];
	dispose?: () => void;
}

export interface ParakeetVocab {
	idToToken: Map<number, string>;
	vocabSize: number;
	blankIdx: number;
}

export interface DecoderStepResult<TTensor extends DisposableTensor> {
	outputs: TTensor;
	output_states_1: TTensor;
	output_states_2: TTensor;
}

export interface ParakeetDecoderRunner<TTensor extends DisposableTensor> {
	createFloat32(data: Float32Array, dims: readonly number[]): TTensor;
	createInt32(data: Int32Array, dims: readonly number[]): TTensor;
	runStep(feeds: {
		encoder_outputs: TTensor;
		targets: TTensor;
		target_length: TTensor;
		input_states_1: TTensor;
		input_states_2: TTensor;
	}): Promise<DecoderStepResult<TTensor>>;
}

/**
 * Unrolled 8x argmax over `[start, end)`. Avoids bounds checks and allocation in the inner loop.
 */
export function argmaxRange(arr: ArrayLike<number>, start: number, end: number): number {
	let best = start;
	let bestVal = arr[start] ?? Number.NEGATIVE_INFINITY;
	let i = start + 1;
	const limit8 = end - ((end - i) & 7);
	for (; i < limit8; i += 8) {
		const v0 = arr[i]!;
		if (v0 > bestVal) {
			bestVal = v0;
			best = i;
		}
		const v1 = arr[i + 1]!;
		if (v1 > bestVal) {
			bestVal = v1;
			best = i + 1;
		}
		const v2 = arr[i + 2]!;
		if (v2 > bestVal) {
			bestVal = v2;
			best = i + 2;
		}
		const v3 = arr[i + 3]!;
		if (v3 > bestVal) {
			bestVal = v3;
			best = i + 3;
		}
		const v4 = arr[i + 4]!;
		if (v4 > bestVal) {
			bestVal = v4;
			best = i + 4;
		}
		const v5 = arr[i + 5]!;
		if (v5 > bestVal) {
			bestVal = v5;
			best = i + 5;
		}
		const v6 = arr[i + 6]!;
		if (v6 > bestVal) {
			bestVal = v6;
			best = i + 6;
		}
		const v7 = arr[i + 7]!;
		if (v7 > bestVal) {
			bestVal = v7;
			best = i + 7;
		}
	}
	for (; i < end; i += 1) {
		const v = arr[i]!;
		if (v > bestVal) {
			bestVal = v;
			best = i;
		}
	}
	return best;
}

/**
 * Transpose one encoder item from `[B, D, T]` (row-major) into contiguous `[validFrames, D]`
 * so each decoder step copies a single contiguous slice rather than striding across `T`.
 */
export function transposeEncoderItem(
	encData: Float32Array,
	batchIndex: number,
	D: number,
	T: number,
	validFrames: number,
	out?: Float32Array
): Float32Array {
	const frames = Math.min(validFrames, T);
	const total = frames * D;
	const transposed = out && out.length >= total ? out.subarray(0, total) : new Float32Array(total);
	const batchOffset = batchIndex * D * T;
	const dLimit8 = D - (D & 7);
	for (let t = 0; t < frames; t += 1) {
		const dst = t * D;
		let d = 0;
		for (; d < dLimit8; d += 8) {
			const src = batchOffset + d * T + t;
			transposed[dst + d] = encData[src]!;
			transposed[dst + d + 1] = encData[src + T]!;
			transposed[dst + d + 2] = encData[src + 2 * T]!;
			transposed[dst + d + 3] = encData[src + 3 * T]!;
			transposed[dst + d + 4] = encData[src + 4 * T]!;
			transposed[dst + d + 5] = encData[src + 5 * T]!;
			transposed[dst + d + 6] = encData[src + 6 * T]!;
			transposed[dst + d + 7] = encData[src + 7 * T]!;
		}
		for (; d < D; d += 1) {
			transposed[dst + d] = encData[batchOffset + d * T + t]!;
		}
	}
	return transposed;
}

function disposeState<TTensor extends DisposableTensor>(
	state: readonly [TTensor, TTensor],
	protectedState: readonly [TTensor, TTensor]
): void {
	if (state[0] !== protectedState[0]) state[0].dispose?.();
	if (state[1] !== protectedState[1]) state[1].dispose?.();
}

/**
 * Reusable single-stream TDT greedy decoder with pre-allocated input tensors and strict
 * per-step disposal of output logits and unused/superseded LSTM states.
 */
export class ParakeetGreedyDecoder<TTensor extends DisposableTensor> {
	private frameBuf = new Float32Array(0);
	private frameTensor: TTensor | null = null;
	private readonly targetBuf = new Int32Array(1);
	private readonly targetTensor: TTensor;
	private readonly targetLenTensor: TTensor;
	private readonly zeroState: readonly [TTensor, TTensor];

	constructor(private readonly runner: ParakeetDecoderRunner<TTensor>) {
		this.targetTensor = runner.createInt32(this.targetBuf, [1, 1]);
		this.targetLenTensor = runner.createInt32(new Int32Array([1]), [1]);
		const stateSize = PARAKEET_STATE_SHAPE[0] * PARAKEET_STATE_SHAPE[1] * PARAKEET_STATE_SHAPE[2];
		this.zeroState = [
			runner.createFloat32(new Float32Array(stateSize), PARAKEET_STATE_SHAPE),
			runner.createFloat32(new Float32Array(stateSize), PARAKEET_STATE_SHAPE)
		];
	}

	async decodeTransposed(
		transposed: Float32Array,
		D: number,
		frames: number,
		chunkTimestamp: number,
		vocab: ParakeetVocab,
		isCancelled?: () => boolean
	): Promise<{ words: EngineTranscriptWord[]; steps: number }> {
		if (frames <= 0 || D <= 0) return { words: [], steps: 0 };
		if (this.frameBuf.length !== D || !this.frameTensor) {
			this.frameTensor?.dispose?.();
			this.frameBuf = new Float32Array(D);
			this.frameTensor = this.runner.createFloat32(this.frameBuf, [1, D, 1]);
		}

		const { idToToken, vocabSize, blankIdx } = vocab;
		const tokens: number[] = [];
		const timestamps: number[] = [];
		const durations: number[] = [];
		let state: readonly [TTensor, TTensor] = this.zeroState;
		let t = 0;
		let emitted = 0;
		let steps = 0;

		try {
			while (t < frames) {
				if (isCancelled?.()) break;
				const offset = t * D;
				this.frameBuf.set(transposed.subarray(offset, offset + D));
				this.targetBuf[0] = tokens.length > 0 ? tokens[tokens.length - 1]! : blankIdx;

				const out = await this.runner.runStep({
					encoder_outputs: this.frameTensor,
					targets: this.targetTensor,
					target_length: this.targetLenTensor,
					input_states_1: state[0],
					input_states_2: state[1]
				});
				steps += 1;

				// SAFETY: The decoder's `outputs` tensor is float32 by the model's signature.
				const logits = out.outputs.data as Float32Array;
				const token = argmaxRange(logits, 0, vocabSize);
				const step = argmaxRange(logits, vocabSize, logits.length) - vocabSize;
				out.outputs.dispose?.();

				const nextState: readonly [TTensor, TTensor] = [out.output_states_1, out.output_states_2];
				if (token !== blankIdx) {
					disposeState(state, this.zeroState);
					state = nextState;
					tokens.push(token);
					timestamps.push(t);
					durations.push(Math.max(1, step));
					emitted += 1;
				} else {
					disposeState(nextState, state);
				}

				if (step > 0) {
					t += step;
					emitted = 0;
				} else if (token === blankIdx || emitted === PARAKEET_MAX_TOKENS_PER_STEP) {
					t += 1;
					emitted = 0;
				}
			}
		} finally {
			disposeState(state, this.zeroState);
		}

		const words = tokenWords(
			tokens.map((token, i) => ({
				text: idToToken.get(token) ?? '',
				start: chunkTimestamp + timestamps[i]! * PARAKEET_SEC_PER_FRAME,
				end: chunkTimestamp + (timestamps[i]! + durations[i]!) * PARAKEET_SEC_PER_FRAME
			}))
		);
		return { words, steps };
	}

	dispose(): void {
		this.frameTensor?.dispose?.();
		this.frameTensor = null;
		this.targetTensor.dispose?.();
		this.targetLenTensor.dispose?.();
		this.zeroState[0].dispose?.();
		this.zeroState[1].dispose?.();
	}
}
