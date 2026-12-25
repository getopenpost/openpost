/* Starting points in Create, and the fixtures the tests render. */
import type { DefinitionDraft } from './store.svelte';

type Example<K extends DefinitionDraft['kind']> = Omit<
	Extract<DefinitionDraft, { kind: K }>,
	'name'
>;

/** Outlines to pick from, each in a box of 100 by 100. */
export const OUTLINES = {
	circle: 'M50 2A48 48 0 1 1 49.99 2Z',
	star: 'M50 3L62 37L98 38L69 59L79 93L50 73L21 93L31 59L2 38L38 37Z',
	heart: 'M50 92C20 68 4 52 4 32A24 24 0 0 1 50 24A24 24 0 0 1 96 32C96 52 80 68 50 92Z',
	diamond: 'M50 2L98 50L50 98L2 50Z'
};

export const CIRCLE_LOGO: Example<'shape-transition'> = {
	kind: 'shape-transition',
	shape: {
		type: 'path',
		paths: [OUTLINES.circle],
		viewBox: [0, 0, 100, 100]
	},
	reveal: 'inside',
	fit: 'contain',
	softness: 0,
	object: { color: '#f97316', strokeWidth: 5 },
	keyframes: [
		{ at: 0, x: 0.5, y: 0.5, scale: 0, rotation: 0, easing: 'ease-out' },
		{ at: 0.45, x: 0.5, y: 0.5, scale: 0.6, rotation: 0, easing: 'ease-in' },
		{ at: 1, x: 0.5, y: 0.5, scale: 2.4, rotation: 0 }
	]
};

/** The next clip follows the bullet across the frame. */
export const BULLET: Example<'shape-transition'> = {
	kind: 'shape-transition',
	shape: {
		type: 'path',
		paths: ['M0 30H62Q92 30 100 50Q92 70 62 70H0Z'],
		viewBox: [0, 0, 100, 100]
	},
	reveal: 'behind',
	fit: 'contain',
	softness: 0,
	object: { color: '#c58b3b' },
	keyframes: [
		{ at: 0, x: -0.3, y: 0.5, scale: 0.6, rotation: 0, easing: 'ease-in' },
		{ at: 1, x: 1.3, y: 0.5, scale: 0.6, rotation: 0 }
	]
};

export const FILM_BURN: Example<'shader-transition'> = {
	kind: 'shader-transition',
	parameters: [],
	source: `uniform vec3 color; // = vec3(1.0, 0.45, 0.1)
uniform float softness; // = 0.25

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
}

float smoke(vec2 p) {
  vec2 cell = floor(p);
  vec2 f = smoothstep(0.0, 1.0, fract(p));
  float low = mix(hash(cell), hash(cell + vec2(1.0, 0.0)), f.x);
  float high = mix(hash(cell + vec2(0.0, 1.0)), hash(cell + vec2(1.0, 1.0)), f.x);
  return mix(low, high, f.y);
}

vec4 transition(vec2 uv) {
  vec2 p = vec2(uv.x * ratio, uv.y) * 4.0;
  float edge = smoke(p) * 0.6 + smoke(p * 2.7) * 0.4;
  float reach = progress * (1.0 + 2.0 * softness) - softness;
  float burned = smoothstep(edge - softness, edge + softness, reach);
  vec4 picture = mix(getFromColor(uv), getToColor(uv), burned);
  float glow = burned * (1.0 - burned) * 4.0;
  return vec4(picture.rgb + color * glow, picture.a);
}
`
};

export const EFFECT_START: Example<'shader-effect'> = {
	kind: 'shader-effect',
	parameters: [],
	source: `uniform float amount; // = 0.01

vec4 effect(vec2 uv) {
  vec2 shift = vec2(amount, 0.0);
  float red = getColor(uv + shift).r;
  float blue = getColor(uv - shift).b;
  vec4 color = getColor(uv);
  return vec4(red, color.g, blue, color.a);
}
`
};
