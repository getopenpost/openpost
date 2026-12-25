/**
 * WebGL2 GPU compositor.
 *
 * Ported from FreeCut (MIT) — infrastructure/gpu-effects/effects-pipeline.ts
 * and infrastructure/gpu-media/media-blend-pipeline.ts — adapted from WebGPU
 * to WebGL2: fullscreen-quad fragment passes plus exact point-scatter passes,
 * ping-pong framebuffers chaining multiple effects, per-effect uniform binding
 * from param values, and the verbatim 25-mode blend pass as the final composite
 * against an optional second source texture.
 *
 * The engine is intentionally standalone (no Svelte imports) so the export
 * canvas compositor can adopt the same shaders later.
 */

import type {
	EditorColorCompositor,
	EditorColorRenderEffect
} from '#lib/editor-color-grade/rendering.ts';
import { BLEND_MODE_INDEX, type BlendMode } from './blend-modes';
import { BLEND_MODES_GLSL, EFFECT_COMMON_GLSL, FULLSCREEN_VERTEX_GLSL } from './shader-source';
import { getGpuEffect } from './registry';
import { isDefinitionReference } from '../../definitions/types';
import type { GpuDataTextureKey, GpuParamValues, GpuProgramDefinition } from './types';
import { PaperShaderRenderer } from '../paper/renderer';
import { gpuResourcePool } from './gpu-resource-pool';
import { COLOR_BATCH_FRAGMENT_SOURCE, ColorBatchUniforms, planEffectPasses } from './color-batch';

/** One resolved effect instance handed to `render`. */
export interface GpuRenderEffect extends EditorColorRenderEffect {
	params: GpuParamValues;
}

export interface GpuRenderOptions {
	/** Source/authored pixel dimensions, independent of the current raster quality. */
	referenceSize?: { width: number; height: number };
	/** Seconds on the session clock; drives time-based effects (grain, glitch…). */
	time?: number;
	/** Share of the clip that has played, for effects that change along it. */
	progress?: number;
	/** Final composite mode against the backdrop (default 'normal'). */
	blendMode?: BlendMode;
	/** Second source texture for the blend pass; opaque black when absent. */
	backdrop?: TexImageSource | null;
	/** Layer opacity used as dissolve coverage; ignored by other modes. */
	dissolveAlpha?: number;
	/**
	 * Optional caller-owned identity for the current source pixels. When consecutive
	 * renders pass the same `source` object and matching `sourceToken`, the compositor
	 * reuses `sourceTexture` without re-uploading it via `texImage2D`.
	 */
	sourceToken?: string | number;
}

interface ProgramBundle {
	program: WebGLProgram;
	uniformLocations: Map<string, WebGLUniformLocation | null>;
	samplerUnits: Map<string, number>;
}

const MAX_DATA_TEXTURES = 8;
const MAX_DATA_TEXTURE_BYTES = 16 * 1024 * 1024;

interface DataTextureEntry {
	effectId: string;
	key: GpuDataTextureKey;
	texture: WebGLTexture;
	target: number;
	bytes: number;
}

function sameDataTextureKey(left: GpuDataTextureKey, right: GpuDataTextureKey): boolean {
	if (left === right) return true;
	return left.length === right.length && left.every((value, index) => value === right[index]);
}

const VERTEX_SHADER = FULLSCREEN_VERTEX_GLSL;

const PREMULTIPLY_FRAGMENT_SOURCE = `#version 300 es
precision highp float;
uniform sampler2D uInputTex;
in vec2 vUv;
out vec4 fragColor;
vec4 premultipliedTexel(ivec2 coordinate, ivec2 size) {
  vec4 color = texelFetch(uInputTex, clamp(coordinate, ivec2(0), size - 1), 0);
  return vec4(color.rgb * color.a, color.a);
}
void main() {
  ivec2 size = textureSize(uInputTex, 0);
  vec2 position = vUv * vec2(size) - 0.5;
  ivec2 origin = ivec2(floor(position));
  vec2 weight = fract(position);
  fragColor = mix(
    mix(premultipliedTexel(origin, size), premultipliedTexel(origin + ivec2(1, 0), size), weight.x),
    mix(premultipliedTexel(origin + ivec2(0, 1), size), premultipliedTexel(origin + ivec2(1, 1), size), weight.x),
    weight.y
  );
}
`;

function fragmentShaderSource(definition: GpuProgramDefinition): string {
	return `#version 300 es
precision highp float;
precision highp sampler2D;
precision highp sampler3D;
uniform sampler2D uInputTex;
${definition.premultipliedInput ? 'uniform bool uPremultipliedInput;' : ''}
in vec2 vUv;
out vec4 fragColor;
${definition.standalone ? '' : EFFECT_COMMON_GLSL}
${definition.fragmentSource}
void main() {
  fragColor = ${definition.entryPoint}(vUv);
  ${definition.premultipliedInput ? 'if (uPremultipliedInput) fragColor.rgb = fragColor.a > 0.0 ? fragColor.rgb / fragColor.a : vec3(0.0);' : ''}
}
`;
}

function scatterVertexShaderSource(definition: GpuProgramDefinition): string {
	if (!definition.scatterVertexSource || !definition.scatterEntryPoint) {
		throw new Error(`GPU compositor: ${definition.id} has an incomplete scatter definition`);
	}
	return `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uInputTex;
out vec4 vScatterColor;
${definition.scatterVertexSource}
void main() {
  ivec2 destination;
  vScatterColor = ${definition.scatterEntryPoint}(gl_VertexID, destination);
  ivec2 size = textureSize(uInputTex, 0);
  vec2 center = (vec2(destination) + vec2(0.5)) / vec2(size);
  gl_Position = vec4(center * 2.0 - 1.0, 0.0, 1.0);
  gl_PointSize = 1.0;
}
`;
}

const SCATTER_FRAGMENT_SOURCE = `#version 300 es
precision highp float;
in vec4 vScatterColor;
out vec4 fragColor;
void main() {
  fragColor = vScatterColor;
}
`;

const GAUSSIAN_BLUR_1D_FRAGMENT_SOURCE = `#version 300 es
precision highp float;
uniform sampler2D uInputTex;
uniform float uRadius;
uniform float uWidth;
uniform float uHeight;
uniform float uSamples;
uniform vec2 uAxis;
uniform bool uUnpremultiply;
in vec2 vUv;
out vec4 fragColor;
void main() {
  if (uRadius < 0.5) {
    fragColor = texture(uInputTex, vUv);
    return;
  }
  int sampleRadius = int(clamp(uSamples, 1.0, 64.0));
  vec2 stepUv = uAxis * vec2(1.0 / uWidth, 1.0 / uHeight) * (uRadius / float(sampleRadius));
  vec4 color = vec4(0.0);
  float totalWeight = 0.0;
  float sigma = uRadius / 3.0;
  float twoSigmaSq = 2.0 * sigma * sigma;
  for (int i = -sampleRadius; i <= sampleRadius; i++) {
    float fi = float(i);
    float weight = exp(-(fi * fi) / twoSigmaSq);
    color += texture(uInputTex, vUv + stepUv * fi) * weight;
    totalWeight += weight;
  }
  color /= totalWeight;
  if (uUnpremultiply) {
    color.rgb = color.a > 0.0 ? color.rgb / color.a : vec3(0.0);
  }
  fragColor = color;
}
`;

const BOX_BLUR_1D_FRAGMENT_SOURCE = `#version 300 es
precision highp float;
uniform sampler2D uInputTex;
uniform float uRadius;
uniform float uWidth;
uniform float uHeight;
uniform vec2 uAxis;
uniform bool uUnpremultiply;
in vec2 vUv;
out vec4 fragColor;
void main() {
  if (uRadius < 0.5) {
    fragColor = texture(uInputTex, vUv);
    return;
  }
  int samples = int(uRadius);
  vec2 stepUv = uAxis * vec2(1.0 / uWidth, 1.0 / uHeight);
  vec4 color = vec4(0.0);
  float count = 0.0;
  for (int i = -samples; i <= samples; i++) {
    color += texture(uInputTex, vUv + stepUv * float(i));
    count += 1.0;
  }
  color /= count;
  if (uUnpremultiply) {
    color.rgb = color.a > 0.0 ? color.rgb / color.a : vec3(0.0);
  }
  fragColor = color;
}
`;

const SHARPEN_H_FRAGMENT_SOURCE = `#version 300 es
precision highp float;
uniform sampler2D uInputTex;
uniform float uRadius;
uniform float uWidth;
in vec2 vUv;
out vec4 fragColor;
void main() {
  float stepX = (1.0 / uWidth) * uRadius;
  float sigma = uRadius * 0.5 + 0.5;
  float twoSigmaSq = 2.0 * sigma * sigma;
  vec4 blur = vec4(0.0);
  float totalWeight = 0.0;
  for (int x = -3; x <= 3; x++) {
    float fx = float(x);
    float weight = exp(-(fx * fx) / twoSigmaSq);
    blur += texture(uInputTex, vUv + vec2(fx * stepX, 0.0)) * weight;
    totalWeight += weight;
  }
  fragColor = blur / totalWeight;
}
`;

const SHARPEN_V_FRAGMENT_SOURCE = `#version 300 es
precision highp float;
uniform sampler2D uInputTex;
uniform sampler2D uBlurTex;
uniform float uAmount;
uniform float uRadius;
uniform float uHeight;
in vec2 vUv;
out vec4 fragColor;
void main() {
  float stepY = (1.0 / uHeight) * uRadius;
  float sigma = uRadius * 0.5 + 0.5;
  float twoSigmaSq = 2.0 * sigma * sigma;
  vec4 center = texture(uInputTex, vUv);
  vec4 blur = vec4(0.0);
  float totalWeight = 0.0;
  for (int y = -3; y <= 3; y++) {
    float fy = float(y);
    float weight = exp(-(fy * fy) / twoSigmaSq);
    blur += texture(uBlurTex, vUv + vec2(0.0, fy * stepY)) * weight;
    totalWeight += weight;
  }
  blur /= totalWeight;
  vec3 sharpened = center.rgb + (center.rgb - blur.rgb) * uAmount;
  fragColor = vec4(clamp(sharpened, vec3(0.0), vec3(1.0)), center.a);
}
`;

function isSeparableEffect(effectId: string): boolean {
	return (
		effectId === 'gpu-gaussian-blur' || effectId === 'gpu-box-blur' || effectId === 'gpu-sharpen'
	);
}

const BLEND_FRAGMENT_SOURCE = `#version 300 es
precision highp float;
uniform sampler2D uLayerTex;
uniform sampler2D uBaseTex;
uniform float uOpacity;
uniform float uDissolveAlpha;
uniform int uMode;
in vec2 vUv;
out vec4 fragColor;
${BLEND_MODES_GLSL}
void main() {
  vec4 layer = texture(uLayerTex, vUv);
  vec4 base = texture(uBaseTex, vUv);
  fragColor = compositeBlendSourceOver(
    base,
    layer,
    layer.a * uOpacity,
    1.0,
    uMode,
    vUv * 1024.0,
    uDissolveAlpha
  );
}
`;

// Matches transitions/gpu/transitions/bokeh-blur.ts (10-ring hexagonal aperture)
// on the already-active WebGL2 context to avoid Canvas2D -> WebGPU readbacks.
const BOKEH_TRANSITION_FRAGMENT_SOURCE = `#version 300 es
precision highp float;
uniform sampler2D uLeftTex;
uniform sampler2D uRightTex;
uniform float uProgress;
uniform vec2 uSize;
uniform float uRadius;
uniform float uBrightness;
in vec2 vUv;
out vec4 fragColor;
const int RINGS = 10;

float gradientNoise(vec2 pixel) {
  return fract(52.9829189 * fract(dot(pixel, vec2(0.06711056, 0.00583715))));
}

vec4 defocus(sampler2D tex, vec2 uv, float radius, vec2 jitter) {
  vec2 texel = vec2(1.0 / uSize.x, 1.0 / uSize.y);
  float spacing = radius / float(RINGS);
  vec3 color = vec3(0.0);
  float alpha = 0.0;
  float weights = 0.0;
  float count = 0.0;
  for (int r = -RINGS; r <= RINGS; r++) {
    int qMin = max(-RINGS, -r - RINGS);
    int qMax = min(RINGS, -r + RINGS);
    for (int q = qMin; q <= qMax; q++) {
      vec2 cell = vec2(float(r) * 0.8660254, float(q) + float(r) * 0.5) + jitter;
      vec2 at = clamp(uv + cell * spacing * texel, vec2(0.0), vec2(1.0));
      vec4 tap = texture(tex, at);
      vec3 premul = tap.rgb * tap.a;
      vec3 light = premul * premul;
      float luma = dot(light, vec3(0.2126, 0.7152, 0.0722));
      float weight = pow(luma + 0.02, 2.2);
      color += light * weight;
      weights += weight;
      alpha += tap.a;
      count += 1.0;
    }
  }
  return vec4(sqrt(color / weights), alpha / count);
}

void main() {
  float p = clamp(uProgress, 0.0, 1.0);
  float focusLoss = smoothstep(0.0, 1.0, 1.0 - abs(2.0 * p - 1.0));
  float radius = uRadius * uSize.y * focusLoss;
  vec2 pixel = floor(vec2(vUv.x, 1.0 - vUv.y) * uSize);
  vec2 noise = vec2(gradientNoise(pixel), gradientNoise(pixel.yx + vec2(47.0, 17.0)));
  vec2 jitter = (noise - 0.5) * 0.7;
  float t = smoothstep(0.46, 0.54, p);
  vec4 color = vec4(0.0);
  if (t < 1.0) {
    color += defocus(uLeftTex, vUv, radius, jitter) * (1.0 - t);
  }
  if (t > 0.0) {
    color += defocus(uRightTex, vUv, radius, jitter) * t;
  }
  vec3 lifted = min(color.rgb * (1.0 + uBrightness * focusLoss), vec3(color.a));
  vec3 straight = color.a > 0.0 ? lifted / color.a : vec3(0.0);
  fragColor = vec4(straight, color.a);
}
`;

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
	const shader = gl.createShader(type);
	if (!shader) throw new Error('GPU compositor: shader allocation failed');
	gl.shaderSource(shader, source);
	gl.compileShader(shader);
	if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
		const log = gl.getShaderInfoLog(shader) ?? '';
		gl.deleteShader(shader);
		throw new Error(`GPU compositor: shader compile failed: ${log}`);
	}
	return shader;
}

function linkProgram(
	gl: WebGL2RenderingContext,
	vertex: WebGLShader,
	fragment: WebGLShader
): WebGLProgram {
	const program = gl.createProgram();
	if (!program) throw new Error('GPU compositor: program allocation failed');
	gl.attachShader(program, vertex);
	gl.attachShader(program, fragment);
	gl.linkProgram(program);
	if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
		const log = gl.getProgramInfoLog(program) ?? '';
		gl.deleteProgram(program);
		throw new Error(`GPU compositor: program link failed: ${log}`);
	}
	return program;
}

export class GpuCompositor implements EditorColorCompositor {
	private readonly gl: WebGL2RenderingContext;
	private readonly canvas: HTMLCanvasElement | OffscreenCanvas;
	private readonly vertexShader: WebGLShader;
	private readonly programs = new Map<string, ProgramBundle>();
	private readonly brokenPrograms = new Set<string>();
	private blendProgram: ProgramBundle | null = null;
	private bokehTransitionProgram: ProgramBundle | null = null;
	private premultiplyProgram: ProgramBundle | null = null;
	private gaussianBlur1dProgram: ProgramBundle | null = null;
	private boxBlur1dProgram: ProgramBundle | null = null;
	private sharpenHProgram: ProgramBundle | null = null;
	private sharpenVProgram: ProgramBundle | null = null;
	private colorBatchProgram: ProgramBundle | null = null;
	private colorBatchUnavailable = false;
	private readonly colorBatchUniforms = new ColorBatchUniforms();
	private sourceTexture: WebGLTexture | null = null;
	private lastUploadedSource: TexImageSource | null = null;
	private lastUploadedSourceToken: string | number | null = null;
	private backdropTexture: WebGLTexture | null = null;
	private pingTextures: [WebGLTexture | null, WebGLTexture | null] = [null, null];
	private framebuffers: [WebGLFramebuffer | null, WebGLFramebuffer | null] = [null, null];
	private pingSize: [number, number] = [0, 0];
	private readonly dataTextures: DataTextureEntry[] = [];
	private dataTextureBytes = 0;
	private paperRenderer: PaperShaderRenderer | undefined;
	private disposed = false;
	private lastFailure: string | null = null;

	private contextLostListener: ((event: Event) => void) | null = null;

	private constructor(canvas: HTMLCanvasElement | OffscreenCanvas, gl: WebGL2RenderingContext) {
		this.canvas = canvas;
		this.gl = gl;
		this.vertexShader = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
		this.sourceTexture = this.createTexture();
		this.backdropTexture = this.createTexture();
		const listener = (event: Event) => {
			event.preventDefault();
			gpuResourcePool.clearForContext(gl);
			this.pingTextures = [null, null];
			this.framebuffers = [null, null];
			this.pingSize = [0, 0];
			this.dataTextures.length = 0;
			this.dataTextureBytes = 0;
			this.lastUploadedSource = null;
			this.lastUploadedSourceToken = null;
		};
		this.contextLostListener = listener;
		canvas.addEventListener('webglcontextlost', listener);
	}

	/** Create a compositor for a canvas; null when WebGL2 is unavailable. */
	static create(canvas: HTMLCanvasElement | OffscreenCanvas): GpuCompositor | null {
		const gl = canvas.getContext('webgl2', {
			alpha: true,
			premultipliedAlpha: false,
			antialias: false,
			depth: false,
			stencil: false,
			powerPreference: 'low-power'
		});
		if (!gl) return null;
		try {
			return new GpuCompositor(canvas, gl);
		} catch {
			gl.getExtension('WEBGL_lose_context')?.loseContext();
			return null;
		}
	}

	private createTexture(): WebGLTexture {
		const gl = this.gl;
		const texture = gl.createTexture();
		if (!texture) throw new Error('GPU compositor: texture allocation failed');
		gl.bindTexture(gl.TEXTURE_2D, texture);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		return texture;
	}

	/** A project's own effect that cannot run is left out, so it never stops an export. */
	private runnableEffects(effects: readonly GpuRenderEffect[]): readonly GpuRenderEffect[] {
		if (!effects.some(({ effectId }) => isDefinitionReference(effectId))) return effects;
		return effects.filter(({ effectId }) => {
			if (!isDefinitionReference(effectId)) return true;
			const definition = getGpuEffect(effectId);
			if (!definition || definition.paperShader !== undefined) return false;
			if (this.brokenPrograms.has(definition.fragmentSource)) return false;
			try {
				this.getProgram(definition);
				return true;
			} catch (error) {
				this.brokenPrograms.add(definition.fragmentSource);
				definition.onFailure?.(error instanceof Error ? error.message : String(error));
				return false;
			}
		});
	}

	private getProgram(definition: GpuProgramDefinition): ProgramBundle {
		// Two projects may hold different code under one reference.
		const key = definition.standalone ? definition.fragmentSource : definition.id;
		const cached = this.programs.get(key);
		if (cached) return cached;
		const gl = this.gl;
		const scatter = definition.scatterVertexSource !== undefined;
		const vertex = scatter
			? compileShader(gl, gl.VERTEX_SHADER, scatterVertexShaderSource(definition))
			: this.vertexShader;
		const fragment = compileShader(
			gl,
			gl.FRAGMENT_SHADER,
			scatter ? SCATTER_FRAGMENT_SOURCE : fragmentShaderSource(definition)
		);
		const program = linkProgram(gl, vertex, fragment);
		gl.deleteShader(fragment);
		if (scatter) gl.deleteShader(vertex);

		const bundle: ProgramBundle = { program, uniformLocations: new Map(), samplerUnits: new Map() };
		// SAFETY: getProgramParameter is typed any; ACTIVE_UNIFORMS returns the
		// GLint uniform count for this linked program.
		const uniformCount = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number;
		let nextSamplerUnit = 1;
		const sampler2DType = gl.SAMPLER_2D;
		const sampler3DType = gl.SAMPLER_3D;
		for (let i = 0; i < uniformCount; i++) {
			const info = gl.getActiveUniform(program, i);
			if (!info) continue;
			const name = info.name.replace(/\[0\]$/, '');
			if (info.type === sampler2DType || info.type === sampler3DType) {
				bundle.samplerUnits.set(name, name === 'uInputTex' ? 0 : nextSamplerUnit++);
			}
		}
		this.programs.set(key, bundle);
		return bundle;
	}

	private getBlendProgram(): ProgramBundle {
		if (this.blendProgram) return this.blendProgram;
		const gl = this.gl;
		const fragment = compileShader(gl, gl.FRAGMENT_SHADER, BLEND_FRAGMENT_SOURCE);
		const program = linkProgram(gl, this.vertexShader, fragment);
		gl.deleteShader(fragment);
		this.blendProgram = { program, uniformLocations: new Map(), samplerUnits: new Map() };
		return this.blendProgram;
	}

	private getBokehTransitionProgram(): ProgramBundle {
		if (this.bokehTransitionProgram) return this.bokehTransitionProgram;
		const gl = this.gl;
		const fragment = compileShader(gl, gl.FRAGMENT_SHADER, BOKEH_TRANSITION_FRAGMENT_SOURCE);
		const program = linkProgram(gl, this.vertexShader, fragment);
		gl.deleteShader(fragment);
		this.bokehTransitionProgram = { program, uniformLocations: new Map(), samplerUnits: new Map() };
		return this.bokehTransitionProgram;
	}

	private getPremultiplyProgram(): ProgramBundle {
		if (this.premultiplyProgram) return this.premultiplyProgram;
		const gl = this.gl;
		const fragment = compileShader(gl, gl.FRAGMENT_SHADER, PREMULTIPLY_FRAGMENT_SOURCE);
		const program = linkProgram(gl, this.vertexShader, fragment);
		gl.deleteShader(fragment);
		this.premultiplyProgram = { program, uniformLocations: new Map(), samplerUnits: new Map() };
		return this.premultiplyProgram;
	}

	private compileSimpleProgram(source: string): ProgramBundle {
		const gl = this.gl;
		const fragment = compileShader(gl, gl.FRAGMENT_SHADER, source);
		const program = linkProgram(gl, this.vertexShader, fragment);
		gl.deleteShader(fragment);
		return { program, uniformLocations: new Map(), samplerUnits: new Map() };
	}

	private getGaussianBlur1dProgram(): ProgramBundle {
		return (this.gaussianBlur1dProgram ??= this.compileSimpleProgram(
			GAUSSIAN_BLUR_1D_FRAGMENT_SOURCE
		));
	}

	private getBoxBlur1dProgram(): ProgramBundle {
		return (this.boxBlur1dProgram ??= this.compileSimpleProgram(BOX_BLUR_1D_FRAGMENT_SOURCE));
	}

	private getSharpenHProgram(): ProgramBundle {
		return (this.sharpenHProgram ??= this.compileSimpleProgram(SHARPEN_H_FRAGMENT_SOURCE));
	}

	private getSharpenVProgram(): ProgramBundle {
		return (this.sharpenVProgram ??= this.compileSimpleProgram(SHARPEN_V_FRAGMENT_SOURCE));
	}

	private getColorBatchProgram(): ProgramBundle | null {
		if (this.colorBatchProgram) return this.colorBatchProgram;
		if (this.colorBatchUnavailable) return null;
		const gl = this.gl;
		try {
			const definition: GpuProgramDefinition = {
				id: 'inline-color-batch',
				label: 'Inline color batch',
				category: 'color',
				entryPoint: 'colorBatchFragment',
				fragmentSource: COLOR_BATCH_FRAGMENT_SOURCE,
				schema: [],
				uniformValues: () => ({})
			};
			const fragment = compileShader(gl, gl.FRAGMENT_SHADER, fragmentShaderSource(definition));
			const program = linkProgram(gl, this.vertexShader, fragment);
			gl.deleteShader(fragment);
			this.colorBatchProgram = {
				program,
				uniformLocations: new Map(),
				samplerUnits: new Map()
			};
			return this.colorBatchProgram;
		} catch {
			this.colorBatchUnavailable = true;
			return null;
		}
	}

	private location(bundle: ProgramBundle, name: string): WebGLUniformLocation | null {
		if (!bundle.uniformLocations.has(name)) {
			bundle.uniformLocations.set(name, this.gl.getUniformLocation(bundle.program, name));
		}
		return bundle.uniformLocations.get(name) ?? null;
	}

	private ensurePingTargets(width: number, height: number): void {
		const gl = this.gl;
		if (gl.isContextLost?.()) {
			this.pingTextures = [null, null];
			this.framebuffers = [null, null];
			this.pingSize = [0, 0];
			return;
		}
		if (this.pingSize[0] === width && this.pingSize[1] === height) return;
		const previousWidth = this.pingSize[0];
		const previousHeight = this.pingSize[1];
		for (let i = 0; i < 2; i++) {
			const oldTexture = this.pingTextures[i];
			const oldFramebuffer = this.framebuffers[i];
			if (oldTexture && oldFramebuffer && previousWidth > 0 && previousHeight > 0) {
				const entry = {
					texture: oldTexture,
					framebuffer: oldFramebuffer,
					width: previousWidth,
					height: previousHeight,
					bytes: previousWidth * previousHeight * 4
				};
				const released = gpuResourcePool.release(gl, entry);
				if (!released) {
					// pool deleted the entry when capped; nothing more to do
				}
			} else {
				if (oldTexture) gl.deleteTexture(oldTexture);
				if (oldFramebuffer) gl.deleteFramebuffer(oldFramebuffer);
			}
			this.pingTextures[i] = null;
			this.framebuffers[i] = null;
		}
		for (let i = 0; i < 2; i++) {
			const pooled = gpuResourcePool.acquire(gl, width, height);
			if (pooled) {
				this.pingTextures[i] = pooled.texture;
				this.framebuffers[i] = pooled.framebuffer;
				continue;
			}
			const texture = this.createTexture();
			gl.bindTexture(gl.TEXTURE_2D, texture);
			gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
			const framebuffer = gl.createFramebuffer();
			if (!framebuffer) throw new Error('GPU compositor: framebuffer allocation failed');
			gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
			gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
			const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
			if (status !== gl.FRAMEBUFFER_COMPLETE) {
				gl.deleteTexture(texture);
				gl.deleteFramebuffer(framebuffer);
				throw new Error('GPU compositor: framebuffer incomplete');
			}
			this.pingTextures[i] = texture;
			this.framebuffers[i] = framebuffer;
		}
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		this.pingSize = [width, height];
	}

	private uploadTexture(texture: WebGLTexture | null, source: TexImageSource): void {
		const gl = this.gl;
		if (!texture) return;
		gl.bindTexture(gl.TEXTURE_2D, texture);
		gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
		gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
	}

	private ensureDataTexture(definition: GpuProgramDefinition, params: GpuParamValues): void {
		const spec = definition.dataTexture;
		const gl = this.gl;
		if (!spec) return;
		const dimension = spec.dimension ?? '2d';
		const target = dimension === '3d' ? gl.TEXTURE_3D : gl.TEXTURE_2D;
		// Keep the input bound on unit 0. Texture creation uses the active unit,
		// so selecting unit 1 first prevents a cache miss from replacing the
		// source with the auxiliary LUT or glyph atlas for the current pass.
		gl.activeTexture(gl.TEXTURE1);
		const key = spec.key(params);
		const cachedIndex = this.dataTextures.findIndex(
			(entry) =>
				entry.effectId === definition.id &&
				sameDataTextureKey(entry.key, key) &&
				entry.target === target
		);
		if (cachedIndex >= 0) {
			const cached = this.dataTextures[cachedIndex]!;
			if (cachedIndex !== this.dataTextures.length - 1) {
				this.dataTextures.splice(cachedIndex, 1);
				this.dataTextures.push(cached);
			}
			gl.bindTexture(target, cached.texture);
			return;
		}
		const payload = spec.build(params);
		const depth = payload.depth ?? 1;
		const is3d = dimension === '3d';
		if (is3d) {
			const max3d = Number(gl.getParameter(gl.MAX_3D_TEXTURE_SIZE));
			if (!Number.isFinite(max3d)) {
				throw new Error('GPU compositor: could not read MAX_3D_TEXTURE_SIZE');
			}
			if (payload.width > max3d || payload.height > max3d || depth > max3d) {
				throw new Error(
					`GPU compositor: 3D LUT ${definition.id} ${payload.width}x${payload.height}x${depth} exceeds MAX_3D_TEXTURE_SIZE ${max3d} - device cannot support this LUT`
				);
			}
		} else {
			const max2d = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE));
			if (!Number.isFinite(max2d)) {
				throw new Error('GPU compositor: could not read MAX_TEXTURE_SIZE');
			}
			if (payload.width > max2d || payload.height > max2d) {
				throw new Error(
					`GPU compositor: 2D data texture ${definition.id} ${payload.width}x${payload.height} exceeds MAX_TEXTURE_SIZE ${max2d}`
				);
			}
		}
		let texture: WebGLTexture | null = null;
		try {
			if (is3d) {
				texture = gl.createTexture();
				if (!texture) throw new Error('GPU compositor: 3D texture allocation failed');
				gl.bindTexture(target, texture);
				gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
				gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
				gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
				gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
				gl.texParameteri(target, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
				gl.texImage3D(
					target,
					0,
					gl.RGBA8,
					payload.width,
					payload.height,
					depth,
					0,
					gl.RGBA,
					gl.UNSIGNED_BYTE,
					payload.data
				);
				const err = gl.getError();
				if (err !== gl.NO_ERROR) {
					throw new Error(
						`GPU compositor: texImage3D failed for ${definition.id} ${payload.width}x${payload.height}x${depth} (gl.getError 0x${err.toString(16)})`
					);
				}
			} else {
				texture = this.createTexture();
				gl.bindTexture(target, texture);
				gl.texImage2D(
					target,
					0,
					gl.RGBA8,
					payload.width,
					payload.height,
					0,
					gl.RGBA,
					gl.UNSIGNED_BYTE,
					payload.data
				);
				const err = gl.getError();
				if (err !== gl.NO_ERROR) {
					throw new Error(
						`GPU compositor: texImage2D failed for ${definition.id} ${payload.width}x${payload.height} (gl.getError 0x${err.toString(16)})`
					);
				}
			}
			const bytes = payload.width * payload.height * depth * 4;
			// Retain several authored variants so stacked effects and adjacent clips
			// do not rebuild each other's LUTs. Animated values evict the least recent.
			while (
				this.dataTextures.length > 0 &&
				(this.dataTextures.length >= MAX_DATA_TEXTURES ||
					this.dataTextureBytes + bytes > MAX_DATA_TEXTURE_BYTES)
			) {
				const oldest = this.dataTextures.shift()!;
				gl.deleteTexture(oldest.texture);
				this.dataTextureBytes -= oldest.bytes;
			}
			this.dataTextures.push({ effectId: definition.id, texture, key, target, bytes });
			this.dataTextureBytes += bytes;
			gl.bindTexture(target, texture);
		} catch (error) {
			if (texture) gl.deleteTexture(texture);
			// Never cache an incomplete texture. Preview reports the failure and export stops
			// before it can present a frame with the wrong colors.
			throw error;
		}
	}

	/**
	 * Render `source` through the ordered effect chain onto the canvas.
	 * Returns false when the GPU work could not complete (caller should fall
	 * back to the DOM/CSS-filter path).
	 */
	render(
		source: TexImageSource,
		width: number,
		height: number,
		requested: readonly GpuRenderEffect[],
		options: GpuRenderOptions = {}
	): boolean {
		if (this.disposed || width <= 0 || height <= 0) return false;
		this.lastFailure = null;
		const effects = this.runnableEffects(requested);
		const gl = this.gl;
		if (this.canvas.width !== width || this.canvas.height !== height) {
			this.canvas.width = width;
			this.canvas.height = height;
		}

		try {
			const canReuseSource =
				options.sourceToken !== undefined &&
				this.lastUploadedSource === source &&
				this.lastUploadedSourceToken === options.sourceToken;
			if (!canReuseSource) {
				this.uploadTexture(this.sourceTexture, source);
				if (options.sourceToken !== undefined) {
					this.lastUploadedSource = source;
					this.lastUploadedSourceToken = options.sourceToken;
				} else {
					this.lastUploadedSource = null;
					this.lastUploadedSourceToken = null;
				}
			}
			if (options.backdrop) {
				this.uploadTexture(this.backdropTexture, options.backdrop);
			}

			let currentTexture = this.sourceTexture;
			let passIndex = 0;
			let passes = planEffectPasses(effects, true);
			const needsColorBatch = passes.some((pass) => pass.kind === 'color-batch');
			const colorBatchProgram = needsColorBatch ? this.getColorBatchProgram() : null;
			if (needsColorBatch && !colorBatchProgram) passes = planEffectPasses(effects, false);
			const firstPass = passes[0];
			const firstDefinition =
				firstPass?.kind === 'single' ? getGpuEffect(firstPass.effect.effectId) : undefined;
			const firstScatterResize =
				firstDefinition?.paperShader === undefined && Boolean(firstDefinition?.scatterVertexSource);
			const directFinalPass =
				(options.blendMode ?? 'normal') === 'normal' && !options.backdrop && passes.length > 0;
			const anyPremultiplied = passes.some((pass) => {
				if (pass.kind !== 'single') return false;
				const definition = getGpuEffect(pass.effect.effectId);
				return (
					definition !== undefined &&
					definition.paperShader === undefined &&
					definition.premultipliedInput?.(pass.effect.params) === true
				);
			});
			const anySeparable = passes.some(
				(pass) => pass.kind === 'single' && isSeparableEffect(pass.effect.effectId)
			);
			const needsPingTargets =
				!directFinalPass ||
				passes.length > 1 ||
				firstScatterResize ||
				anyPremultiplied ||
				anySeparable;
			if (needsPingTargets) {
				this.ensurePingTargets(width, height);
			}
			if (firstScatterResize && firstDefinition) {
				const sourceWidth =
					'videoWidth' in source
						? source.videoWidth
						: 'naturalWidth' in source
							? source.naturalWidth
							: 'displayWidth' in source
								? source.displayWidth
								: source.width;
				const sourceHeight =
					'videoHeight' in source
						? source.videoHeight
						: 'naturalHeight' in source
							? source.naturalHeight
							: 'displayHeight' in source
								? source.displayHeight
								: source.height;
				if (sourceWidth !== width || sourceHeight !== height) {
					// Exact scatter addresses texels rather than normalized UVs. Normalize
					// its first input to the output raster, reusing the existing ping targets.
					gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.framebuffers[0]);
					gl.framebufferTexture2D(
						gl.READ_FRAMEBUFFER,
						gl.COLOR_ATTACHMENT0,
						gl.TEXTURE_2D,
						this.sourceTexture,
						0
					);
					gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.framebuffers[1]);
					try {
						gl.blitFramebuffer(
							0,
							0,
							sourceWidth,
							sourceHeight,
							0,
							0,
							width,
							height,
							gl.COLOR_BUFFER_BIT,
							gl.LINEAR
						);
					} finally {
						gl.framebufferTexture2D(
							gl.READ_FRAMEBUFFER,
							gl.COLOR_ATTACHMENT0,
							gl.TEXTURE_2D,
							this.pingTextures[0],
							0
						);
					}
					currentTexture = this.pingTextures[1];
				}
			}

			for (let i = 0; i < passes.length; i++) {
				const pass = passes[i]!;
				const isFinalDirect = directFinalPass && i === passes.length - 1;
				const definition = pass.kind === 'single' ? getGpuEffect(pass.effect.effectId) : undefined;
				const premultipliedInput =
					pass.kind === 'single' &&
					definition?.paperShader === undefined &&
					definition?.premultipliedInput?.(pass.effect.params) === true;
				if (premultipliedInput) {
					// Premultiply once before the kernel, not four times per sampling tap.
					// Incrementing the pass keeps preparation and effect in separate targets.
					const preparation = this.getPremultiplyProgram();
					gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffers[passIndex % 2]);
					gl.viewport(0, 0, width, height);
					gl.activeTexture(gl.TEXTURE0);
					gl.bindTexture(gl.TEXTURE_2D, currentTexture);
					gl.useProgram(preparation.program);
					gl.uniform1i(this.location(preparation, 'uInputTex'), 0);
					gl.drawArrays(gl.TRIANGLES, 0, 6);
					currentTexture = this.pingTextures[passIndex % 2];
					passIndex++;
				}
				const target = isFinalDirect ? null : this.framebuffers[passIndex % 2];
				const targetTexture = isFinalDirect ? null : this.pingTextures[passIndex % 2];
				if (!isFinalDirect && (!target || !targetTexture)) return false;
				gl.bindFramebuffer(gl.FRAMEBUFFER, target);
				gl.viewport(0, 0, width, height);
				gl.activeTexture(gl.TEXTURE0);
				gl.bindTexture(gl.TEXTURE_2D, currentTexture);

				if (pass.kind === 'color-batch') {
					if (!colorBatchProgram) return false;
					const packed = this.colorBatchUniforms;
					packed.pack(pass.effects, width, height, options.time ?? 0);
					gl.useProgram(colorBatchProgram.program);
					gl.uniform1i(this.location(colorBatchProgram, 'uInputTex'), 0);
					gl.uniform1i(this.location(colorBatchProgram, 'uDataTex'), 1);
					if (pass.curvesEffect) {
						const curvesDef = getGpuEffect('gpu-curves');
						if (curvesDef && curvesDef.paperShader === undefined) {
							this.ensureDataTexture(curvesDef, pass.curvesEffect.params);
						}
					} else {
						gl.activeTexture(gl.TEXTURE1);
						if (!this.neutralBase) this.neutralBase = this.createNeutralBase();
						gl.bindTexture(gl.TEXTURE_2D, this.neutralBase);
					}
					gl.uniform1i(this.location(colorBatchProgram, 'uOpCount'), packed.count);
					gl.uniform1iv(this.location(colorBatchProgram, 'uKinds[0]'), packed.kinds);
					gl.uniform4fv(this.location(colorBatchProgram, 'uValues0[0]'), packed.values0);
					gl.uniform4fv(this.location(colorBatchProgram, 'uValues1[0]'), packed.values1);
					gl.drawArrays(gl.TRIANGLES, 0, 6);
					if (!isFinalDirect) {
						currentTexture = targetTexture;
						passIndex++;
					}
					continue;
				}

				const entry = pass.effect;
				if (!definition) {
					throw new Error(`GPU effect renderer unavailable: ${entry.effectId}`);
				}
				if (definition.paperShader !== undefined) {
					this.paperRenderer ??= new PaperShaderRenderer(gl);
					const params = entry.params;
					this.paperRenderer.draw(
						definition.paperShader,
						{
							params,
							seconds: options.time ?? 0,
							speed: Number(params.speed ?? 0),
							phase: Number(params.phase ?? 0),
							scale: Number(params.scale ?? 1),
							rotation: Number(params.rotation ?? 0),
							offsetX: Number(params.offsetX ?? 0),
							offsetY: Number(params.offsetY ?? 0)
						},
						width,
						height,
						currentTexture ?? undefined
					);
					if (!isFinalDirect) {
						currentTexture = targetTexture;
						passIndex++;
					}
					continue;
				}
				// Separable 2-pass execution for 2D-separable filters (gaussian blur, box blur, sharpen)
				// produces mathematically identical kernels with O(2R) instead of O(R^2) texture taps.
				if (
					(entry.effectId === 'gpu-gaussian-blur' || entry.effectId === 'gpu-box-blur') &&
					this.framebuffers[passIndex % 2] &&
					this.pingTextures[passIndex % 2]
				) {
					const referenceSize = options.referenceSize;
					const values = definition.uniformValues(
						entry.params,
						referenceSize?.width ?? width,
						referenceSize?.height ?? height,
						options.time ?? 0
					);
					const radius = values.uRadius ?? 0;
					if (radius >= 0.5) {
						const hSlot = passIndex % 2;
						const vSlot = (passIndex + 1) % 2;
						const hTarget = this.framebuffers[hSlot]!;
						const hTex = this.pingTextures[hSlot]!;
						const vTarget = isFinalDirect ? null : this.framebuffers[vSlot];
						const vTex = isFinalDirect ? null : this.pingTextures[vSlot];
						if (!isFinalDirect && (!vTarget || !vTex)) return false;
						const bundle =
							entry.effectId === 'gpu-gaussian-blur'
								? this.getGaussianBlur1dProgram()
								: this.getBoxBlur1dProgram();
						gl.useProgram(bundle.program);
						gl.uniform1i(this.location(bundle, 'uInputTex'), 0);
						for (const [name, value] of Object.entries(values)) {
							const loc = this.location(bundle, name);
							if (loc) gl.uniform1f(loc, value);
						}
						// Pass 1: horizontal 1D convolution into hTarget.
						gl.bindFramebuffer(gl.FRAMEBUFFER, hTarget);
						gl.viewport(0, 0, width, height);
						gl.activeTexture(gl.TEXTURE0);
						gl.bindTexture(gl.TEXTURE_2D, currentTexture);
						gl.uniform2f(this.location(bundle, 'uAxis'), 1, 0);
						gl.uniform1i(this.location(bundle, 'uUnpremultiply'), 0);
						gl.drawArrays(gl.TRIANGLES, 0, 6);
						// Pass 2: vertical 1D convolution into vTarget (or canvas).
						gl.bindFramebuffer(gl.FRAMEBUFFER, vTarget);
						gl.viewport(0, 0, width, height);
						gl.activeTexture(gl.TEXTURE0);
						gl.bindTexture(gl.TEXTURE_2D, hTex);
						gl.uniform2f(this.location(bundle, 'uAxis'), 0, 1);
						gl.uniform1i(this.location(bundle, 'uUnpremultiply'), Number(premultipliedInput));
						gl.drawArrays(gl.TRIANGLES, 0, 6);
						if (!isFinalDirect) {
							currentTexture = vTex;
							passIndex += 2;
						}
						continue;
					}
				}
				if (
					entry.effectId === 'gpu-sharpen' &&
					this.framebuffers[passIndex % 2] &&
					this.pingTextures[passIndex % 2] &&
					(isFinalDirect || currentTexture !== this.pingTextures[(passIndex + 1) % 2])
				) {
					const referenceSize = options.referenceSize;
					const values = definition.uniformValues(
						entry.params,
						referenceSize?.width ?? width,
						referenceSize?.height ?? height,
						options.time ?? 0
					);
					const hSlot = passIndex % 2;
					const vSlot = (passIndex + 1) % 2;
					const hTarget = this.framebuffers[hSlot]!;
					const hTex = this.pingTextures[hSlot]!;
					const vTarget = isFinalDirect ? null : this.framebuffers[vSlot];
					const vTex = isFinalDirect ? null : this.pingTextures[vSlot];
					if (!isFinalDirect && (!vTarget || !vTex)) return false;
					const hBundle = this.getSharpenHProgram();
					gl.bindFramebuffer(gl.FRAMEBUFFER, hTarget);
					gl.viewport(0, 0, width, height);
					gl.activeTexture(gl.TEXTURE0);
					gl.bindTexture(gl.TEXTURE_2D, currentTexture);
					gl.useProgram(hBundle.program);
					gl.uniform1i(this.location(hBundle, 'uInputTex'), 0);
					gl.uniform1f(this.location(hBundle, 'uRadius'), values.uRadius ?? 1);
					gl.uniform1f(this.location(hBundle, 'uWidth'), values.uWidth ?? width);
					gl.drawArrays(gl.TRIANGLES, 0, 6);

					const vBundle = this.getSharpenVProgram();
					gl.bindFramebuffer(gl.FRAMEBUFFER, vTarget);
					gl.viewport(0, 0, width, height);
					gl.useProgram(vBundle.program);
					gl.activeTexture(gl.TEXTURE0);
					gl.bindTexture(gl.TEXTURE_2D, currentTexture);
					gl.activeTexture(gl.TEXTURE1);
					gl.bindTexture(gl.TEXTURE_2D, hTex);
					gl.uniform1i(this.location(vBundle, 'uInputTex'), 0);
					gl.uniform1i(this.location(vBundle, 'uBlurTex'), 1);
					gl.uniform1f(this.location(vBundle, 'uAmount'), values.uAmount ?? 1);
					gl.uniform1f(this.location(vBundle, 'uRadius'), values.uRadius ?? 1);
					gl.uniform1f(this.location(vBundle, 'uHeight'), values.uHeight ?? height);
					gl.drawArrays(gl.TRIANGLES, 0, 6);
					if (!isFinalDirect) {
						currentTexture = vTex;
						passIndex += 2;
					}
					continue;
				}
				const bundle = this.getProgram(definition);
				gl.useProgram(bundle.program);
				if (definition.premultipliedInput)
					gl.uniform1i(this.location(bundle, 'uPremultipliedInput'), Number(premultipliedInput));

				for (const [name, unit] of bundle.samplerUnits) {
					if (name === 'uInputTex') continue;
					gl.uniform1i(this.location(bundle, name), unit);
				}
				this.ensureDataTexture(definition, entry.params);

				// Scatter passes address actual texels. Fragment effects use the authored
				// pixel grid so preview quality and export size do not change their look.
				const referenceSize = definition.scatterVertexSource ? undefined : options.referenceSize;
				const values = definition.uniformValues(
					entry.params,
					referenceSize?.width ?? width,
					referenceSize?.height ?? height,
					options.time ?? 0,
					options.progress
				);
				for (const [name, value] of Object.entries(values)) {
					const loc = this.location(bundle, name);
					if (loc) gl.uniform1f(loc, value);
				}

				if (definition.scatterVertexSource) {
					gl.clearColor(0, 0, 0, 0);
					gl.clear(gl.COLOR_BUFFER_BIT);
					gl.drawArrays(gl.POINTS, 0, width * height);
				} else {
					gl.drawArrays(gl.TRIANGLES, 0, 6);
				}
				if (!isFinalDirect) {
					currentTexture = targetTexture;
					passIndex++;
				}
			}

			if (directFinalPass) return true;

			// Final blend pass to the canvas: processed clip over the backdrop
			// (opaque black when none) with the clip's blend mode.
			const blend = this.getBlendProgram();
			const mode = BLEND_MODE_INDEX[options.blendMode ?? 'normal'] ?? 0;
			gl.bindFramebuffer(gl.FRAMEBUFFER, null);
			gl.viewport(0, 0, width, height);
			gl.useProgram(blend.program);
			gl.activeTexture(gl.TEXTURE0);
			gl.bindTexture(gl.TEXTURE_2D, currentTexture);
			gl.activeTexture(gl.TEXTURE1);
			if (options.backdrop && this.backdropTexture) {
				gl.bindTexture(gl.TEXTURE_2D, this.backdropTexture);
			} else {
				// No backdrop: a transparent-black base keeps 'normal' a straight
				// blit and lets non-normal modes operate against empty alpha.
				if (!this.neutralBase) this.neutralBase = this.createNeutralBase();
				gl.bindTexture(gl.TEXTURE_2D, this.neutralBase);
			}
			gl.uniform1i(this.location(blend, 'uLayerTex'), 0);
			gl.uniform1i(this.location(blend, 'uBaseTex'), 1);
			gl.uniform1f(this.location(blend, 'uOpacity'), 1);
			gl.uniform1f(this.location(blend, 'uDissolveAlpha'), options.dissolveAlpha ?? 1);
			gl.uniform1i(this.location(blend, 'uMode'), mode);
			gl.clearColor(0, 0, 0, 0);
			gl.clear(gl.COLOR_BUFFER_BIT);
			gl.drawArrays(gl.TRIANGLES, 0, 6);
			return true;
		} catch (error) {
			this.lastFailure = error instanceof Error ? error.message : String(error);
			return false;
		}
	}

	/** Compile and cache the bokeh blur transition shader ahead of playback. */
	warmBokehTransition(): void {
		if (this.disposed || this.bokehTransitionProgram || this.gl.isContextLost?.()) return;
		try {
			this.getBokehTransitionProgram();
		} catch {
			// Fall back to regular render path if compilation fails.
		}
	}

	/**
	 * Render the hexagonal bokeh blur transition on this WebGL2 context.
	 * Accepts null for an unsampled side (p <= 0.46 or p >= 0.54) to skip its upload.
	 */
	renderBokehBlurTransition(
		leftSource: TexImageSource | null,
		rightSource: TexImageSource | null,
		width: number,
		height: number,
		progress: number,
		radiusFraction: number,
		brightness: number
	): boolean {
		if (this.disposed || width <= 0 || height <= 0) return false;
		const gl = this.gl;
		if (gl.isContextLost?.()) return false;
		this.lastFailure = null;
		try {
			if (this.canvas.width !== width) this.canvas.width = width;
			if (this.canvas.height !== height) this.canvas.height = height;
			const bundle = this.getBokehTransitionProgram();
			if (leftSource) {
				this.lastUploadedSource = null;
				this.lastUploadedSourceToken = null;
				gl.activeTexture(gl.TEXTURE0);
				this.uploadTexture(this.sourceTexture, leftSource);
			}
			if (rightSource) {
				gl.activeTexture(gl.TEXTURE1);
				this.uploadTexture(this.backdropTexture, rightSource);
			}
			gl.bindFramebuffer(gl.FRAMEBUFFER, null);
			gl.viewport(0, 0, width, height);
			gl.useProgram(bundle.program);
			gl.activeTexture(gl.TEXTURE0);
			gl.bindTexture(gl.TEXTURE_2D, leftSource ? this.sourceTexture : this.backdropTexture);
			gl.activeTexture(gl.TEXTURE1);
			gl.bindTexture(gl.TEXTURE_2D, rightSource ? this.backdropTexture : this.sourceTexture);
			gl.uniform1i(this.location(bundle, 'uLeftTex'), 0);
			gl.uniform1i(this.location(bundle, 'uRightTex'), 1);
			gl.uniform1f(this.location(bundle, 'uProgress'), progress);
			gl.uniform2f(this.location(bundle, 'uSize'), width, height);
			gl.uniform1f(this.location(bundle, 'uRadius'), radiusFraction);
			gl.uniform1f(this.location(bundle, 'uBrightness'), brightness);
			gl.drawArrays(gl.TRIANGLES, 0, 6);
			return true;
		} catch (error) {
			this.lastFailure = error instanceof Error ? error.message : String(error);
			return false;
		}
	}

	/** Last compile/render failure, exposed for diagnostics and browser tests. */
	failureReason(): string | null {
		return this.lastFailure;
	}

	private neutralBase: WebGLTexture | null = null;

	private createNeutralBase(): WebGLTexture {
		const gl = this.gl;
		const texture = this.createTexture();
		gl.bindTexture(gl.TEXTURE_2D, texture);
		gl.texImage2D(
			gl.TEXTURE_2D,
			0,
			gl.RGBA8,
			1,
			1,
			0,
			gl.RGBA,
			gl.UNSIGNED_BYTE,
			new Uint8Array([0, 0, 0, 0])
		);
		return texture;
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		const gl = this.gl;
		if (this.contextLostListener) {
			this.canvas.removeEventListener('webglcontextlost', this.contextLostListener);
			this.contextLostListener = null;
		}
		this.paperRenderer?.dispose();
		const lost = gl.isContextLost?.() === true;
		if (!lost) {
			for (const bundle of this.programs.values()) gl.deleteProgram(bundle.program);
			if (this.blendProgram) gl.deleteProgram(this.blendProgram.program);
			if (this.bokehTransitionProgram) gl.deleteProgram(this.bokehTransitionProgram.program);
			if (this.premultiplyProgram) gl.deleteProgram(this.premultiplyProgram.program);
			if (this.gaussianBlur1dProgram) gl.deleteProgram(this.gaussianBlur1dProgram.program);
			if (this.boxBlur1dProgram) gl.deleteProgram(this.boxBlur1dProgram.program);
			if (this.sharpenHProgram) gl.deleteProgram(this.sharpenHProgram.program);
			if (this.sharpenVProgram) gl.deleteProgram(this.sharpenVProgram.program);
			if (this.colorBatchProgram) gl.deleteProgram(this.colorBatchProgram.program);
			gpuResourcePool.clearForContext(gl);
			for (const texture of this.pingTextures) if (texture) gl.deleteTexture(texture);
			for (const framebuffer of this.framebuffers)
				if (framebuffer) gl.deleteFramebuffer(framebuffer);
			if (this.sourceTexture) gl.deleteTexture(this.sourceTexture);
			if (this.backdropTexture) gl.deleteTexture(this.backdropTexture);
			if (this.neutralBase) gl.deleteTexture(this.neutralBase);
			for (const cached of this.dataTextures) gl.deleteTexture(cached.texture);
			gl.deleteShader(this.vertexShader);
		} else {
			gpuResourcePool.clearForContext(gl);
		}
		this.dataTextures.length = 0;
		this.dataTextureBytes = 0;
		this.lastUploadedSource = null;
		this.lastUploadedSourceToken = null;
		this.pingTextures = [null, null];
		this.framebuffers = [null, null];
		this.programs.clear();
		// Deleting resources alone retains the browser's limited native context slot.
		// This compositor is terminally disposed and its canvas is no longer rendered.
		if (!lost) gl.getExtension('WEBGL_lose_context')?.loseContext();
	}
}

/** Create a compositor for a canvas; null when WebGL2 is unavailable. */
export function createGpuCompositor(
	canvas: HTMLCanvasElement | OffscreenCanvas
): GpuCompositor | null {
	return GpuCompositor.create(canvas);
}
