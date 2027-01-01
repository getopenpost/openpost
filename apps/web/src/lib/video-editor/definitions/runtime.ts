/*
 * Makes definitions available to every renderer. Preview, posters, agents and
 * the export worker look transitions and effects up in the same two
 * registries, so registering a definition there is all it takes.
 */
import stringify from 'safe-stable-stringify';
import { m } from '#lib/paraglide/messages.js';
import { customGpuEffects } from '../effects/gpu/registry';
import type { GpuProgramDefinition } from '../effects/gpu/types';
import { transitionRegistry, type TransitionRenderer } from '../transitions/registry';
import type { TransitionPropertyValue } from '../project/types';
import type { TransitionDefinition } from '../transitions/types';
import { withoutComments } from './glsl-check';
import { effectSchema, parameterUniforms, transitionParameters } from './parameters';
import { isCheckedDefinition, readDefinition, type CheckedDefinition } from './schema';
import { effectFragmentBody } from './shader-source';
import { createShapeRenderer, decodeShapePictures } from './shape-renderer';
import { definitionStatus } from './status.svelte';
import { drawShaderTransition } from './transition-shader';
import {
	definitionHasCode,
	definitionReference,
	isDefinitionReference,
	isTransitionDefinition,
	type CustomDefinition,
	type CustomTransitionDefinition,
	type DefinitionParameter,
	type DefinitionProblem,
	type ShaderEffectDefinition
} from './types';
import { vetShader } from './vet';

/** Settings every shape transition offers without declaring them. */
function shapeParameters(definition: CustomTransitionDefinition): DefinitionParameter[] {
	if (definition.kind !== 'shape-transition') return definition.parameters;
	const { object, softness } = definition;
	const color = object && !object.image ? (object.color ?? '#ffffff') : null;
	return [
		...(color
			? [
					{
						type: 'color' as const,
						name: 'color',
						label: m.video_editor_marker_color(),
						default: color
					}
				]
			: []),
		{
			type: 'number' as const,
			name: 'softness',
			label: m.video_editor_property_softness(),
			default: softness,
			min: 0,
			max: 0.25,
			step: 0.005
		}
	];
}

function hexOf(uniforms: Record<string, number>): string {
	return `#${['r', 'g', 'b']
		.map((part) =>
			Math.round((uniforms[`op_p_color_${part}`] ?? 1) * 255)
				.toString(16)
				.padStart(2, '0')
		)
		.join('')}`;
}

type Draw = NonNullable<TransitionRenderer['renderCanvas']>;

/** A clip's own settings, which parameterUniforms checks one by one. */
function settings(properties: Parameters<Draw>[6]): Record<string, TransitionPropertyValue> {
	// SAFETY: transitions store TransitionPropertyValue; the registry only widens the type.
	return (properties ?? {}) as Record<string, TransitionPropertyValue>;
}

type CheckedTransitionDefinition = Extract<CheckedDefinition, CustomTransitionDefinition>;

async function transitionDrawing(definition: CheckedTransitionDefinition): Promise<Draw> {
	const parameters = shapeParameters(definition);
	if (definition.kind === 'shader-transition')
		return (context, left, right, progress, _direction, _canvas, properties, reference) =>
			drawShaderTransition(definition, context, left, right, {
				...parameterUniforms(parameters, settings(properties)),
				op_progress: Math.min(1, Math.max(0, progress)),
				op_width: reference?.width ?? context.canvas.width,
				op_height: reference?.height ?? context.canvas.height
			});
	const render = createShapeRenderer(definition, await decodeShapePictures(definition));
	return (context, left, right, progress, _direction, _canvas, properties) => {
		const uniforms = parameterUniforms(parameters, settings(properties));
		render(context, left, right, progress, {
			color: hexOf(uniforms),
			softness: uniforms.op_p_softness!
		});
	};
}

async function registerTransition(definition: CheckedTransitionDefinition): Promise<void> {
	const reference = definitionReference(definition);
	const draw = await transitionDrawing(definition);
	let broken = false;
	const renderer: TransitionRenderer = {
		renderCanvas(context, left, right, progress, direction, canvas, properties, reference_) {
			if (!broken) {
				try {
					draw(context, left, right, progress, direction, canvas, properties ?? {}, reference_);
					return;
				} catch (error) {
					broken = true;
					context.clearRect(0, 0, context.canvas.width, context.canvas.height);
					refuseLater(definition, String(error));
				}
			}
			context.drawImage(
				progress < 0.5 ? left : right,
				0,
				0,
				context.canvas.width,
				context.canvas.height
			);
		}
	};
	const entry: TransitionDefinition = {
		id: reference,
		label: definition.name,
		description: definition.description ?? '',
		category: 'custom',
		icon: 'Sparkles',
		hasDirection: false,
		supportedTimings: ['linear', 'ease-in', 'ease-out', 'ease-in-out', 'cubic-bezier'],
		defaultDuration: 30,
		minDuration: 2,
		maxDuration: 300,
		parameters: transitionParameters(shapeParameters(definition))
	};
	// A draft can change kind and keep its reference.
	customGpuEffects.delete(reference);
	transitionRegistry.registerCustom(reference, entry, renderer, definition.sound);
}

type CheckedEffectDefinition = Extract<CheckedDefinition, ShaderEffectDefinition>;

function registerEffect(definition: CheckedEffectDefinition): void {
	const reference = definitionReference(definition);
	const code = withoutComments(definition.source);
	const usesTime = /\btime\b/.test(code);
	const usesProgress = /\bprogress\b/.test(code);
	const effect: GpuProgramDefinition = {
		id: reference,
		label: definition.name,
		category: 'shader',
		entryPoint: 'opEntry',
		fragmentSource: effectFragmentBody(definition),
		standalone: true,
		...(definition.perPixel && { perPixel: true as const }),
		...((usesTime || usesProgress) && { moves: true as const }),
		schema: effectSchema(definition.parameters),
		uniformValues: (params, width, height, time, progress = 0) => ({
			...parameterUniforms(definition.parameters, params),
			op_width: width,
			op_height: height,
			op_time: time,
			op_progress: progress
		}),
		onFailure: (reason) => refuseLater(definition, reason)
	};
	transitionRegistry.removeCustom(reference);
	customGpuEffects.set(reference, effect);
}

/** Rendering may run inside a derived value, where status cannot change. */
function refuseLater(definition: CustomDefinition, reason: string): void {
	queueMicrotask(() =>
		definitionStatus.refuse(definitionReference(definition), definition.name, [{ message: reason }])
	);
}

/** Whether a transition or effect can be drawn now; read again when one becomes ready. */
export function definitionIsReady(reference: string): boolean {
	void definitionStatus.revision;
	return (
		!isDefinitionReference(reference) ||
		customGpuEffects.has(reference) ||
		Boolean(transitionRegistry.getDefinition(reference))
	);
}

/** Registered content by reference, so an unchanged definition keeps its programs. */
const registered = new Map<string, string>();

/** Removes a custom transition or effect from every renderer. */
export function unregisterDefinition(reference: string): void {
	registered.delete(reference);
	customGpuEffects.delete(reference);
	transitionRegistry.removeCustom(reference);
	definitionStatus.changed();
}

/** Clears every custom registration and status before opening another project. */
export function clearRegisteredDefinitions(): void {
	for (const reference of [...registered.keys()]) {
		customGpuEffects.delete(reference);
		transitionRegistry.removeCustom(reference);
	}
	registered.clear();
	definitionStatus.clear();
}

/** References the page has already vetted and registered with matching content. */
export function vettedDefinitions(definitions: readonly CustomDefinition[] | undefined): string[] {
	if (!definitions?.length) return [];
	return definitions
		.filter((definition) => {
			const reference = definitionReference(definition);
			return (
				registered.get(reference) === stringify(definition) &&
				!definitionStatus.problemsOf(reference)
			);
		})
		.map(definitionReference);
}

/** Problems that keep a definition from running here, or none once it is registered. */
export async function registerDefinition(
	definition: CheckedDefinition,
	options?: { skipTiming?: boolean }
): Promise<DefinitionProblem[]> {
	const reference = definitionReference(definition);
	if (!isCheckedDefinition(definition)) {
		const reading = readDefinition(definition);
		if (!reading.ok) {
			unregisterDefinition(reference);
			return reading.problems;
		}
		definition = reading.definition;
	}
	const content = stringify(definition);
	if (registered.get(reference) === content) return definitionStatus.problemsOf(reference) ?? [];
	if (definitionHasCode(definition) && !options?.skipTiming) {
		const verdict = vetShader(definition);
		if (!verdict.ok) {
			unregisterDefinition(reference);
			return verdict.problems;
		}
	}
	try {
		if (isTransitionDefinition(definition)) await registerTransition(definition);
		else registerEffect(definition);
	} catch {
		unregisterDefinition(reference);
		return [{ message: m.video_editor_definition_error_picture() }];
	}
	registered.set(reference, content);
	definitionStatus.accept(reference);
	definitionStatus.changed();
	return [];
}

/** Registers checked definitions; what cannot run is reported and shows a plain cut. */
export async function prepareDefinitions(
	definitions: readonly CheckedDefinition[],
	options?: { skipTiming?: ReadonlySet<string> }
): Promise<void> {
	for (const definition of definitions) {
		const reference = definitionReference(definition);
		const problems = await registerDefinition(definition, {
			skipTiming: options?.skipTiming?.has(reference)
		});
		if (problems.length > 0) definitionStatus.refuse(reference, definition.name, problems);
	}
}
