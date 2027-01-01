import { describe, expect, it } from 'vitest';
import { m } from '#lib/paraglide/messages.js';
import { checkShader } from './glsl-check';
import { BULLET, CIRCLE_LOGO, EFFECT_START, FILM_BURN, OUTLINES } from './examples';
import { prepareDefinitions, registerDefinition } from './runtime';
import { isCheckedDefinition, readDefinition } from './schema';
import { effectFragmentBody, extractUniforms, fragmentSource } from './shader-source';
import type { CustomDefinition, ShaderDefinition } from './types';
import { vetShader } from './vet';

const effect = (body: string) => `vec4 effect(vec2 uv) {\n${body}\nreturn getColor(uv);\n}`;

const base = { id: 'test-1', version: 1, name: 'Test', createdAt: 1 };

describe('checkShader', () => {
	it.each([
		['the film burn', FILM_BURN.source, 'transition'],
		['the starting effect', EFFECT_START.source, 'effect'],
		[
			'a bounded loop',
			effect('vec4 sum = vec4(0.0);\nfor (int i = 0; i < 8; i++) { sum += getColor(uv); }'),
			'effect'
		],
		[
			'a loop to a named constant',
			`const int COUNT = 6;\n${effect('for (int i = 0; i < COUNT; ++i) { getColor(uv); }')}`,
			'effect'
		],
		[
			'a loop to a block-local constant',
			effect('const int COUNT = 8;\nfor (int i = 0; i < COUNT; i++) { getColor(uv); }'),
			'effect'
		],
		[
			'a float loop inside mediump range',
			effect('for (float t = 0.0; t < 1.0; t += 0.05) { uv.x += t * 0.01; }'),
			'effect'
		],
		[
			'a descending integer loop',
			effect('for (int i = 10; i >= 0; i -= 2) { uv.x += float(i) * 0.01; }'),
			'effect'
		],
		[
			'reading a parenthesized loop counter without writing it',
			effect('for (int i = 0; i < 8; i++) { float x = float((i)) + (i) * 0.1; }'),
			'effect'
		],
		[
			'gl-transitions precision boilerplate',
			`#ifdef GL_ES\nprecision mediump float;\n#endif\n${effect('return getColor(uv);')}`,
			'effect'
		],
		[
			'a bounded loop inside a switch case',
			effect(
				'switch (0) { case 0: for (int i = 0; i < 4; i++) { uv.x += 0.01; } break; default: break; }'
			),
			'effect'
		],
		[
			'bounded arrays and unsized array constructors',
			effect(
				'float a[8]; float b[] = float[](1.0, 2.0); for (int i = 0; i < 2; i++) { uv.x += a[i] + b[i]; }'
			),
			'effect'
		],
		[
			'overloaded helper functions',
			`float f(float x) { return x * 0.5; }\nvec2 f(vec2 p) { return vec2(f(p.x), f(p.y)); }\n${effect('uv = f(uv);')}`,
			'effect'
		],
		[
			'a lowp float precision directive without an unsafe loop',
			`precision lowp float;\n${effect('uv.x += 0.1;')}`,
			'effect'
		],
		[
			'a mediump int precision directive with a small loop',
			`precision mediump int;\n${effect('for (int i = 0; i < 8; i++) { uv.x += 0.01; }')}`,
			'effect'
		],
		[
			'an inline highp float declaration',
			effect('highp float scale = 1.0; uv.x *= scale;'),
			'effect'
		],
		[
			'a macro with large numbers for colour scaling',
			`#define COLOR_SCALE 1e9\n${effect('uv.x += 1.0 / COLOR_SCALE;')}`,
			'effect'
		],
		[
			'a four-element array sized with a shift or unsigned literal',
			effect('float a[1 << 2]; float b[4u]; uv.x += a[0] + b[0];'),
			'effect'
		],
		[
			'a loop counter passed as the read-only first argument of modf',
			effect(
				'float whole = 0.0;\nfor (float i = 0.0; i < 8.0; i += 1.0) { uv.x += modf(i * 0.5, whole); }'
			),
			'effect'
		],
		[
			'four iterations starting at 5000',
			effect('for (int i = 5000; i < 5004; i++) { uv.x += 0.01; }'),
			'effect'
		],
		[
			'small float steps at default highp precision',
			effect('for (float i = 0.0; i < 1.0; i += 0.001) { uv.x += 0.0001; }'),
			'effect'
		],
		[
			'an explicit highp float loop after mediump default',
			`precision mediump float;\n${effect('for (highp float i = 0.0; i < 1.0; i += 0.001) { uv.x += 0.0001; }')}`,
			'effect'
		]
	] as const)('accepts %s', (_name, source, kind) => {
		const { source: body } = extractUniforms(source);
		expect(checkShader(body, kind)).toBeNull();
	});

	it.each([
		['a while loop', 'while (true) { uv.x += 1.0; }'],
		['a do loop', 'do { uv.x += 1.0; } while (uv.x < 3.0);'],
		['a loop without an end', 'for (;;) { uv.x += 1.0; }'],
		['a loop that depends on the picture', 'for (int i = 0; i < int(uv.x * 9.0); i++) { }'],
		['a loop that never advances', 'for (int i = 0; i < 9; i += 0) { }'],
		['a loop that resets its counter', 'for (int i = 0; i < 9; i++) { i = 0; }'],
		['a parenthesized loop counter assignment', 'for (int i = 0; i < 9; i++) { (i) = 0; }'],
		['a doubly parenthesized loop counter increment', 'for (int i = 0; i < 9; i++) { ((i))++; }'],
		['a parenthesized loop counter prefix decrement', 'for (int i = 0; i < 9; i++) { --(i); }'],
		['a swizzled loop counter write', 'for (int i = 0; i < 9; i++) { (i).x = 0; }'],
		[
			'a built-in out parameter writing the loop counter',
			'for (float i = 0.0; i < 9.0; i += 1.0) { modf(0.0, i); }'
		],
		[
			'a 32-bit int loop that wraps past INT_MAX',
			'for (int i = 2147483000; i < 2147483647; i += 1000) { uv.x += 0.01; }'
		],
		[
			'a float loop that stalls in mediump precision',
			'for (float i = 2048.0; i < 2050.0; i += 1.0) { uv.x += 0.01; }'
		],
		[
			'a float loop with a step too small for mediump',
			'for (float i = 0.0; i < 1.0; i += 0.0001) { uv.x += 0.01; }'
		],
		[
			'an octal loop step that evaluates to zero on the GPU',
			'for (int i = 0; i < 10; i += 010 - 8) { uv.x += 0.01; }'
		],
		[
			'a loop bound with intermediate 32-bit overflow',
			'for (int i = 0; i < 2147483647 + 2147483647 - 4294967290; i++) { uv.x += 0.01; }'
		],
		[
			'an unbounded loop hidden after a switch case',
			'switch (0) { case 0: for (;;) uv.x += 1.0; }'
		],
		[
			'an unbounded loop hidden after switch default',
			'switch (0) { default: for (;;) uv.x += 1.0; }'
		],
		['an array sized with a bit shift', 'float a[1 << 16];'],
		['an array sized with a hex literal', 'float a[0x10000];'],
		['an array sized with an unsigned literal', 'float a[1000u];'],
		['an array constructor with an unknown size', 'float[1 << 16] a;'],
		[
			'an inferred array constructor with 257 elements',
			`float a[] = float[](${Array.from({ length: 257 }, () => '0.0').join(',')});`
		],
		[
			'a highp float loop whose step disappears at 2^24',
			'for (float i = 16777216.0; i < 16777220.0; i += 1.0) { uv.x += 0.01; }'
		],
		['a textureSize call', 'ivec2 s = textureSize(opFrom, 0);'],
		['a texture read of its own', 'vec4 c = texture(getColor, uv);'],
		['a macro that hides code', '#define LOOP while(true)']
	])('refuses %s and names the line', (_name, statement) => {
		const needsMediump = statement.includes('2048.0') || statement.includes('0.0001');
		const source = needsMediump
			? `precision mediump float;\nvec4 effect(vec2 uv) {\n${statement}\nreturn getColor(uv);\n}`
			: effect(statement);
		expect(checkShader(source, 'effect')?.line).toBe(needsMediump ? 3 : 2);
	});

	it('refuses a mediump int loop that wraps past 16-bit signed max', () => {
		const source = `precision mediump int;
vec4 effect(vec2 uv) {
  for (int i = 32760; i < 32767; i += 10) { uv.x += 0.01; }
  return getColor(uv);
}`;
		expect(checkShader(source, 'effect')?.line).toBe(3);
	});

	it('refuses a lowp float loop that exceeds lowp range', () => {
		const source = `precision lowp float;
vec4 effect(vec2 uv) {
  for (float i = 0.0; i < 3.0; i += 0.5) { uv.x += 0.01; }
  return getColor(uv);
}`;
		expect(checkShader(source, 'effect')?.line).toBe(3);
	});

	it('uses an upper bound for decimal float loops at the operation ceiling', () => {
		// 28 iterations * 256 / 28 vs 29 iterations: with 9 picture reads per step,
		// 28 * 9 = 252 <= 256, while 29 * 9 = 261 > 256.
		const nineReads = Array.from({ length: 9 }, () => 'uv += getColor(uv).rg;').join(' ');
		const source = effect(`for (float i = 0.0; i < 2.8; i += 0.1) { ${nineReads} }`);
		expect(checkShader(source, 'effect')).not.toBeNull();
	});

	it('refuses empty nested loops that exceed the work limit', () => {
		const nest = 'for (int a = 0; a < 1000; a++) { for (int b = 0; b < 1000; b++) {} }';
		expect(checkShader(effect(nest), 'effect')).not.toBeNull();
	});

	it('refuses a const shadowed by a comma declaration and parenthesized write', () => {
		const source = `const int N = 1;
vec4 effect(vec2 uv) {
  int a, N;
  (N) = 100000;
  for (int i = 0; i < N; i++) { uv.x += 0.01; }
  return getColor(uv);
}`;
		expect(checkShader(source, 'effect')).not.toBeNull();
	});

	it('refuses a local const from another function used as a loop bound', () => {
		const source = `void helper() {
  const float time = 1.0;
}
vec4 effect(vec2 uv) {
  for (float i = 0.0; i < time; i += 1.0) { uv.x += 0.01; }
  return getColor(uv);
}`;
		expect(checkShader(source, 'effect')).not.toBeNull();
	});

	it('refuses a #define placed after the loop that uses its name', () => {
		const source = `vec4 effect(vec2 uv) {
  int N = 100000;
  for (int i = 0; i < N; i++) { uv.x += 0.01; }
  return getColor(uv);
}
#define N 1`;
		expect(checkShader(source, 'effect')).not.toBeNull();
	});

	it('refuses backslash line continuation in comments', () => {
		const source = `vec4 effect(vec2 uv) {
  // comment \\
  /*
  for (;;) { uv.x += 1.0; }
  // */
  return getColor(uv);
}`;
		expect(checkShader(source, 'effect')).not.toBeNull();
	});

	it('refuses self-recursive functions', () => {
		const source = `float f(float x) { return f(x); }
vec4 effect(vec2 uv) { return vec4(f(uv.x)); }`;
		expect(checkShader(source, 'effect')).not.toBeNull();
	});

	it('refuses nested loops that add up to too much work', () => {
		const nest =
			'for (int a = 0; a < 200; a++) { for (int b = 0; b < 200; b++) { for (int c = 0; c < 200; c++) { uv += 0.1; } } }';
		expect(checkShader(effect(nest), 'effect')).not.toBeNull();
	});

	it('refuses work hidden in functions that call each other', () => {
		const layers = Array.from({ length: 8 }, (_, at) =>
			at === 0
				? 'float f0(float x) { return x * 1.1; }'
				: `float f${at}(float x) { for (int i = 0; i < 30; i++) { x += f${at - 1}(x); } return x; }`
		).join('\n');
		expect(checkShader(`${layers}\n${effect('uv.x = f7(uv.x);')}`, 'effect')).not.toBeNull();
	});

	it('refuses code without its entry function', () => {
		expect(checkShader('float other(vec2 uv) { return uv.x; }', 'transition')).not.toBeNull();
	});
});

describe('extractUniforms', () => {
	it('turns gl-transitions uniform lines into settings and keeps line numbers', () => {
		const { source, parameters } = extractUniforms(
			'uniform float size; // = 0.2\nuniform bool flip; // = true\nuniform vec3 tint; // = vec3(1.0, 0.0, 0.0)\nvec4 transition(vec2 uv) { return vec4(size); }'
		);
		expect(parameters).toMatchObject([
			{ name: 'size', type: 'number', default: 0.2 },
			{ name: 'flip', type: 'switch', default: true },
			{ name: 'tint', type: 'color', default: '#ff0000' }
		]);
		expect(source.split('\n')[3]).toContain('vec4 transition');
	});
});

describe('readDefinition', () => {
	it.each([
		['circle logo', CIRCLE_LOGO],
		['bullet', BULLET],
		['film burn', FILM_BURN],
		['starting effect', EFFECT_START]
	])('reads the %s example', (_name, example) => {
		// Saving takes the uniform lines out of the code first.
		const code = 'source' in example ? extractUniforms(example.source) : {};
		const reading = readDefinition({ ...base, ...example, ...code });
		expect(reading).toMatchObject({ ok: true });
		if (reading.ok) {
			expect(isCheckedDefinition(reading.definition)).toBe(true);
			expect(Object.isFrozen(reading.definition)).toBe(true);
			if (reading.definition.kind !== 'shape-transition') {
				expect(Object.isFrozen(reading.definition.parameters)).toBe(true);
				if (reading.definition.parameters[0])
					expect(Object.isFrozen(reading.definition.parameters[0])).toBe(true);
			} else {
				expect(Object.isFrozen(reading.definition.shape)).toBe(true);
				expect(Object.isFrozen(reading.definition.keyframes)).toBe(true);
			}
			// Crossing structuredClone or JSON storage drops the checked mark.
			expect(isCheckedDefinition(structuredClone(reading.definition))).toBe(false);
		}
	});

	const shaped = { ...base, ...BULLET };
	const withPath = (path: string) => ({
		...shaped,
		shape: { type: 'path', paths: [path], viewBox: [0, 0, 100, 100] }
	});
	const withImage = (data: string) => ({
		...shaped,
		shape: {
			type: 'image',
			channel: 'alpha',
			image: { data, width: 10, height: 10 }
		}
	});
	it.each(Object.entries(OUTLINES))('reads the %s outline', (_name, path) => {
		expect(readDefinition(withPath(path))).toMatchObject({ ok: true });
	});

	it.each([
		['script instead of a path', withPath('<script>alert(1)</script>')],
		['a reference inside a path', withPath('url(https://example.test/a.svg)')],
		['an oversized path', withPath(`M0 0${'L1 1'.repeat(100_000)}`)],
		['a remote picture', withImage('https://example.test/a.png')],
		['an SVG picture', withImage('data:image/svg+xml;base64,PHN2Zy8+')],
		['no keyframes', { ...shaped, keyframes: [] }],
		['a colour that is not a colour', { ...shaped, object: { color: 'url(#a)' } }],
		['an id that is not one', { ...shaped, id: '../x' }],
		['an unknown kind', { ...shaped, kind: 'script' }],
		[
			'a setting named like something built in',
			{
				...base,
				kind: 'shader-effect',
				source: EFFECT_START.source,
				parameters: [{ type: 'number', name: 'gl_FragCoord', default: 0, min: 0, max: 1 }]
			}
		],
		[
			'a local const that shares a setting name used in another function loop',
			{
				...base,
				kind: 'shader-effect',
				source:
					'void helper() { const int count = 1; }\nvec4 effect(vec2 uv) {\nfor (int i = 0; i < count; i++) { uv.x += 0.01; }\nreturn getColor(uv);\n}',
				parameters: [
					{ type: 'number', name: 'count', glsl: 'int', default: 100000, min: 0, max: 100000 }
				]
			}
		]
	])('refuses %s', (_name, value) => {
		expect(readDefinition(value).ok).toBe(false);
	});

	it('requires checked definitions at compile time and runtime', async () => {
		const unchecked = (definition: CustomDefinition, shader: ShaderDefinition) => {
			// @ts-expect-error plain CustomDefinition must go through readDefinition first
			void registerDefinition(definition);
			// @ts-expect-error plain CustomDefinition array must go through readDefinitions first
			void prepareDefinitions([definition]);
			// @ts-expect-error plain ShaderDefinition must go through readDefinition first
			void vetShader(shader);
			// @ts-expect-error plain ShaderDefinition cannot build shader source
			void fragmentSource(shader);
			// @ts-expect-error plain ShaderDefinition cannot build effect body
			void effectFragmentBody(shader);
		};
		expect(unchecked).toBeInstanceOf(Function);

		// Even if a caller bypasses TypeScript, registerDefinition runs readDefinition before compiling.
		const unverified: CustomDefinition = {
			...base,
			id: 'bypass-attempt',
			kind: 'shader-effect',
			parameters: [],
			source: 'vec4 effect(vec2 uv) { while (true) {} return getColor(uv); }'
		};
		const problems = await registerDefinition(
			// SAFETY: intentionally verifying the runtime fallback for unchecked definitions.
			unverified as Parameters<typeof registerDefinition>[0]
		);
		expect(problems).toEqual([{ line: 1, message: m.video_editor_definition_error_while() }]);

		const badShape: CustomDefinition = {
			...base,
			id: 'bad-shape-bypass',
			...BULLET,
			shape: { type: 'path', paths: ['<script>alert(1)</script>'], viewBox: [0, 0, 100, 100] }
		};
		const shapeProblems = await registerDefinition(
			// SAFETY: intentionally verifying the runtime fallback for unchecked shape definitions.
			badShape as Parameters<typeof registerDefinition>[0]
		);
		expect(shapeProblems[0]?.message).toContain(m.video_editor_definition_error_path());
	});
});
