import { MODEL_IDS } from '@openpost/editor-shared/transcript';

// Moondream's Parakeet Ultra fine-tune of NVIDIA Parakeet TDT 0.6B v3, exported by Olicorne.
// https://huggingface.co/moondream/parakeet-ultra (CC BY 4.0)
export const PARAKEET_MODEL_BASE = `https://huggingface.co/${MODEL_IDS['parakeet-tdt-v3']}/resolve/1024c48eabd5238be40858ec784ddd2c67ab0a5a`;
export const PARAKEET_FILES = {
	encoderFp16: 'fp16/encoder-model.fp16.onnx',
	encoderInt8: 'int8/encoder-model.int8.onnx',
	decoder: 'int8/decoder_joint-model.int8.onnx',
	preprocessor: 'nemo128.onnx',
	vocabulary: 'vocab.txt'
} as const;
export const PARAKEET_FILE_BYTES = {
	[PARAKEET_FILES.encoderFp16]: 1218170745,
	[PARAKEET_FILES.encoderInt8]: 649431593,
	[PARAKEET_FILES.decoder]: 18203490,
	[PARAKEET_FILES.preprocessor]: 139764,
	[PARAKEET_FILES.vocabulary]: 93939
};

export async function selectParakeetBackend(): Promise<'webgpu' | 'wasm'> {
	if (!globalThis.navigator?.gpu) return 'wasm';
	const adapter = await navigator.gpu.requestAdapter().catch(() => null);
	return adapter?.features.has('shader-f16') ? 'webgpu' : 'wasm';
}
