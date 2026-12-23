import type {
	EngineTranscriptWord,
	PCMChunk,
	TranscriptionQuantization
} from '@openpost/editor-shared/transcript';
import { DETECT_LANGUAGE } from '@openpost/editor-shared/transcript';
import { installTranscriptionWorker, postMain } from './transcription-worker';

import {
	updateDownloadProgress,
	type DownloadProgressCache
} from '../../../local-ai/download-progress';
import { joinTranscriptWords } from '../transcript-text';
import { resolveWhisperWordTimings, type RawWhisperWord } from '../lib/whisper-word-timings';
import { getWhisperWebGpuBatchSize } from '../lib/whisper-runtime-options';
import { likeliestLanguage } from '../lib/spoken-language';
import { env, pipeline, Tensor } from '@huggingface/transformers';

const logger = console;

const WHISPER_CHUNK_SECONDS = 30;
const WHISPER_STRIDE_SECONDS = 5;
const WHISPER_TASK = 'transcribe';

type WhisperPipelineOptions = {
	sampling_rate: number;
	task: string;
	language?: string;
	return_timestamps?: 'word';
	chunk_length_s?: number;
	stride_length_s?: number;
	batch_size?: number;
	force_full_sequences?: boolean;
	top_k?: number;
	do_sample?: boolean;
};

type WhisperPipelineResult = {
	text?: string;
	chunks?: RawWhisperWord[];
};

type ASRPipeline = ((
	input: Float32Array,
	options: WhisperPipelineOptions
) => Promise<WhisperPipelineResult>) & {
	processor: (samples: Float32Array) => Promise<{ input_features: Tensor }>;
	model: ((inputs: {
		input_features: Tensor;
		decoder_input_ids: Tensor;
	}) => Promise<{ logits: Tensor }>) & {
		generation_config: { decoder_start_token_id: number; lang_to_id: Record<string, number> };
	};
};

interface ProgressInfo {
	status?: string;
	file?: string;
	progress?: number;
	loaded?: number;
	total?: number;
}

interface TransformersModule {
	env: {
		useBrowserCache: boolean;
		allowLocalModels: boolean;
		backends: {
			onnx: {
				wasm: {
					wasmPaths?: string;
				};
			};
		};
	};
	pipeline: (
		task: string,
		modelId: string,
		options: {
			device: 'webgpu' | 'wasm';
			dtype: Record<string, string> | string;
			progress_callback?: (progress: ProgressInfo) => void;
			session_options?: { graphOptimizationLevel: string };
		}
	) => Promise<ASRPipeline>;
}

let asrPipeline: ASRPipeline | null = null;
let currentModelId: string | null = null;
let activeDevice: 'webgpu' | 'wasm' = 'wasm';
let language: string | undefined;
let reportedEstimatedBytes = 0;

installTranscriptionWorker({
	name: 'Whisper',
	initialize(message) {
		language = message.language;
		return initPipeline(message.modelId, message.quantization ?? 'hybrid');
	},
	transcribe: transcribeChunk,
	join: joinTranscriptWords
});

async function initPipeline(
	modelId: string,
	quantization: TranscriptionQuantization
): Promise<void> {
	postMain({ type: 'progress', event: { stage: 'downloading', progress: 0 } });
	reportedEstimatedBytes = 0;

	try {
		env.useBrowserCache = true;
		env.allowLocalModels = false;
		const wasm = env.backends.onnx.wasm;
		if (wasm) {
			if (!globalThis.crossOriginIsolated) wasm.numThreads = 1;
		}

		if (asrPipeline && currentModelId !== modelId) {
			// SAFETY: transformers pipeline instances expose optional dispose for cache eviction; intersection adds only optional cleanup.
			const disposable = asrPipeline as ASRPipeline & { dispose?: () => Promise<void> | void };
			await disposable.dispose?.();
			asrPipeline = null;
		}

		if (!asrPipeline || currentModelId !== modelId) {
			currentModelId = modelId;
			const downloadCache: DownloadProgressCache = new Map();
			const progressCallback = (progress: ProgressInfo) => {
				if (progress.status !== 'progress') {
					return;
				}

				const downloadProgress = updateDownloadProgress(progress, downloadCache);
				if (!downloadProgress) return;

				if (downloadProgress.total > reportedEstimatedBytes) {
					reportedEstimatedBytes = downloadProgress.total;
					postMain({ type: 'runtime', info: { estimatedBytes: downloadProgress.total } });
				}

				postMain({
					type: 'progress',
					event: {
						stage: 'downloading',
						progress: downloadProgress.fraction,
						receivedBytes: downloadProgress.loaded,
						totalBytes: downloadProgress.total
					}
				});
			};

			// SAFETY: @huggingface/transformers pipeline export matches TransformersModule contract for automatic-speech-recognition; narrow untyped import to typed overload.
			const createPipeline = pipeline as TransformersModule['pipeline'];
			const loadPipeline = async (device: 'webgpu' | 'wasm') => {
				const dtype =
					quantization === 'hybrid'
						? device === 'webgpu'
							? { encoder_model: 'fp32', decoder_model_merged: 'q4' }
							: { encoder_model: 'int8', decoder_model_merged: 'int8' }
						: quantization === 'q8'
							? 'int8'
							: quantization;
				const pipelineOptions: Parameters<TransformersModule['pipeline']>[2] = {
					device,
					dtype,
					progress_callback: progressCallback
				};
				if (device === 'wasm') {
					pipelineOptions.session_options = { graphOptimizationLevel: 'disabled' };
				}
				return createPipeline('automatic-speech-recognition', modelId, pipelineOptions);
			};

			const adapter = await navigator.gpu?.requestAdapter().catch(() => null);
			if (!adapter) {
				asrPipeline = await loadPipeline('wasm');
				activeDevice = 'wasm';
				postMain({ type: 'runtime', info: { backend: 'wasm' } });
			} else {
				try {
					asrPipeline = await loadPipeline('webgpu');
					activeDevice = 'webgpu';
					postMain({ type: 'runtime', info: { backend: 'webgpu' } });
				} catch (error) {
					logger.warn(
						`[OpenPost transcription] WebGPU initialization failed: ${
							error instanceof Error ? error.message : String(error)
						}. Falling back to WASM.`
					);
					asrPipeline = await loadPipeline('wasm');
					activeDevice = 'wasm';
					postMain({ type: 'runtime', info: { backend: 'wasm' } });
				}
			}

			// Weights are down; what remains is graph compile + the pre-warm inference below,
			// neither of which reports progress.
			postMain({ type: 'progress', event: { stage: 'preparing', progress: 0 } });
			try {
				const warmupOptions: WhisperPipelineOptions = {
					sampling_rate: 16_000,
					task: WHISPER_TASK
				};
				if (language && language !== DETECT_LANGUAGE) {
					warmupOptions.language = language;
				}
				await asrPipeline(new Float32Array(1_600), warmupOptions);
			} catch {
				// Ignore pre-warm failures. Real inference may still succeed.
			}
		}
	} catch (error) {
		currentModelId = null;
		asrPipeline = null;
		throw error;
	}
}

/** Asks the model which language the first half minute is in. */
async function detectLanguage(asr: ASRPipeline, samples: Float32Array): Promise<string> {
	const { input_features } = await asr.processor(
		samples.subarray(0, WHISPER_CHUNK_SECONDS * 16_000)
	);
	const { decoder_start_token_id: start, lang_to_id } = asr.model.generation_config;
	const { logits } = await asr.model({
		input_features,
		decoder_input_ids: new Tensor('int64', [BigInt(start)], [1, 1])
	});
	// SAFETY: this model's logits are float32, the only type its ONNX files export.
	return likeliestLanguage(logits.data as Float32Array, lang_to_id, navigator.languages);
}

async function transcribeChunk(chunk: PCMChunk): Promise<EngineTranscriptWord[]> {
	if (!asrPipeline) throw new Error('Whisper is not ready');
	if (language === DETECT_LANGUAGE) {
		language = await detectLanguage(asrPipeline, chunk.samples);
		postMain({ type: 'runtime', info: { language } });
	}
	const pipelineOptions: WhisperPipelineOptions = {
		sampling_rate: 16_000,
		return_timestamps: 'word',
		chunk_length_s: WHISPER_CHUNK_SECONDS,
		stride_length_s: WHISPER_STRIDE_SECONDS,
		batch_size: activeDevice === 'webgpu' ? getWhisperWebGpuBatchSize(currentModelId ?? '') : 1,
		force_full_sequences: false,
		top_k: 0,
		do_sample: false,
		task: WHISPER_TASK
	};
	if (language) {
		pipelineOptions.language = language;
	}
	const result = await asrPipeline(chunk.samples, pipelineOptions);

	return resolveWhisperWordTimings(
		result.chunks ?? [],
		chunk.timestamp,
		chunk.samples.length / 16_000
	);
}
