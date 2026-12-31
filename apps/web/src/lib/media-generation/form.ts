/**
 * Turns the provider's own description of a model into a form and back into a
 * request. Nothing here knows a model, its limits or its prices.
 */
import type {
	MediaGenerationInput,
	MediaGenerationMode,
	MediaGenerationModel,
	MediaGenerationOption,
	MediaGenerationRun
} from '@openpost/query-catalog';
import { z } from 'zod';
import type { MediaGenerationRequest } from '#lib/query/media-generation.ts';
import { m } from '#lib/paraglide/messages.js';

export type GenerationKind = 'video' | 'image' | 'audio';
/** Reads a value of the provider's list, which can hold any type. */
export const optionValueSchema = z.union([z.string(), z.number(), z.boolean()]);
export type OptionValue = z.infer<typeof optionValueSchema>;
export type OptionValues = Record<string, OptionValue>;
export type InputFiles = Record<string, string[]>;

const KINDS: readonly GenerationKind[] = ['video', 'image', 'audio'];
const INPUT_TYPES = new Set<string>(KINDS);
const OPTION_TYPES = new Set(['string', 'integer', 'number', 'boolean']);
/** Settings people change often. Every other one waits under More settings. */
const MAIN_OPTIONS = new Set(['aspect_ratio', 'duration', 'resolution', 'quality', 'audio']);

/** The kinds a place takes, from its accepted MIME types. */
export function acceptedKinds(accept: readonly string[]): GenerationKind[] {
	return KINDS.filter((kind) =>
		accept.some((type) => type === '*/*' || type.startsWith(`${kind}/`))
	);
}

/** Models with at least one mode this form can fill in. */
export function usableModels(
	models: readonly MediaGenerationModel[],
	kind: string
): MediaGenerationModel[] {
	return models.flatMap((model) => {
		if (model.type !== kind) return [];
		const modes = model.modes.filter(usableMode);
		return modes.length > 0 ? [{ ...model, modes }] : [];
	});
}

function usableMode(mode: MediaGenerationMode): boolean {
	return (
		mode.inputs.every((input) => !input.required || INPUT_TYPES.has(input.type)) &&
		mode.options.every((option) => !option.required || OPTION_TYPES.has(option.type))
	);
}

/** The mode that makes a picture from words, or changes one picture. */
export function imageMode(
	model: MediaGenerationModel,
	operation: 'generate' | 'edit'
): MediaGenerationMode | undefined {
	return model.modes.find((mode) => {
		const required = mode.inputs.filter((input) => input.required);
		if (operation === 'generate') return required.length === 0;
		return required.length === 1 && required[0]?.type === 'image';
	});
}

/** The inputs and options this form can show. One of a new type is left to its default. */
export function modeFields(mode: MediaGenerationMode) {
	const options = mode.options.filter((option) => OPTION_TYPES.has(option.type));
	const main = (option: MediaGenerationOption) => option.required || MAIN_OPTIONS.has(option.name);
	return {
		inputs: mode.inputs.filter((input) => INPUT_TYPES.has(input.type)),
		main: options.filter(main),
		more: options.filter((option) => !main(option))
	};
}

/** What is still missing before the request can be priced or sent. */
export function isComplete(
	mode: MediaGenerationMode,
	prompt: string,
	files: InputFiles,
	values: OptionValues
): boolean {
	const filled = (input: MediaGenerationInput) => (files[input.name]?.length ?? 0) > 0;
	const required = mode.inputs.filter((input) => input.required);
	return (
		required.every(filled) &&
		mode.options.every(
			(option) =>
				!option.required ||
				values[option.name] !== undefined ||
				optionValueSchema.safeParse(option.default).success
		) &&
		(prompt.trim() !== '' || required.length > 0)
	);
}

/** Only what the person changed is sent, so the provider's defaults stay its own. */
export function buildRequest(
	workspaceId: string,
	model: string,
	mode: MediaGenerationMode,
	prompt: string,
	files: InputFiles,
	values: OptionValues
): MediaGenerationRequest {
	const inputs: InputFiles = {};
	for (const input of mode.inputs) {
		const chosen = files[input.name];
		if (chosen?.length) inputs[input.name] = input.list ? chosen : chosen.slice(0, 1);
	}
	const options: OptionValues = {};
	for (const option of mode.options) {
		const value = values[option.name];
		if (value !== undefined && value !== '' && value !== option.default)
			options[option.name] = value;
	}
	return {
		workspace_id: workspaceId,
		model,
		mode: mode.id,
		prompt: prompt.trim(),
		...(Object.keys(inputs).length > 0 && { inputs }),
		...(Object.keys(options).length > 0 && { options })
	};
}

/** Keeps the values another mode also takes. */
export function keepValues(mode: MediaGenerationMode, values: OptionValues): OptionValues {
	return Object.fromEntries(
		mode.options.flatMap((option) => {
			const value = values[option.name];
			return value !== undefined && takes(option, value) ? [[option.name, value]] : [];
		})
	);
}

function takes(option: MediaGenerationOption, value: OptionValue): boolean {
	if (option.values) return option.values.includes(value);
	return valueSchema(option).safeParse(value).success;
}

function valueSchema(option: MediaGenerationOption) {
	const [min, max] = [option.min ?? -Infinity, option.max ?? Infinity];
	if (option.type === 'integer') return z.int().min(min).max(max);
	if (option.type === 'number') return z.number().min(min).max(max);
	return option.type === 'boolean' ? z.boolean() : z.string();
}

/** Keeps chosen files where the mode has an input of the same name, as many as it takes. */
export function keepFiles(mode: MediaGenerationMode, files: InputFiles): InputFiles {
	return Object.fromEntries(
		mode.inputs.flatMap((input) => {
			const chosen = files[input.name];
			return chosen?.length ? [[input.name, chosen.slice(0, input.list ? input.max : 1)]] : [];
		})
	);
}

/** Reads a choice back from a select, which only holds text. */
export function parseChoice(option: MediaGenerationOption, text: string): OptionValue | undefined {
	return optionValueSchema.safeParse(option.values?.find((value) => String(value) === text)).data;
}

interface RunChoices {
	files: InputFiles;
	values: OptionValues;
}

export function runValues(run: MediaGenerationRun): RunChoices {
	return {
		files: Object.fromEntries(Object.entries(run.inputs).map(([name, ids]) => [name, ids ?? []])),
		values: Object.fromEntries(
			Object.entries(run.options).flatMap(([name, value]) => {
				const { data } = optionValueSchema.safeParse(value);
				return data === undefined ? [] : [[name, data]];
			})
		)
	};
}

export function isActive(run: MediaGenerationRun): boolean {
	return run.state !== 'completed' && run.state !== 'failed';
}

const LABELS = {
	// oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- The shape of the picture is what the field sets.
	aspect_ratio: m.image_ai_shape,
	audio: m.video_editor_definition_sound,
	duration: m.video_editor_timer_seconds,
	image: m.common_image,
	images: m.common_images,
	last_image: m.generation_last_frame,
	negative_prompt: m.generation_avoid,
	quality: m.common_quality,
	reference_audios: m.generation_reference_audio,
	reference_images: m.generation_reference_images,
	reference_videos: m.generation_reference_videos,
	resolution: m.video_editor_export_resolution,
	seed: m.video_editor_paper_seed,
	video: m.common_video
} satisfies Record<string, () => string>;

function isKnownField(name: string): name is keyof typeof LABELS {
	return Object.hasOwn(LABELS, name);
}

/** A translated name when OpenPost knows the field, else the provider's own word. */
export function fieldLabel(name: string, type?: string): string {
	// An audio input is a file to choose; an audio option turns sound on or off.
	if (name === 'audio' && type === 'audio') return m.common_audio();
	if (isKnownField(name)) return LABELS[name]();
	const words = name.replaceAll('_', ' ').trim();
	return words.charAt(0).toUpperCase() + words.slice(1);
}

/** How many files an input takes and how long they may be, in as few characters as possible. */
export function inputLimits(input: MediaGenerationInput): string {
	const parts: string[] = [];
	if (input.list && input.max) parts.push(m.generation_up_to({ count: input.max }));
	if (input.min_seconds && input.max_seconds)
		parts.push(`${input.min_seconds}–${input.max_seconds} s`);
	else if (input.max_seconds) parts.push(`≤ ${input.max_seconds} s`);
	else if (input.min_seconds) parts.push(`≥ ${input.min_seconds} s`);
	return parts.join(' · ');
}

/** Two decimals, and a third for amounts where it still matters. */
export function formatMicrousd(cost: number, locale: string): string {
	return new Intl.NumberFormat(locale, {
		style: 'currency',
		currency: 'USD',
		minimumFractionDigits: 2,
		maximumFractionDigits: cost < 100_000 ? 3 : 2
	}).format(cost / 1_000_000);
}
