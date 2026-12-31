declare module 'onnxruntime-web' {
	export type TensorData = Float32Array | Int32Array | BigInt64Array;

	export class Tensor {
		constructor(type: 'float32' | 'int32' | 'int64', data: TensorData, dims: readonly number[]);
		readonly data: TensorData;
		readonly dims: readonly number[];
		dispose(): void;
	}

	export class InferenceSession {
		static create(
			model: string | Uint8Array,
			options?: {
				executionProviders?: string[];
				graphOptimizationLevel?: 'disabled' | 'basic' | 'extended' | 'all';
			}
		): Promise<InferenceSession>;
		/** `fetches` names the outputs to compute; without it every output is. */
		run(
			feeds: Readonly<Record<string, Tensor>>,
			fetches?: readonly string[]
		): Promise<Record<string, Tensor>>;
		release(): Promise<void>;
	}
}
