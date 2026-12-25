/*
 * One setting of a definition as the inspector, the keyframe editor and the
 * shader see it. Points become two numbers, so each axis has a field and keys.
 */
/* oxlint-disable anti-slop/no-runtime-typeof -- Stored settings can be damaged or belong to another version, so each value is checked before it reaches a shader. */
import type { GpuParamSchema, GpuParamValue } from '../effects/gpu/types';
import type { TransitionPropertyValue } from '../project/types';
import type { TransitionParameterDefinition } from '../transitions/types';
import type { DefinitionParameter } from './types';
import { uniformNames } from './shader-source';

type Value = GpuParamValue | TransitionPropertyValue | undefined;

export function parameterLabel(parameter: DefinitionParameter): string {
	if (parameter.label) return parameter.label;
	const words = parameter.name
		.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
		.replaceAll('_', ' ')
		.trim()
		.toLowerCase();
	return words.charAt(0).toUpperCase() + words.slice(1);
}

function rgb(hex: string): [number, number, number] {
	const channel = (at: number) => Number.parseInt(hex.slice(at, at + 2), 16) / 255;
	return [channel(1), channel(3), channel(5)];
}

function numberOr(value: Value, fallback: number, min: number, max: number): number {
	const number = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
	return Math.min(max, Math.max(min, number));
}

const AXES = ['x', 'y'] as const;

/** Uniform values for stored settings; a missing or damaged value falls back to its default. */
export function parameterUniforms(
	parameters: readonly DefinitionParameter[],
	values: Readonly<Record<string, Value>>
) {
	const uniforms: Record<string, number> = {};
	for (const parameter of parameters) {
		const value = values[parameter.name];
		const names = uniformNames(parameter);
		switch (parameter.type) {
			case 'number':
				uniforms[names[0]!] = numberOr(value, parameter.default, parameter.min, parameter.max);
				break;
			case 'switch':
				uniforms[names[0]!] = Number(value === undefined ? parameter.default : Boolean(value));
				break;
			case 'choice': {
				const index = (wanted: Value) =>
					parameter.options.findIndex((option) => option.value === wanted);
				uniforms[names[0]!] = Math.max(
					0,
					index(value) < 0 ? index(parameter.default) : index(value)
				);
				break;
			}
			case 'color': {
				const channels = Array.isArray(value)
					? value
					: rgb(
							typeof value === 'string' && /^#[0-9a-f]{6}/i.test(value) ? value : parameter.default
						);
				names.forEach((name, at) => (uniforms[name] = numberOr(channels[at], 0, 0, 1)));
				break;
			}
			case 'point':
				AXES.forEach((axis, at) => {
					uniforms[names[at]!] = numberOr(
						values[`${parameter.name}_${axis}`],
						parameter.default[axis],
						parameter.min ?? 0,
						parameter.max ?? 1
					);
				});
		}
	}
	return uniforms;
}

interface NumberField {
	key: string;
	label: string;
	default: number;
	min: number;
	max: number;
	step: number;
}

function numberFields(parameter: DefinitionParameter): NumberField[] {
	const label = parameterLabel(parameter);
	if (parameter.type === 'number') {
		const { min, max } = parameter;
		const step = parameter.step ?? (parameter.glsl === 'int' ? 1 : (max - min) / 100);
		return [
			{
				key: parameter.name,
				label,
				default: parameter.default,
				min,
				max,
				step
			}
		];
	}
	if (parameter.type !== 'point') return [];
	const { min = 0, max = 1 } = parameter;
	return AXES.map((axis) => ({
		key: `${parameter.name}_${axis}`,
		label: `${label} ${axis.toUpperCase()}`,
		default: parameter.default[axis],
		min,
		max,
		step: parameter.glsl === 'ivec2' ? 1 : (max - min) / 100
	}));
}

const optionList = (parameter: Extract<DefinitionParameter, { type: 'choice' }>) =>
	parameter.options.map(({ value, label = value }) => ({ value, label }));

export function effectSchema(parameters: readonly DefinitionParameter[]): GpuParamSchema[] {
	return parameters.flatMap((parameter): GpuParamSchema[] => {
		const base = { name: parameter.name, label: parameterLabel(parameter) };
		switch (parameter.type) {
			case 'color':
				return [{ ...base, type: 'color', default: parameter.default }];
			case 'switch':
				return [{ ...base, type: 'boolean', default: parameter.default }];
			case 'choice':
				return [
					{
						...base,
						type: 'select',
						default: parameter.default,
						options: optionList(parameter)
					}
				];
			default:
				return numberFields(parameter).map(({ key, ...field }) => ({
					...field,
					name: key
				}));
		}
	});
}

export function transitionParameters(
	parameters: readonly DefinitionParameter[]
): TransitionParameterDefinition[] {
	return parameters.flatMap((parameter): TransitionParameterDefinition[] => {
		const base = { key: parameter.name, label: parameterLabel(parameter) };
		switch (parameter.type) {
			case 'color':
				return [
					{
						...base,
						type: 'color',
						valueFormat: 'rgb-array',
						defaultValue: rgb(parameter.default)
					}
				];
			case 'switch':
				return [{ ...base, type: 'switch', defaultValue: Number(parameter.default) }];
			case 'choice':
				return [
					{
						...base,
						type: 'select',
						defaultValue: parameter.default,
						options: optionList(parameter)
					}
				];
			default:
				return numberFields(parameter).map(({ default: defaultValue, ...field }) => ({
					...field,
					type: 'number',
					defaultValue
				}));
		}
	});
}
