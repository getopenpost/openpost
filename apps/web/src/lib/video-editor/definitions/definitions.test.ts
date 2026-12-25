import { describe, expect, it } from 'vitest';
import { checkShader } from './glsl-check';
import { BULLET, CIRCLE_LOGO, EFFECT_START, FILM_BURN, OUTLINES } from './examples';
import { readDefinition } from './schema';
import { extractUniforms } from './shader-source';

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
		['a texture read of its own', 'vec4 c = texture(getColor, uv);'],
		['a macro that hides code', '#define LOOP while(true)']
	])('refuses %s and names the line', (_name, statement) => {
		expect(checkShader(effect(statement), 'effect')?.line).toBe(2);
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
		['film burn', FILM_BURN]
	])('reads the %s example', (_name, example) => {
		// Saving takes the uniform lines out of the code first.
		const code = 'source' in example ? extractUniforms(example.source) : {};
		expect(readDefinition({ ...base, ...example, ...code })).toMatchObject({
			ok: true
		});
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
		]
	])('refuses %s', (_name, value) => {
		expect(readDefinition(value).ok).toBe(false);
	});
});
