/*
 * Runs shader transitions. One WebGL2 canvas per page or worker serves every
 * renderer; the caller copies the picture out before the next one is drawn.
 */
import type { CheckedShaderDefinition } from './schema';
import { fragmentSource } from './shader-source';

const VERTEX = `#version 300 es
out vec2 opUv;
void main() {
  vec2 corner = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  opUv = corner;
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}
`;
const MAX_PROGRAMS = 24;

export class ShaderCompileError extends Error {
	constructor(readonly log: string) {
		super('Shader could not be compiled.');
	}
}

interface Program {
	program: WebGLProgram;
	locations: Map<string, WebGLUniformLocation | null>;
}

export class TransitionShaderRunner {
	readonly canvas = new OffscreenCanvas(1, 1);
	private readonly gl: WebGL2RenderingContext;
	private readonly programs = new Map<string, Program>();
	private readonly textures: WebGLTexture[];

	constructor() {
		const gl = this.canvas.getContext('webgl2', {
			alpha: true,
			// Clips blend as they do on the canvas, whose pixels are premultiplied.
			premultipliedAlpha: true,
			antialias: false,
			depth: false,
			stencil: false
		});
		if (!gl) throw new Error('WebGL2 is unavailable.');
		this.gl = gl;
		this.textures = [0, 1].map(() => {
			const texture = gl.createTexture();
			gl.bindTexture(gl.TEXTURE_2D, texture);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
			return texture;
		});
		gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
		gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
	}

	get lost(): boolean {
		return this.gl.isContextLost();
	}

	private shader(type: number, source: string): WebGLShader {
		const { gl } = this;
		const shader = gl.createShader(type)!;
		gl.shaderSource(shader, source);
		gl.compileShader(shader);
		if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
		const log = gl.getShaderInfoLog(shader) ?? '';
		gl.deleteShader(shader);
		throw new ShaderCompileError(log);
	}

	private program(source: string): Program {
		const known = this.programs.get(source);
		if (known) {
			this.programs.delete(source);
			this.programs.set(source, known);
			return known;
		}
		const { gl } = this;
		const vertex = this.shader(gl.VERTEX_SHADER, VERTEX);
		const fragment = this.shader(gl.FRAGMENT_SHADER, source);
		const program = gl.createProgram();
		gl.attachShader(program, vertex);
		gl.attachShader(program, fragment);
		gl.linkProgram(program);
		gl.deleteShader(vertex);
		gl.deleteShader(fragment);
		if (!gl.getProgramParameter(program, gl.LINK_STATUS))
			throw new ShaderCompileError(gl.getProgramInfoLog(program) ?? '');
		const [oldest] = this.programs;
		if (oldest && this.programs.size >= MAX_PROGRAMS) {
			gl.deleteProgram(oldest[1].program);
			this.programs.delete(oldest[0]);
		}
		const entry = { program, locations: new Map() };
		this.programs.set(source, entry);
		return entry;
	}

	/** Draws one frame on `canvas`; throws when the shader or the graphics card fails. */
	draw(
		source: string,
		from: TexImageSource,
		to: TexImageSource,
		width: number,
		height: number,
		uniforms: Record<string, number>
	): void {
		const { gl } = this;
		const { program, locations } = this.program(source);
		if (this.canvas.width !== width) this.canvas.width = width;
		if (this.canvas.height !== height) this.canvas.height = height;
		gl.viewport(0, 0, width, height);
		gl.useProgram(program);
		const location = (name: string) => {
			let known = locations.get(name);
			if (known === undefined) {
				known = gl.getUniformLocation(program, name);
				locations.set(name, known);
			}
			return known;
		};
		[from, to].forEach((picture, unit) => {
			gl.activeTexture(gl.TEXTURE0 + unit);
			gl.bindTexture(gl.TEXTURE_2D, this.textures[unit]!);
			gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture);
			gl.uniform1i(location(unit === 0 ? 'opFrom' : 'opTo'), unit);
		});
		for (const [name, value] of Object.entries(uniforms)) gl.uniform1f(location(name), value);
		gl.drawArrays(gl.TRIANGLES, 0, 3);
		if (gl.isContextLost()) throw new Error('The graphics card stopped the shader.');
	}

	/** Waits until the card has drawn the frame. */
	finish(): void {
		this.gl.readPixels(0, 0, 1, 1, this.gl.RGBA, this.gl.UNSIGNED_BYTE, new Uint8Array(4));
	}

	dispose(): void {
		this.gl.getExtension('WEBGL_lose_context')?.loseContext();
	}
}

let shared: TransitionShaderRunner | null = null;
const sources = new WeakMap<CheckedShaderDefinition, string>();

export function drawShaderTransition(
	definition: CheckedShaderDefinition,
	context: OffscreenCanvasRenderingContext2D,
	left: OffscreenCanvas,
	right: OffscreenCanvas,
	uniforms: Record<string, number>
): void {
	if (shared?.lost) shared = null;
	shared ??= new TransitionShaderRunner();
	let source = sources.get(definition);
	if (!source) {
		source = fragmentSource(definition);
		sources.set(definition, source);
	}
	const { width, height } = context.canvas;
	shared.draw(source, left, right, width, height, uniforms);
	context.drawImage(shared.canvas, 0, 0);
}
