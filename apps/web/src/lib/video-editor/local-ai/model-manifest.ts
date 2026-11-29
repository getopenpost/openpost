/**
 * Every model the Video Editor downloads to this device: what it powers, how much a first
 * download really is, and where it is kept. Editor settings > Models lists exactly these, and
 * feature panels take their one-line size note from here, so a size is stated in one place.
 *
 * Byte counts are the sums of the files each runtime fetches, read from the pinned upstream
 * repositories (Hugging Face `tree` listings) for the dtype the code requests.
 */
import type {
	TranscriptionModel,
	TranscriptionQuantization
} from '@openpost/editor-shared/transcript';
import { PARAKEET_FILES, PARAKEET_FILE_BYTES } from '../transcript/engine/parakeet-model';

export const ACE_STEP_STANDARD_DOWNLOAD_BYTES = 5_415_546_914;
export const ACE_STEP_HIGH_DOWNLOAD_BYTES = 7_793_145_257;

/** Cache Storage bucket transformers.js writes to. */
export const TRANSFORMERS_CACHE_NAME = 'transformers-cache';
/** Cache Storage bucket for ONNX files the editor fetches directly (`model-files.ts`). */
export const ONNX_MODEL_CACHE_NAME = 'openpost-onnx-models-v1';

export type LocalModelFeature =
	| 'transcription'
	| 'scene-descriptions'
	| 'scene-search'
	| 'visual-search'
	| 'voice'
	| 'music'
	| 'smooth-motion';

export type LocalModelBackend = 'webgpu' | 'wasm';

export type LocalModelStorage =
	| { kind: 'cache'; cacheName: string; matchPathFragments: readonly string[] }
	| { kind: 'ace-step' };

export interface LocalModelEntry {
	id: string;
	/** Product name; not translated. */
	name: string;
	feature: LocalModelFeature;
	/** The runtime to unload before removing files, from `runtime-registry.ts`. */
	runtimeId: string;
	storage: LocalModelStorage;
	/** First-download bytes on each backend the runtime can choose. */
	downloadBytes: Record<LocalModelBackend, number>;
}

// Whisper (`onnx-community/*_timestamped`). Tokenizer and configs are the same for every size.
const WHISPER_CONFIG_BYTES = 2_769_503;
type WhisperDtype = 'fp32' | 'fp16' | 'int8' | 'q4';
type WhisperModel = Exclude<TranscriptionModel, 'parakeet-tdt-v3'>;
interface WhisperDtypes {
	encoder: WhisperDtype;
	decoder: WhisperDtype;
}
interface WhisperFileBytes {
	encoder: Record<WhisperDtype, number>;
	decoder: Record<WhisperDtype, number>;
}
const WHISPER_FILE_BYTES = {
	'whisper-base': {
		encoder: { fp32: 82_451_730, fp16: 41_270_731, int8: 23_159_150, q4: 18_771_046 },
		decoder: { fp32: 208_686_733, fp16: 104_701_989, int8: 53_712_708, q4: 123_738_327 }
	},
	'whisper-small': {
		encoder: { fp32: 352_791_798, fp16: 176_483_570, int8: 92_240_465, q4: 66_178_491 },
		decoder: { fp32: 615_656_199, fp16: 308_537_915, int8: 156_795_750, q4: 233_421_212 }
	},
	'whisper-large': {
		encoder: { fp32: 2_548_376_258, fp16: 1_274_403_767, int8: 644_883_258, q4: 425_003_939 },
		decoder: { fp32: 688_091_953, fp16: 344_288_457, int8: 439_997_434, q4: 334_207_912 }
	}
} satisfies Record<WhisperModel, WhisperFileBytes>;

/** The dtypes `whisper.worker.ts` requests for a quantization choice on a backend. */
function whisperDtypes(
	quantization: TranscriptionQuantization,
	backend: LocalModelBackend
): WhisperDtypes {
	if (quantization === 'hybrid')
		return backend === 'webgpu'
			? { encoder: 'fp32', decoder: 'q4' }
			: { encoder: 'int8', decoder: 'int8' };
	const dtype = quantization === 'q8' ? 'int8' : quantization;
	return { encoder: dtype, decoder: dtype };
}

function whisperBytes(
	model: WhisperModel,
	quantization: TranscriptionQuantization,
	backend: LocalModelBackend
): number {
	const files = WHISPER_FILE_BYTES[model];
	const dtypes = whisperDtypes(quantization, backend);
	return files.encoder[dtypes.encoder] + files.decoder[dtypes.decoder] + WHISPER_CONFIG_BYTES;
}

function parakeetBytes(backend: LocalModelBackend): number {
	return (
		PARAKEET_FILE_BYTES[
			backend === 'webgpu' ? PARAKEET_FILES.encoderFp16 : PARAKEET_FILES.encoderInt8
		] +
		PARAKEET_FILE_BYTES[PARAKEET_FILES.decoder] +
		PARAKEET_FILE_BYTES[PARAKEET_FILES.preprocessor] +
		PARAKEET_FILE_BYTES[PARAKEET_FILES.vocabulary]
	);
}

/** Bytes a transcription model downloads the first time, for the engine that will run. */
export function transcriptionDownloadBytes(
	model: TranscriptionModel,
	quantization: TranscriptionQuantization,
	backend: LocalModelBackend
): number {
	return model === 'parakeet-tdt-v3'
		? parakeetBytes(backend)
		: whisperBytes(model, quantization, backend);
}

function whisperEntry(model: WhisperModel, name: string, repo: string): LocalModelEntry {
	return {
		id: model,
		name,
		feature: 'transcription',
		runtimeId: 'whisper',
		storage: {
			kind: 'cache',
			cacheName: TRANSFORMERS_CACHE_NAME,
			matchPathFragments: [`/onnx-community/${repo}/`]
		},
		downloadBytes: {
			webgpu: whisperBytes(model, 'hybrid', 'webgpu'),
			wasm: whisperBytes(model, 'hybrid', 'wasm')
		}
	};
}

const both = (bytes: number) =>
	({ webgpu: bytes, wasm: bytes }) satisfies Record<LocalModelBackend, number>;

/** The backend local models pick on this device: WebGPU when the browser exposes it. */
export function preferredModelBackend(): LocalModelBackend {
	return globalThis.navigator?.gpu ? 'webgpu' : 'wasm';
}

let detectedBackend: Promise<LocalModelBackend> | null = null;

/** The backend the model workers will pick: WebGPU only when the browser grants an adapter. */
export function detectModelBackend(): Promise<LocalModelBackend> {
	detectedBackend ??= (async () => {
		const gpu = globalThis.navigator?.gpu;
		if (!gpu) return 'wasm';
		try {
			return (await gpu.requestAdapter()) ? 'webgpu' : 'wasm';
		} catch {
			return 'wasm';
		}
	})();
	return detectedBackend;
}

export const LOCAL_MODELS: readonly LocalModelEntry[] = [
	whisperEntry('whisper-base', 'Whisper Base', 'whisper-base_timestamped'),
	whisperEntry('whisper-small', 'Whisper Small', 'whisper-small_timestamped'),
	whisperEntry('whisper-large', 'Whisper Large v3 Turbo', 'whisper-large-v3-turbo_timestamped'),
	{
		id: 'parakeet',
		name: 'Parakeet',
		feature: 'transcription',
		runtimeId: 'parakeet',
		storage: {
			kind: 'cache',
			cacheName: ONNX_MODEL_CACHE_NAME,
			matchPathFragments: [
				'/parakeet-tdt-0.6b-v3-smoothquant-onnx/',
				'/parakeet-tdt-0.6b-v3-optimized-onnx/'
			]
		},
		downloadBytes: { webgpu: parakeetBytes('webgpu'), wasm: parakeetBytes('wasm') }
	},
	{
		// LiquidAI/LFM2.5-VL-450M-ONNX: fp16 vision and embeddings with shader-f16, fp32 without.
		id: 'scene-captions',
		name: 'LFM2.5-VL',
		feature: 'scene-descriptions',
		runtimeId: 'scene-captions',
		storage: {
			kind: 'cache',
			cacheName: TRANSFORMERS_CACHE_NAME,
			matchPathFragments: ['/lfm2.5-vl-450m-onnx/']
		},
		downloadBytes: { webgpu: 808_759_577, wasm: 808_759_577 }
	},
	{
		// Xenova/all-MiniLM-L6-v2, model_quantized.onnx plus tokenizer.
		id: 'semantic-search',
		name: 'MiniLM',
		feature: 'scene-search',
		runtimeId: 'semantic-search',
		storage: {
			kind: 'cache',
			cacheName: TRANSFORMERS_CACHE_NAME,
			matchPathFragments: ['/all-minilm-l6-v2/']
		},
		downloadBytes: both(23_916_680)
	},
	{
		// Xenova/clip-vit-base-patch32, quantized text and vision halves plus tokenizer.
		id: 'visual-search',
		name: 'CLIP',
		feature: 'visual-search',
		runtimeId: 'visual-search',
		storage: {
			kind: 'cache',
			cacheName: TRANSFORMERS_CACHE_NAME,
			matchPathFragments: ['/clip-vit-base-patch32/']
		},
		downloadBytes: both(157_238_865)
	},
	{
		id: 'kokoro-tts',
		name: 'Kokoro',
		feature: 'voice',
		runtimeId: 'kokoro-tts',
		storage: {
			kind: 'cache',
			cacheName: TRANSFORMERS_CACHE_NAME,
			matchPathFragments: ['/kokoro-82m-v1.0-onnx/']
		},
		downloadBytes: { webgpu: 325_532_232, wasm: 92_361_116 }
	},
	{
		id: 'supertonic-tts',
		name: 'Supertonic 3',
		feature: 'voice',
		runtimeId: 'supertonic-tts',
		storage: {
			kind: 'cache',
			cacheName: ONNX_MODEL_CACHE_NAME,
			matchPathFragments: ['/supertonic-3/']
		},
		downloadBytes: both(398_075_273)
	},
	{
		id: 'ace-step-music',
		name: 'ACE-Step',
		feature: 'music',
		runtimeId: 'ace-step-music',
		storage: { kind: 'ace-step' },
		// The Standard quality asset set; High quality needs more, stated by the music panel.
		downloadBytes: both(ACE_STEP_STANDARD_DOWNLOAD_BYTES)
	},
	{
		id: 'rife-interpolation',
		name: 'RIFE',
		feature: 'smooth-motion',
		runtimeId: 'rife-interpolation',
		storage: {
			kind: 'cache',
			cacheName: ONNX_MODEL_CACHE_NAME,
			matchPathFragments: ['/rife_fp32_timestep/']
		},
		downloadBytes: both(21_604_567)
	}
];

// fallow-ignore-next-line unused-export -- scene-scan.ts loads it through a destructured dynamic import, which Fallow does not trace.
export function localModel(id: string): LocalModelEntry | undefined {
	return LOCAL_MODELS.find((entry) => entry.id === id);
}

/** The model entry that stores a transcription model's files. */
export function transcriptionModelEntry(model: TranscriptionModel): LocalModelEntry {
	return localModel(model === 'parakeet-tdt-v3' ? 'parakeet' : model)!;
}
