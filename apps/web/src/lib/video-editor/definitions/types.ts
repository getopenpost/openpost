/*
 * Transitions and effects people and agents make themselves. A definition is
 * plain data in the project document, so projects, copies, bundles and the
 * library carry it. Every edit appends a version; clips store the reference
 * of the version they were given and keep it until they are updated.
 */
import type { NamedEasing } from '../project/types';

interface ParameterBase {
	/** The name the shader reads. */
	name: string;
	label?: string;
}

/** Shader types a setting can have; the default follows from the control. */
export type GlslParameterType = 'float' | 'int' | 'bool' | 'vec2' | 'ivec2' | 'vec3' | 'vec4';

export type DefinitionParameter = ParameterBase & {
	glsl?: GlslParameterType;
} & (
		| {
				type: 'number';
				default: number;
				min: number;
				max: number;
				step?: number;
		  }
		| { type: 'color'; default: string }
		| {
				type: 'choice';
				default: string;
				options: { value: string; label?: string }[];
		  }
		| { type: 'switch'; default: boolean }
		| {
				type: 'point';
				default: { x: number; y: number };
				min?: number;
				max?: number;
		  }
	);

/** A picture inside the definition itself, always a passive raster image. */
export interface DefinitionImage {
	data: string;
	width: number;
	height: number;
}

/** A video matte baked to a grid of frames, so export needs no second decoder. */
export interface DefinitionMatte extends DefinitionImage {
	columns: number;
	rows: number;
	frames: number;
}

export type ShapeSource =
	| { type: 'path'; paths: string[]; viewBox: [number, number, number, number] }
	| {
			type: 'image';
			image: DefinitionImage;
			channel: 'alpha' | 'luma';
			invert?: boolean;
	  }
	| {
			type: 'matte';
			matte: DefinitionMatte;
			channel: 'alpha' | 'luma';
			invert?: boolean;
	  };

/** Position is a share of the frame, scale 1 fits the shape inside it. */
export interface ShapeKeyframe {
	at: number;
	x: number;
	y: number;
	scale: number;
	rotation: number;
	/** Curve towards the next keyframe. */
	easing?: NamedEasing;
}

/** What is drawn over the reveal and moves with the shape. */
interface ShapeObject {
	/** Defaults to the shape's own paths. */
	paths?: string[];
	image?: DefinitionImage;
	color?: string;
	/** Draws an outline of this width in shape units instead of a fill. */
	strokeWidth?: number;
}

/** A sound file of the project that plays with the cut. */
export interface DefinitionSound {
	mediaId: string;
	name: string;
	durationSeconds: number;
	volume: number;
	/** Seconds before the cut at which the sound starts. */
	leadSeconds: number;
}

interface DefinitionBase {
	/** Shared by all versions. */
	id: string;
	version: number;
	name: string;
	description?: string;
	createdAt: number;
	/** Hidden from the gallery; clips that use it keep working. */
	removed?: boolean;
	sound?: DefinitionSound;
}

export interface ShapeTransitionDefinition extends DefinitionBase {
	kind: 'shape-transition';
	shape: ShapeSource;
	/** The next clip shows inside the shape, or everywhere the shape has passed. */
	reveal: 'inside' | 'behind';
	/** `cover` fills the frame at scale 1 instead of fitting inside it. */
	fit: 'contain' | 'cover';
	keyframes: ShapeKeyframe[];
	/** Edge softness as a share of the frame height. */
	softness: number;
	object?: ShapeObject;
}

interface ShaderTransitionDefinition extends DefinitionBase {
	kind: 'shader-transition';
	source: string;
	parameters: DefinitionParameter[];
}

export interface ShaderEffectDefinition extends DefinitionBase {
	kind: 'shader-effect';
	source: string;
	parameters: DefinitionParameter[];
	/** Each pixel depends on that pixel alone, so the picture may be made smaller first. */
	perPixel?: boolean;
}

export type CustomTransitionDefinition = ShapeTransitionDefinition | ShaderTransitionDefinition;
export type ShaderDefinition = ShaderTransitionDefinition | ShaderEffectDefinition;
export type CustomDefinition = CustomTransitionDefinition | ShaderEffectDefinition;

export interface DefinitionProblem {
	/** Line in the author's code, from 1. */
	line?: number;
	message: string;
}

const REFERENCE_PREFIX = 'custom-';

/** What a clip stores: a transition presentation or an effect id. */
export function definitionReference(definition: Pick<CustomDefinition, 'id' | 'version'>): string {
	return `${REFERENCE_PREFIX}${definition.id}-v${definition.version}`;
}

export function isDefinitionReference(id: string): boolean {
	return id.startsWith(REFERENCE_PREFIX);
}

export function definitionHasCode<T extends CustomDefinition>(
	definition: T
): definition is Extract<T, ShaderDefinition> {
	return definition.kind !== 'shape-transition';
}

export function isTransitionDefinition<T extends CustomDefinition>(
	definition: T
): definition is Extract<T, CustomTransitionDefinition> {
	return definition.kind !== 'shader-effect';
}

/** The newest version of every family that has not been removed. */
export function currentDefinitions<T extends CustomDefinition>(definitions: readonly T[]): T[] {
	const newest = new Map<string, T>();
	for (const definition of definitions) {
		const known = newest.get(definition.id);
		if (!known || known.version < definition.version) newest.set(definition.id, definition);
	}
	return [...newest.values()].filter((definition) => !definition.removed);
}
