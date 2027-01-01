/*
 * Turns an author's function body into a complete shader. Transitions take the
 * open gl-transitions form, whose `uniform` lines become settings. All settings
 * travel as single floats and are put together before the author's code runs.
 */
import type { CheckedShaderDefinition } from './schema';
import type { GlslParameterType, DefinitionParameter } from './types';

const UNIFORM_LINE =
	/^[ \t]*uniform[ \t]+(?:(?:lowp|mediump|highp)[ \t]+)?(float|int|bool|vec2|ivec2|vec3|vec4)[ \t]+([A-Za-z_]\w*)[ \t]*(?:=[ \t]*([^;]+?))?[ \t]*(?:\/\*[ \t]*=?([^*]*)\*\/)?[ \t]*;[ \t]*(?:\/\/[ \t]*=?[ \t]*([^\n;]*);?[^\n]*)?$/gm;

function numbersIn(text: string): number[] {
	return [
		...text.replace(/[A-Za-z_]\w*\s*\(/g, '(').matchAll(/-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g)
	].map(Number);
}

function hex(channels: readonly number[]): string {
	return `#${channels
		.map((channel) =>
			Math.round(Math.min(1, Math.max(0, channel)) * 255)
				.toString(16)
				.padStart(2, '0')
		)
		.join('')}`;
}

/** The control for a declared uniform, with a range around its default. */
function parameterFor(type: GlslParameterType, name: string, text: string): DefinitionParameter {
	const numbers = numbersIn(text);
	const first = numbers[0] ?? 0;
	const second = numbers[1] ?? first;
	const room = Math.max(1, Math.abs(first) * 2, Math.abs(second) * 2);
	const low = first < 0 || second < 0 ? -room : 0;
	switch (type) {
		case 'bool':
			return {
				type: 'switch',
				name,
				glsl: type,
				default: text.includes('true')
			};
		case 'vec2':
		case 'ivec2':
			return {
				type: 'point',
				name,
				glsl: type,
				default: { x: first, y: second },
				min: low,
				max: room
			};
		case 'vec3':
		case 'vec4':
			return {
				type: 'color',
				name,
				glsl: type,
				default: hex([first, second, numbers.length > 1 ? (numbers[2] ?? 0) : first])
			};
		default:
			return {
				type: 'number',
				name,
				glsl: type,
				default: first,
				min: low,
				max: room,
				step: type === 'int' ? 1 : 0.01
			};
	}
}

/** Takes `uniform` lines out of the code and returns them as settings; lines keep their numbers. */
export function extractUniforms(source: string) {
	const parameters: DefinitionParameter[] = [];
	const code = source.replace(
		UNIFORM_LINE,
		(_line, type: GlslParameterType, name: string, value = '', inner = '', trailing = '') => {
			parameters.push(parameterFor(type, name, value || inner || trailing));
			return '';
		}
	);
	return { source: code, parameters };
}

function glslType(parameter: DefinitionParameter): GlslParameterType {
	if (parameter.glsl) return parameter.glsl;
	switch (parameter.type) {
		case 'number':
			return 'float';
		case 'color':
			return 'vec3';
		case 'choice':
			return 'int';
		case 'switch':
			return 'bool';
		case 'point':
			return 'vec2';
	}
}

const PARTS = {
	number: [''],
	choice: [''],
	switch: [''],
	color: ['_r', '_g', '_b'],
	point: ['_x', '_y']
};

/** Uniform names of one setting, in the order its value is put together. */
export function uniformNames(parameter: DefinitionParameter): string[] {
	return PARTS[parameter.type].map((part) => `op_p_${parameter.name}${part}`);
}

function assignment(parameter: DefinitionParameter): string {
	const names = uniformNames(parameter);
	const type = glslType(parameter);
	switch (type) {
		case 'int':
			return `int(round(${names[0]}))`;
		case 'bool':
			return `${names[0]} > 0.5`;
		case 'float':
			return names[0]!;
		case 'ivec2':
			return `ivec2(round(vec2(${names.join(', ')})))`;
		case 'vec4':
			return `vec4(${names.join(', ')}, 1.0)`;
		default:
			return `${type}(${names.join(', ')})`;
	}
}

/** Everything around the author's code except `main`, which differs per pipeline. */
function body(definition: CheckedShaderDefinition, prelude: string, entry: string): string {
	const { parameters } = definition;
	return `precision highp int;
${parameters
	.flatMap(uniformNames)
	.map((name) => `uniform float ${name};`)
	.join('\n')}
uniform float op_progress;
uniform float op_width;
uniform float op_height;
${parameters.map((parameter) => `${glslType(parameter)} ${parameter.name};`).join('\n')}
float progress;
vec2 resolution;
${prelude}
#line 1
${definition.source}
#line 1
vec4 opEntry(vec2 opAt) {
  progress = op_progress;
  resolution = vec2(op_width, op_height);
${parameters.map((parameter) => `  ${parameter.name} = ${assignment(parameter)};`).join('\n')}
  ${definition.kind === 'shader-effect' ? 'time = op_time;' : 'ratio = op_width / op_height;'}
  return clamp(${entry}(opAt), 0.0, 1.0);
}
`;
}

function effectPrelude(input: string): string {
	return `uniform float op_time;
float time;
vec4 getColor(vec2 uv) { return texture(${input}, uv); }`;
}

/** Fragment body for the effect compositor, which adds the input texture and `main`. */
export function effectFragmentBody(definition: CheckedShaderDefinition): string {
	return body(definition, effectPrelude('uInputTex'), 'effect');
}

/** A whole shader over two pictures; an effect, which is only tested this way, reads the first. */
export function fragmentSource(definition: CheckedShaderDefinition): string {
	const code =
		definition.kind === 'shader-effect'
			? body(definition, effectPrelude('opFrom'), 'effect')
			: body(
					definition,
					`float ratio;
vec4 getFromColor(vec2 uv) { return texture(opFrom, uv); }
vec4 getToColor(vec2 uv) { return texture(opTo, uv); }`,
					'transition'
				);
	return `#version 300 es
precision highp float;
uniform sampler2D opFrom;
uniform sampler2D opTo;
in vec2 opUv;
out vec4 opColor;
${code}
void main() { opColor = opEntry(opUv); }
`;
}
