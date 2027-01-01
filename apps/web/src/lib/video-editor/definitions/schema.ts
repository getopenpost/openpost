/*
 * What a stored or imported definition may contain. Definitions come from
 * other people, so shapes are path data only, pictures are small raster files
 * held in the definition, and everything has a size limit.
 */
import { z } from 'zod';
import { m } from '#lib/paraglide/messages.js';
import { NAMED_EASINGS } from '../timeline/easing';
import {
	checkShader,
	MAX_SHADER_LENGTH,
	readsOnlyItsPixel,
	shaderNameIsAllowed
} from './glsl-check';
import {
	definitionHasCode,
	type CustomDefinition,
	type DefinitionProblem,
	type ShaderDefinition
} from './types';

const CHECKED_DEFINITION: unique symbol = Symbol('checked-definition');

type Checked<T extends CustomDefinition> = T extends CustomDefinition
	? T & { readonly [CHECKED_DEFINITION]: true }
	: never;

/** A definition that passed `readDefinition`; only this module can produce one. */
export type CheckedDefinition = Checked<CustomDefinition>;
export type CheckedShaderDefinition = Extract<CheckedDefinition, ShaderDefinition>;

function markChecked(definition: CustomDefinition): CheckedDefinition {
	Object.defineProperty(definition, CHECKED_DEFINITION, { value: true });
	const pending: object[] = [definition];
	for (let at = 0; at < pending.length; at++) {
		const current = pending[at]!;
		if (Object.isFrozen(current)) continue;
		Object.freeze(current);
		for (const child of Object.values(current)) {
			if (child instanceof Object) pending.push(child);
		}
	}
	// SAFETY: CHECKED_DEFINITION was just defined as `true` on this deeply frozen parsed definition.
	return definition as CheckedDefinition;
}

/** Runtime proof that `definition` came from `readDefinition` in this realm and cannot be mutated. */
export function isCheckedDefinition(definition: CustomDefinition): definition is CheckedDefinition {
	return CHECKED_DEFINITION in definition && Object.isFrozen(definition);
}

/** About 6 MB for all definitions of a project, well under a cloud document's 16 MB. */
export const MAX_DEFINITIONS_LENGTH = 6_000_000;
const MAX_IMAGE_LENGTH = 1_400_000;
const HEX = /^#[0-9a-f]{6}$/i;
const PATH = /^\s*[Mm][MmLlHhVvCcSsQqTtAaZz0-9eE+\-.,\s]*$/;

const label = z.string().trim().max(60).optional();
const choiceValue = z.string().trim().min(1).max(60);
const glsl = z.enum(['float', 'int', 'bool', 'vec2', 'ivec2', 'vec3', 'vec4']).optional();
const parameterName = z.string().refine(shaderNameIsAllowed, {
	error: () => m.video_editor_definition_error_setting_name()
});
const finite = z.number().min(-100_000).max(100_000);

const GLSL_FOR = {
	number: ['float', 'int'],
	color: ['vec3', 'vec4'],
	choice: ['int', 'float'],
	switch: ['bool'],
	point: ['vec2', 'ivec2']
};

/** Settings of a shader, each of which becomes an ordinary inspector control. */
const parameterSchema = z
	.discriminatedUnion('type', [
		z.object({
			type: z.literal('number'),
			name: parameterName,
			label,
			glsl,
			default: finite,
			min: finite,
			max: finite,
			step: z.number().positive().max(100_000).optional()
		}),
		z.object({
			type: z.literal('color'),
			name: parameterName,
			label,
			glsl,
			default: z.string().regex(HEX)
		}),
		z.object({
			type: z.literal('choice'),
			name: parameterName,
			label,
			glsl,
			default: choiceValue,
			options: z
				.array(z.object({ value: choiceValue, label }))
				.min(2)
				.max(24)
		}),
		z.object({
			type: z.literal('switch'),
			name: parameterName,
			label,
			glsl,
			default: z.boolean()
		}),
		z.object({
			type: z.literal('point'),
			name: parameterName,
			label,
			glsl,
			default: z.object({ x: finite, y: finite }),
			min: finite.optional(),
			max: finite.optional()
		})
	])
	.refine(
		(value) =>
			(!value.glsl || GLSL_FOR[value.type].includes(value.glsl)) &&
			(value.type !== 'number' ||
				(value.min < value.max && value.default >= value.min && value.default <= value.max)) &&
			(value.type !== 'choice' || value.options.some((option) => option.value === value.default)),
		{ error: () => m.video_editor_definition_error_setting_range() }
	);
export const parametersSchema = z
	.array(parameterSchema)
	.max(24)
	.refine((list) => new Set(list.map(({ name }) => name)).size === list.length, {
		error: () => m.video_editor_definition_error_setting_twice()
	});

export const pathsSchema = z
	.array(
		z
			.string()
			.max(40_000)
			.regex(PATH, { error: () => m.video_editor_definition_error_path() })
	)
	.min(1)
	.max(64)
	.refine((paths) => paths.join('').length <= 120_000);
export const viewBoxSchema = z
	.tuple([finite, finite, z.number().positive().max(100_000), z.number().positive().max(100_000)])
	.describe('x, y, width and height of the drawing the paths belong to');

const pixels = z.number().int().min(1).max(4096);
const imageFields = {
	data: z
		.string()
		.max(MAX_IMAGE_LENGTH)
		.regex(/^data:image\/(?:png|webp|jpeg);base64,[A-Za-z0-9+/]+=*$/),
	width: pixels,
	height: pixels
};
const imageSchema = z.object(imageFields);
const channel = z.enum(['alpha', 'luma']);

const EASINGS = NAMED_EASINGS.map(({ id }) => id);

export const keyframesSchema = z
	.array(
		z.object({
			at: z.number().min(0).max(1).describe('Share of the transition, 0 at its start'),
			x: z.number().min(-20).max(20).default(0.5).describe('Centre, as a share of the frame width'),
			y: z
				.number()
				.min(-20)
				.max(20)
				.default(0.5)
				.describe('Centre, as a share of the frame height'),
			scale: z.number().min(0).max(200).default(1).describe('1 fits the shape inside the frame'),
			rotation: z.number().min(-7200).max(7200).default(0).describe('Degrees'),
			easing: z.enum(EASINGS).optional()
		})
	)
	.min(1)
	.max(60);

export const objectFields = {
	paths: pathsSchema.optional(),
	color: z.string().regex(HEX).optional(),
	strokeWidth: z.number().positive().max(10_000).optional()
};
const soundSchema = z.object({
	mediaId: z.string().min(1).max(200),
	name: z.string().max(300),
	durationSeconds: z.number().positive().max(60),
	volume: z.number().min(0).max(2),
	leadSeconds: z.number().min(0).max(10)
});

const base = {
	id: z.string().regex(/^[a-z0-9-]{1,80}$/),
	version: z.number().int().min(1).max(1_000_000),
	name: z.string().trim().min(1).max(120),
	description: z.string().max(1000).optional(),
	createdAt: z.number().finite(),
	removed: z.boolean().optional(),
	sound: soundSchema.optional()
};
export const sourceSchema = z.string().min(1).max(MAX_SHADER_LENGTH);

const definitionSchema = z.discriminatedUnion('kind', [
	z.object({
		...base,
		kind: z.literal('shape-transition'),
		shape: z.discriminatedUnion('type', [
			z.object({
				type: z.literal('path'),
				paths: pathsSchema,
				viewBox: viewBoxSchema
			}),
			z.object({
				type: z.literal('image'),
				image: imageSchema,
				channel,
				invert: z.boolean().optional()
			}),
			z.object({
				type: z.literal('matte'),
				matte: z.object({
					...imageFields,
					columns: z.number().int().min(1).max(32),
					rows: z.number().int().min(1).max(32),
					frames: z.number().int().min(1).max(256)
				}),
				channel,
				invert: z.boolean().optional()
			})
		]),
		reveal: z.enum(['inside', 'behind']),
		fit: z.enum(['contain', 'cover']),
		keyframes: keyframesSchema,
		softness: z.number().min(0).max(0.25),
		object: z.object({ ...objectFields, image: imageSchema.optional() }).optional()
	}),
	z.object({
		...base,
		kind: z.literal('shader-transition'),
		source: sourceSchema,
		parameters: parametersSchema
	}),
	z.object({
		...base,
		kind: z.literal('shader-effect'),
		source: sourceSchema,
		parameters: parametersSchema,
		perPixel: z.boolean().optional()
	})
]);

type DefinitionReading =
	| { ok: true; definition: CheckedDefinition }
	| { ok: false; problems: DefinitionProblem[] };

/** Reads one definition from outside, with every check that needs no graphics card. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- this is the parser for untrusted files and agent input.
export function readDefinition(value: unknown): DefinitionReading {
	const parsed = definitionSchema.safeParse(value);
	if (!parsed.success)
		return {
			ok: false,
			problems: parsed.error.issues.slice(0, 10).map((issue) => ({
				message: `${issue.path.join('.')}: ${issue.message}`
			}))
		};
	const definition: CustomDefinition = parsed.data;
	if (!definitionHasCode(definition)) return { ok: true, definition: markChecked(definition) };
	const problem = checkShader(
		definition.source,
		definition.kind === 'shader-effect' ? 'effect' : 'transition',
		definition.parameters.map(({ name }) => name)
	);
	if (problem) return { ok: false, problems: [problem] };
	if (
		definition.kind === 'shader-effect' &&
		definition.perPixel &&
		!readsOnlyItsPixel(definition.source)
	)
		return {
			ok: false,
			problems: [{ message: m.video_editor_definition_error_per_pixel() }]
		};
	return { ok: true, definition: markChecked(definition) };
}

/** A project's definitions, without the ones this editor would refuse. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- this is the parser for untrusted project JSON.
export function readDefinitions(value: unknown): CheckedDefinition[] {
	if (!Array.isArray(value)) return [];
	let length = 0;
	return value.slice(0, 1000).flatMap((entry) => {
		const reading = readDefinition(entry);
		if (!reading.ok) return [];
		length += JSON.stringify(reading.definition).length;
		return length <= MAX_DEFINITIONS_LENGTH ? [reading.definition] : [];
	});
}
