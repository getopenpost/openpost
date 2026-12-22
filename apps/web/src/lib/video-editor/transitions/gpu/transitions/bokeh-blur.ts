import type { GpuTransitionDefinition } from '../types';

/** Rings of the hexagonal kernel; 10 rings are 1 + 3 * 10 * 11 = 331 samples of one texture. */
const RINGS = 10;

/**
 * A lens losing focus: each side is gathered through a hexagonal aperture whose radius peaks at
 * the cut. Weighting each sample by its own brightness lets highlights win over the dark around
 * them, so they grow into solid hexagons, and a sub-cell offset per pixel hides the sample lattice.
 */
export const bokehBlur: GpuTransitionDefinition = {
	id: 'bokehBlur',
	name: 'Bokeh Blur',
	category: 'dissolve',
	hasDirection: false,
	entryPoint: 'bokehBlurFragment',
	uniformSize: 32,
	shader: /* wgsl */ `
struct BokehBlurParams {
  progress: f32,
  width: f32,
  height: f32,
  radius: f32,
  brightness: f32,
  _pad1: f32,
  _pad2: f32,
  _pad3: f32,
};

@group(0) @binding(0) var texSampler: sampler;
@group(0) @binding(1) var leftTex: texture_2d<f32>;
@group(0) @binding(2) var rightTex: texture_2d<f32>;
@group(0) @binding(3) var<uniform> params: BokehBlurParams;

const RINGS: i32 = ${RINGS};

/** Interleaved gradient noise: neighbouring pixels average out, unlike white noise. */
fn gradientNoise(pixel: vec2f) -> f32 {
  return fract(52.9829189 * fract(dot(pixel, vec2f(0.06711056, 0.00583715))));
}

fn defocus(tex: texture_2d<f32>, uv: vec2f, radius: f32, jitter: vec2f) -> vec4f {
  let texel = vec2f(1.0 / params.width, 1.0 / params.height);
  let spacing = radius / f32(RINGS);
  var color = vec3f(0.0);
  var alpha = 0.0;
  var weights = 0.0;
  var count = 0.0;
  for (var r = -RINGS; r <= RINGS; r++) {
    for (var q = max(-RINGS, -r - RINGS); q <= min(RINGS, -r + RINGS); q++) {
      let cell = vec2f(f32(r) * 0.8660254, f32(q) + f32(r) * 0.5) + jitter;
      let at = clamp(uv + cell * spacing * texel, vec2f(0.0), vec2f(1.0));
      let tap = textureSampleLevel(tex, texSampler, at, 0.0);
      let light = tap.rgb * tap.rgb;
      let luma = dot(light, vec3f(0.2126, 0.7152, 0.0722));
      let weight = pow(luma + 0.02, 2.2);
      color += light * weight;
      weights += weight;
      alpha += tap.a;
      count += 1.0;
    }
  }
  return vec4f(sqrt(color / weights), alpha / count);
}

@fragment
fn bokehBlurFragment(input: VertexOutput) -> @location(0) vec4f {
  let p = clamp(params.progress, 0.0, 1.0);
  let focusLoss = smoothstep(0.0, 1.0, 1.0 - abs(2.0 * p - 1.0));
  let radius = params.radius * params.height * focusLoss;
  let pixel = floor(input.uv * vec2f(params.width, params.height));
  let noise = vec2f(gradientNoise(pixel), gradientNoise(pixel.yx + vec2f(47.0, 17.0)));
  let jitter = (noise - 0.5) * 0.7;
  let t = smoothstep(0.46, 0.54, p);
  var color = vec4f(0.0);
  if (t < 1.0) {
    color += defocus(leftTex, input.uv, radius, jitter) * (1.0 - t);
  }
  if (t > 0.0) {
    color += defocus(rightTex, input.uv, radius, jitter) * t;
  }
  let lifted = color.rgb * (1.0 + params.brightness * focusLoss);
  return vec4f(min(lifted, vec3f(color.a)), color.a);
}`,
	packUniforms: (progress, width, height, _direction, properties) => {
		const radius = (properties?.radius as number) ?? 7;
		const brightness = (properties?.brightness as number) ?? 0.06;
		return new Float32Array([progress, width, height, radius / 100, brightness, 0, 0, 0]);
	}
};
