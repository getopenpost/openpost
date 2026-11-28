/* oxlint-disable anti-slop/no-unknown-parameters -- AudioWorklet globals expose browser-owned constructor and message contracts. */
/**
 * Preview end of the loudness stage: the same true-peak limiter export runs
 * (`loudness.ts`). The clip's normalization gain is a GainNode before it.
 */
import { TruePeakLimiter } from './loudness';
import { LOUDNESS_LIMITER_PROCESSOR_NAME } from './loudness-limiter-shared';

declare const sampleRate: number;

declare abstract class AudioWorkletProcessor {
	readonly port: MessagePort;
	constructor(options?: unknown);
	abstract process(
		inputs: Float32Array[][],
		outputs: Float32Array[][],
		parameters: Record<string, Float32Array>
	): boolean;
}

declare function registerProcessor(
	name: string,
	processorCtor: new (options?: {
		processorOptions?: { ceilingDb?: number };
	}) => AudioWorkletProcessor
): void;

class LoudnessLimiterProcessor extends AudioWorkletProcessor {
	private readonly limiter: TruePeakLimiter;

	constructor(options?: { processorOptions?: { ceilingDb?: number } }) {
		super(options);
		this.limiter = new TruePeakLimiter(sampleRate, 2, {
			ceilingDb: options?.processorOptions?.ceilingDb
		});
	}

	process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
		const input = inputs[0] ?? [];
		const output = outputs[0] ?? [];
		const frames = output[0]?.length ?? 0;
		const left = output[0];
		const right = output[1] ?? output[0];
		if (!left || !right) return true;
		left.set(input[0] ?? new Float32Array(frames));
		if (right !== left) right.set(input[1] ?? input[0] ?? new Float32Array(frames));
		this.limiter.processInPlace(
			right === left ? [left, new Float32Array(left)] : [left, right],
			frames
		);
		return true;
	}
}

registerProcessor(LOUDNESS_LIMITER_PROCESSOR_NAME, LoudnessLimiterProcessor);
