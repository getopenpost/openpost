import { describe, expect, it } from 'vitest';
import {
	argmaxRange,
	ParakeetGreedyDecoder,
	PARAKEET_SEC_PER_FRAME,
	transposeEncoderItem,
	type DisposableTensor,
	type ParakeetVocab
} from './parakeet-decode';

class FakeTensor implements DisposableTensor {
	disposed = false;
	constructor(
		readonly data: Float32Array | Int32Array,
		readonly dims: readonly number[]
	) {}
	dispose(): void {
		this.disposed = true;
	}
}

describe('argmaxRange', () => {
	it('finds the maximum across ranges that are and are not multiples of 8', () => {
		const arr = new Float32Array(27);
		for (let i = 0; i < arr.length; i += 1) arr[i] = -i;
		arr[19] = 5.25;
		expect(argmaxRange(arr, 0, 27)).toBe(19);
		expect(argmaxRange(arr, 20, 27)).toBe(20);
		arr[26] = 9;
		expect(argmaxRange(arr, 20, 27)).toBe(26);
	});
});

describe('transposeEncoderItem', () => {
	it('transposes batch item b from [B, D, T] into contiguous [validFrames, D]', () => {
		const B = 2;
		const D = 11;
		const T = 5;
		const src = new Float32Array(B * D * T);
		for (let b = 0; b < B; b += 1) {
			for (let d = 0; d < D; d += 1) {
				for (let t = 0; t < T; t += 1) {
					src[b * D * T + d * T + t] = b * 1000 + d * 10 + t;
				}
			}
		}
		const item1 = transposeEncoderItem(src, 1, D, T, 3);
		expect(item1.length).toBe(3 * D);
		for (let t = 0; t < 3; t += 1) {
			for (let d = 0; d < D; d += 1) {
				expect(item1[t * D + d]).toBe(1000 + d * 10 + t);
			}
		}
	});
});

describe('ParakeetGreedyDecoder', () => {
	it('decodes multi-token frames, duration jumps, and disposes every intermediate tensor', async () => {
		const vocab: ParakeetVocab = {
			vocabSize: 4,
			blankIdx: 3,
			idToToken: new Map([
				[0, ' Ol'],
				[1, 'á'],
				[2, ' mundo'],
				[3, '<blk>']
			])
		};
		// Scripted emissions:
		// frame 0 (step 0): emit token 0 (' Ol'), duration 0 -> stay on frame 0
		// frame 0 (step 1): emit token 1 ('á'), duration 2 -> jump to frame 2
		// frame 2 (step 2): emit blank (3), duration 0 -> advance to frame 3
		// frame 3 (step 3): emit token 2 (' mundo'), duration 3 -> jump to frame 6 (end)
		const script: Array<{ token: number; dur: number }> = [
			{ token: 0, dur: 0 },
			{ token: 1, dur: 2 },
			{ token: 3, dur: 0 },
			{ token: 2, dur: 3 }
		];
		const createdOutputs: FakeTensor[] = [];
		const seenTargets: number[] = [];
		let call = 0;

		const decoder = new ParakeetGreedyDecoder<FakeTensor>({
			createFloat32: (data, dims) => new FakeTensor(data, dims),
			createInt32: (data, dims) => new FakeTensor(data, dims),
			async runStep(feeds) {
				seenTargets.push((feeds.targets.data as Int32Array)[0]!);
				const entry = script[call++] ?? { token: 3, dur: 1 };
				const logits = new Float32Array(vocab.vocabSize + 5).fill(-5);
				logits[entry.token] = 10;
				logits[vocab.vocabSize + entry.dur] = 10;
				const outputs = new FakeTensor(logits, [1, 1, 1, logits.length]);
				const s1 = new FakeTensor(new Float32Array(4), [2, 1, 2]);
				const s2 = new FakeTensor(new Float32Array(4), [2, 1, 2]);
				createdOutputs.push(outputs, s1, s2);
				return { outputs, output_states_1: s1, output_states_2: s2 };
			}
		});

		const D = 8;
		const frames = 6;
		const transposed = new Float32Array(frames * D);
		const { words, steps } = await decoder.decodeTransposed(transposed, D, frames, 10, vocab);
		decoder.dispose();

		expect(steps).toBe(4);
		expect(seenTargets).toEqual([3, 0, 1, 1]); // blank did not overwrite target!
		expect(words).toEqual([
			{
				text: 'Olá',
				start: 10,
				end: 10 + 2 * PARAKEET_SEC_PER_FRAME
			},
			{
				text: 'mundo',
				start: 10 + 3 * PARAKEET_SEC_PER_FRAME,
				end: 10 + 6 * PARAKEET_SEC_PER_FRAME
			}
		]);
		// Zero leaked tensors across the entire run!
		expect(createdOutputs.every((tensor) => tensor.disposed)).toBe(true);
	});
});
