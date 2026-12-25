/*
 * Transitions and effects people and agents make themselves. The Create
 * editor saves through the same store, so both write the same versions.
 * The heavy parts (compiler, media baking, contact sheet) load on first use.
 */
import { z } from 'zod';
import { m } from '#lib/paraglide/messages.js';
import {
	keyframesSchema,
	objectFields,
	parametersSchema,
	pathsSchema,
	sourceSchema,
	viewBoxSchema
} from '../definitions/schema';
import { projectDefinitions, yourDefinitions } from '../definitions/project';
import type { DefinitionDraft } from '../definitions/store.svelte';
import {
	definitionHasCode,
	definitionReference,
	type CustomDefinition,
	type DefinitionProblem,
	type ShapeSource,
	type ShapeTransitionDefinition
} from '../definitions/types';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { commandFailure, defineEditorCommand } from './types';

const loadStore = () => import('../definitions/store.svelte');

const mediaId = z.string().min(1);
const shapeSchema = z
	.object({
		paths: pathsSchema.optional().describe('SVG path data, for example "M50 0A50 50 0 1 1 49 0Z"'),
		viewBox: viewBoxSchema.optional(),
		mediaId: mediaId
			.optional()
			.describe('An image or video of this project used as the shape, instead of paths'),
		channel: z
			.enum(['alpha', 'luma'])
			.optional()
			.describe('What of the image or video is the shape: its opacity or its brightness'),
		invert: z.boolean().optional()
	})
	.refine((shape) => Boolean(shape.paths) !== Boolean(shape.mediaId), {
		error: 'Give either paths or mediaId'
	});
const objectSchema = z.object({
	...objectFields,
	mediaId: mediaId.optional().describe('A picture of this project that moves with the shape')
});
const soundSchema = z.object({
	mediaId: mediaId.describe('A sound file of this project'),
	volume: z.number().min(0).max(2).optional(),
	leadSeconds: z.number().min(0).max(10).optional().describe('How long before the cut it starts')
});

const nameFields = {
	name: z.string().trim().min(1).max(120),
	description: z.string().max(1000).optional()
};
const transitionFields = {
	shape: shapeSchema.optional(),
	keyframes: keyframesSchema.optional(),
	reveal: z
		.enum(['inside', 'behind'])
		.optional()
		.describe('Show the next clip inside the shape, or everywhere the shape has passed'),
	fit: z.enum(['contain', 'cover']).optional(),
	softness: z.number().min(0).max(0.25).optional(),
	object: objectSchema
		.nullable()
		.optional()
		.describe('Draws the shape, or its own paths or picture, on top'),
	sound: soundSchema.nullable().optional()
};
const shaderFields = {
	source: sourceSchema.optional(),
	parameters: parametersSchema.optional()
};
const transitionArgs = z.object({
	...nameFields,
	...transitionFields,
	...shaderFields
});
const effectArgs = z.object({
	...nameFields,
	source: sourceSchema,
	parameters: parametersSchema.optional(),
	perPixel: z.boolean().optional()
});
type TransitionArgs = z.infer<typeof transitionArgs>;

function explained(problems: readonly DefinitionProblem[]): string {
	return problems
		.map(({ line, message }) =>
			line ? m.video_editor_definition_line({ line, message }) : message
		)
		.join('\n');
}

const invalid = (problems: readonly DefinitionProblem[]) =>
	commandFailure('invalid-definition', explained(problems));

async function shapeSource(shape: NonNullable<TransitionArgs['shape']>): Promise<ShapeSource> {
	const { paths, viewBox = [0, 0, 100, 100], channel, invert } = shape;
	if (paths) return { type: 'path', paths, viewBox };
	const media = await import('../definitions/media');
	const id = shape.mediaId!;
	return media.mediaIsVideo(id)
		? {
				type: 'matte',
				matte: await media.bakeMatte(id),
				channel: channel ?? 'luma',
				invert
			}
		: {
				type: 'image',
				image: await media.bakeImage(id),
				channel: channel ?? 'alpha',
				invert
			};
}

/** Lays given fields over the current version; whatever is missing stays or takes its default. */
async function transitionDraft(
	args: Partial<TransitionArgs>,
	current?: CustomDefinition
): Promise<DefinitionDraft | null> {
	const { name = current?.name ?? '', description = current?.description } = args;
	const sound =
		args.sound === undefined
			? current?.sound
			: args.sound
				? (await import('../definitions/media')).definitionSound(args.sound.mediaId, args.sound)
				: undefined;
	const known = current?.kind === 'shape-transition' ? current : undefined;
	if (args.shape || (known && !args.source)) {
		if (args.source || (current && !known)) return null;
		return {
			kind: 'shape-transition',
			name,
			description,
			sound,
			shape: args.shape ? await shapeSource(args.shape) : known!.shape,
			reveal: args.reveal ?? known?.reveal ?? 'inside',
			fit: args.fit ?? known?.fit ?? 'contain',
			softness: args.softness ?? known?.softness ?? 0,
			keyframes: (args.keyframes ?? known?.keyframes ?? GROWING).toSorted((a, b) => a.at - b.at),
			object: await drawnObject(args.object, known)
		};
	}
	const code = current?.kind === 'shader-transition' ? current : undefined;
	const source = args.source ?? code?.source;
	if (!source || (current && !code)) return null;
	return {
		kind: 'shader-transition',
		name,
		description,
		sound,
		source,
		parameters: args.parameters ?? keptParameters(code, args.source)
	};
}

/** A shape that grows from nothing until it covers a wide frame. */
const GROWING: ShapeTransitionDefinition['keyframes'] = [
	{ at: 0, x: 0.5, y: 0.5, scale: 0, rotation: 0, easing: 'ease-in' },
	{ at: 1, x: 0.5, y: 0.5, scale: 4, rotation: 0 }
];

async function drawnObject(
	object: TransitionArgs['object'],
	known?: ShapeTransitionDefinition
): Promise<ShapeTransitionDefinition['object']> {
	if (object === undefined) return known?.object;
	if (!object) return undefined;
	const { mediaId: picture, ...rest } = object;
	return picture
		? {
				...rest,
				image: await (await import('../definitions/media')).bakeImage(picture)
			}
		: rest;
}

/** Settings the new code still reads. */
function keptParameters(current: CustomDefinition | undefined, source: string | undefined) {
	if (!current || !definitionHasCode(current)) return [];
	return source === undefined
		? current.parameters
		: current.parameters.filter(({ name }) => new RegExp(`\\b${name}\\b`).test(source));
}

function summary(definition: CustomDefinition, used: ReadonlySet<string>) {
	const reference = definitionReference(definition);
	return {
		definitionId: definition.id,
		name: definition.name,
		kind: definition.kind,
		version: definition.version,
		// The id `transition.apply` or `effect.add` takes.
		reference,
		containsCode: definitionHasCode(definition),
		inUse: used.has(reference)
	};
}

function saved(definition: CustomDefinition) {
	return {
		ok: true as const,
		changed: true,
		definitionId: definition.id,
		version: definition.version,
		reference: definitionReference(definition),
		...(definitionHasCode(definition) && { parameters: definition.parameters })
	};
}

const needsOne = () =>
	commandFailure('invalid-definition', m.video_editor_definition_error_one_kind());
const missing = () => commandFailure('missing', m.video_editor_definition_missing());

const defineTransitionCommand = defineEditorCommand({
	id: 'transition.define',
	label: m.video_editor_definition_create_transition,
	scope: 'global',
	description:
		'Create and save a custom shape (SVG paths or image/video matte with 0..1 keyframes) or GLSL shader transition (gl-transitions vec4 transition(vec2 uv)). Returns definitionId and reference to pass to transition.apply as presentation.',
	keywords: ['custom transition', 'shader', 'glsl', 'svg', 'matte', 'wipe'],
	args: transitionArgs,
	run: async (_ctx, args) => {
		const draft = await transitionDraft(args);
		if (!draft) return needsOne();
		const result = await (await loadStore()).saveDefinition(draft);
		return result.ok ? saved(result.definition) : invalid(result.problems);
	}
});

const defineEffectCommand = defineEditorCommand({
	id: 'effect.define',
	label: m.video_editor_definition_create_effect,
	scope: 'global',
	description:
		'Create and save a custom GLSL ES 3.00 shader effect with vec4 effect(vec2 uv) using getColor(uv), time, progress and resolution. Set perPixel true only if it samples uv alone. Returns definitionId and reference for effect.add kind.',
	keywords: ['custom effect', 'shader', 'glsl', 'filter', 'code'],
	args: effectArgs,
	run: async (_ctx, { parameters = [], ...args }) => {
		const { saveDefinition } = await loadStore();
		const result = await saveDefinition({
			kind: 'shader-effect',
			...args,
			parameters
		});
		return result.ok ? saved(result.definition) : invalid(result.problems);
	}
});

const listDefinitionsCommand = defineEditorCommand({
	id: 'definition.list',
	palette: false,
	label: m.video_editor_definition_yours,
	scope: 'global',
	description:
		'List custom transitions and effects saved in this project, with each definitionId, kind, version, reference and inUse flag. Read only.',
	keywords: ['custom', 'shaders', 'transitions', 'effects', 'saved'],
	args: z.object({}),
	run: async () => {
		const { referencesInProject } = await loadStore();
		const used = referencesInProject();
		return {
			ok: true as const,
			definitions: yourDefinitions().map((definition) => summary(definition, used))
		};
	}
});

const target = {
	definitionId: z.string().min(1).describe('Custom definition id from definition.list'),
	version: z.number().int().min(1).optional().describe('Saved version number; defaults to latest')
};

function findDefinition(args: { definitionId: string; version?: number }) {
	return args.version === undefined
		? yourDefinitions().find(({ id }) => id === args.definitionId)
		: projectDefinitions().find(
				({ id, version }) => id === args.definitionId && version === args.version
			);
}

const getDefinitionCommand = defineEditorCommand({
	id: 'definition.get',
	label: m.video_editor_definition_yours,
	scope: 'global',
	description:
		'Read one custom transition or effect by definitionId (and optional version, default latest): its code and parameters or shape and keyframes. Read only.',
	keywords: ['custom', 'inspect', 'shader', 'code', 'definition'],
	args: z.object(target),
	run: async (_ctx, args) => {
		const definition = findDefinition(args);
		if (!definition) return missing();
		return {
			ok: true as const,
			reference: definitionReference(definition),
			definition: JSON.parse(
				JSON.stringify(definition, (key, value) => (key === 'data' ? undefined : value))
			)
		};
	}
});

const updateDefinitionCommand = defineEditorCommand({
	id: 'definition.update',
	label: m.common_edit,
	scope: 'global',
	description:
		'Save a new version of an existing custom transition or effect with the given fields updated. Existing clips keep their old version unless updateClips is true (open sequence only).',
	keywords: ['edit', 'custom', 'shader', 'version', 'modify'],
	args: z.object({
		definitionId: z.string().min(1),
		name: nameFields.name.optional(),
		description: nameFields.description,
		...transitionFields,
		...shaderFields,
		perPixel: z.boolean().optional(),
		updateClips: z
			.boolean()
			.optional()
			.describe('Update clips in the active sequence to the new version; default false')
	}),
	run: async (_ctx, { definitionId, updateClips, perPixel, ...args }) => {
		const store = await loadStore();
		const current = findDefinition({ definitionId });
		if (!current) return missing();
		const draft: DefinitionDraft | null =
			current.kind === 'shader-effect'
				? {
						kind: 'shader-effect',
						name: args.name ?? current.name,
						description: args.description ?? current.description,
						source: args.source ?? current.source,
						parameters: args.parameters ?? keptParameters(current, args.source),
						perPixel: perPixel ?? current.perPixel
					}
				: await transitionDraft(args, current);
		if (!draft) return needsOne();
		const result = await store.saveDefinition(draft, definitionId);
		if (!result.ok) return invalid(result.problems);
		return {
			...saved(result.definition),
			updatedClips: updateClips ? store.updateClipsToNewest(definitionId) : 0
		};
	}
});

const removeDefinitionCommand = defineEditorCommand({
	id: 'definition.remove',
	label: m.common_delete,
	scope: 'global',
	description:
		'Remove a custom transition or effect from the project gallery by definitionId. Clips already using it keep working and still export.',
	keywords: ['delete', 'custom', 'shader', 'gallery'],
	args: z.object({ definitionId: z.string().min(1) }),
	run: async (_ctx, { definitionId }) =>
		(await loadStore()).removeDefinition(definitionId)
			? { ok: true as const, changed: true, definitionId }
			: missing()
});

const SHEET_HEIGHT = 180;

const testDefinitionCommand = defineEditorCommand({
	id: 'definition.test',
	palette: false,
	label: m.video_editor_definition_test,
	scope: 'global',
	description:
		'Validate and preview a custom transition or effect without saving or editing clips; pass definitionId, transition or effect. Read only; returns valid, problems with line numbers and a 5-frame progress strip (0% to 100%).',
	keywords: ['preview', 'validate', 'compile', 'shader', 'custom'],
	args: z.object({
		definitionId: target.definitionId.optional(),
		version: target.version,
		transition: transitionArgs.partial({ name: true }).optional(),
		effect: effectArgs.partial({ name: true }).optional()
	}),
	run: async (_ctx, { definitionId, version, transition, effect }) => {
		const store = await loadStore();
		const name = m.video_editor_definition_test();
		const draft = transition
			? await transitionDraft({ name, ...transition })
			: effect
				? {
						kind: 'shader-effect' as const,
						name,
						...effect,
						parameters: effect.parameters ?? []
					}
				: null;
		const definition = definitionId
			? findDefinition({ definitionId, version })
			: draft && store.definitionFromDraft(draft);
		if (!definition) return definitionId ? missing() : needsOne();
		const result = await store.admitDefinition(definition);
		if (!result.ok) return { ok: true as const, valid: false, problems: result.problems };
		const [{ definitionSheet }, { encodeEditorSheet }] = await Promise.all([
			import('../definitions/sheet'),
			import('#lib/editor-agent/preview.ts')
		]);
		const ratio = sequenceStore.activeWidth / sequenceStore.activeHeight;
		const size = {
			width: Math.max(32, Math.min(320, Math.round(SHEET_HEIGHT * ratio))),
			height: SHEET_HEIGHT
		};
		return {
			ok: true as const,
			valid: true,
			problems: [],
			shows_progress: [0, 0.25, 0.5, 0.75, 1],
			...(await encodeEditorSheet(await definitionSheet(result.reference, size)))
		};
	}
});

export const definitionCommands = [
	defineTransitionCommand,
	defineEffectCommand,
	listDefinitionsCommand,
	getDefinitionCommand,
	updateDefinitionCommand,
	removeDefinitionCommand,
	testDefinitionCommand
];
