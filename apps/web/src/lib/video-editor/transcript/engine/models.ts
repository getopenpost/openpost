import type {
	ResolvedTranscriptionEngine,
	TranscriptionModel,
	TranscriptionQuantization
} from '@openpost/editor-shared/transcript';

// Whisper Base is the smallest model whose coverage holds up on ordinary speech (Tiny's
// quantized decoder ended a 30 s window after two seconds of words). It downloads 80 to 210 MB.
export const DEFAULT_TRANSCRIPTION_MODEL: TranscriptionModel = 'whisper-base';
const PARAKEET_FALLBACK_MODEL: TranscriptionModel = 'whisper-base';

export const TRANSCRIPTION_MODEL_OPTIONS = [
	{
		value: 'parakeet-tdt-v3',
		label: 'Parakeet (fast)',
		description: 'Fastest for 25 European languages. Requires WebGPU.',
		license: 'CC-BY-4.0'
	},
	{
		value: 'whisper-base',
		label: 'Whisper Base',
		description: 'Good speed and broad language coverage.',
		license: 'MIT'
	},
	{
		value: 'whisper-small',
		label: 'Whisper Small',
		description: 'More accurate, with a larger download.',
		license: 'MIT'
	},
	{
		value: 'whisper-large',
		label: 'Whisper Large v3 Turbo',
		description: 'Highest quality and highest memory use.',
		license: 'MIT'
	}
] as const satisfies ReadonlyArray<{
	value: TranscriptionModel;
	label: string;
	description: string;
	license: string;
}>;

export const TRANSCRIPTION_QUANTIZATION_OPTIONS = [
	{ value: 'hybrid', label: 'Balanced' },
	{ value: 'fp16', label: 'FP16' },
	{ value: 'q8', label: 'Q8' },
	{ value: 'q4', label: 'Q4' },
	{ value: 'fp32', label: 'FP32' }
] as const satisfies ReadonlyArray<{ value: TranscriptionQuantization; label: string }>;

const PARAKEET_SUPPORTED_LANGUAGES: ReadonlySet<string> = new Set([
	'en',
	'es',
	'fr',
	'de',
	'bg',
	'hr',
	'cs',
	'da',
	'nl',
	'et',
	'fi',
	'el',
	'hu',
	'it',
	'lv',
	'lt',
	'mt',
	'pl',
	'pt',
	'ro',
	'sk',
	'sl',
	'sv',
	'ru',
	'uk'
]);

export const TRANSCRIPTION_LANGUAGE_OPTIONS = [
	{ value: '', label: 'Auto-detect' },
	{ value: 'en', label: 'English' },
	{ value: 'pt', label: 'Portuguese' },
	{ value: 'es', label: 'Spanish' },
	{ value: 'fr', label: 'French' },
	{ value: 'de', label: 'German' },
	{ value: 'it', label: 'Italian' },
	{ value: 'ja', label: 'Japanese' },
	{ value: 'ko', label: 'Korean' },
	{ value: 'zh', label: 'Chinese' },
	{ value: 'ru', label: 'Russian' },
	{ value: 'uk', label: 'Ukrainian' },
	{ value: 'nl', label: 'Dutch' },
	{ value: 'pl', label: 'Polish' }
] as const;

function hasWebGpu(): boolean {
	return typeof navigator !== 'undefined' && 'gpu' in navigator && navigator.gpu != null;
}

export function resolveTranscriptionEngine(
	model: TranscriptionModel,
	language: string | undefined,
	options: { webgpu?: boolean } = {}
): ResolvedTranscriptionEngine {
	if (model !== 'parakeet-tdt-v3') return { engine: 'whisper', model };
	const normalized = language?.trim().toLowerCase();
	if (normalized && !PARAKEET_SUPPORTED_LANGUAGES.has(normalized)) {
		return { engine: 'whisper', model: PARAKEET_FALLBACK_MODEL, fallbackReason: 'language' };
	}
	if (!(options.webgpu ?? hasWebGpu())) {
		return { engine: 'whisper', model: PARAKEET_FALLBACK_MODEL, fallbackReason: 'no-webgpu' };
	}
	return { engine: 'parakeet', model };
}

/**
 * The model for an agent that names none. The agent reads and cuts by these words, and on a
 * Portuguese lecture Whisper Base got most opening sentences wrong and took five times as long as
 * Parakeet. A model the person chose themselves stays.
 */
export function agentTranscriptionModel(
	chosen: TranscriptionModel,
	language: string | undefined
): TranscriptionModel {
	if (chosen !== DEFAULT_TRANSCRIPTION_MODEL || !language) return chosen;
	const { engine } = resolveTranscriptionEngine('parakeet-tdt-v3', language);
	return engine === 'parakeet' ? 'parakeet-tdt-v3' : chosen;
}
