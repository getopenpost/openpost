/** Reads a drawn canvas back as I420 planes. The GPU converts, so only the planes are copied. */

const VERTEX = `#version 300 es
void main() {
	gl_Position = vec4(vec2(gl_VertexID & 1, gl_VertexID >> 1) * 4.0 - 1.0, 0.0, 1.0);
}`;

// Every output texel holds four consecutive bytes of the planes.
const FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D picture;
uniform ivec2 size;
out vec4 bytes;
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722) * 219.0 / 255.0;
const vec3 U = vec3(-0.2126, -0.7152, 0.9278) / 1.8556 * 224.0 / 255.0;
const vec3 V = vec3(0.7874, -0.7152, -0.0722) / 1.5748 * 224.0 / 255.0;
void main() {
	ivec2 texel = ivec2(gl_FragCoord.xy);
	int first = (texel.y * size.x + texel.x) * 4;
	int lumaSize = size.x * size.y;
	int chromaSize = lumaSize / 4;
	int chromaWidth = size.x / 2;
	vec4 result = vec4(0.0);
	for (int i = 0; i < 4; i++) {
		int index = first + i;
		if (index < lumaSize) {
			vec3 color = texelFetch(picture, ivec2(index % size.x, index / size.x), 0).rgb;
			result[i] = dot(color, LUMA) + 16.0 / 255.0;
			continue;
		}
		index -= lumaSize;
		bool isU = index < chromaSize;
		if (!isU) index -= chromaSize;
		// Between four pixels, so linear filtering returns their average.
		vec2 center = vec2(index % chromaWidth, index / chromaWidth) * 2.0 + 1.0;
		vec3 color = textureLod(picture, center / vec2(size), 0.0).rgb;
		result[i] = dot(color, isU ? U : V) + 128.0 / 255.0;
	}
	bytes = result;
}`;

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
	const shader = gl.createShader(type);
	if (!shader) throw new Error('Failed to create a shader.');
	gl.shaderSource(shader, source);
	gl.compileShader(shader);
	return shader;
}

export class PlanarCanvasReader {
	private readonly rows: number;

	private constructor(
		private readonly gl: WebGL2RenderingContext,
		private readonly width: number,
		height: number
	) {
		this.rows = PlanarCanvasReader.rowsFor(height);
		const program = gl.createProgram();
		gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
		gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
		gl.linkProgram(program);
		if (!gl.getProgramParameter(program, gl.LINK_STATUS))
			throw new Error(gl.getProgramInfoLog(program) ?? 'Failed to link the picture shader.');
		gl.useProgram(program);
		gl.uniform2i(gl.getUniformLocation(program, 'size'), width, height);
		gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
		gl.bindRenderbuffer(gl.RENDERBUFFER, gl.createRenderbuffer());
		gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, width, this.rows);
		gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
		gl.framebufferRenderbuffer(
			gl.FRAMEBUFFER,
			gl.COLOR_ATTACHMENT0,
			gl.RENDERBUFFER,
			gl.getParameter(gl.RENDERBUFFER_BINDING)
		);
		gl.viewport(0, 0, width, this.rows);
	}

	private static rowsFor(height: number): number {
		return Math.ceil((height * 3) / 8);
	}

	/** Null when this browser has no WebGL2 to spare. */
	static create(width: number, height: number): PlanarCanvasReader | null {
		const gl = new OffscreenCanvas(1, 1).getContext('webgl2', { antialias: false, depth: false });
		if (!gl) return null;
		const limit = gl.getParameter(gl.MAX_RENDERBUFFER_SIZE);
		if (width <= limit && this.rowsFor(height) <= limit) {
			try {
				return new PlanarCanvasReader(gl, width, height);
			} catch {
				// A driver that rejects the shader leaves the caller with its slower path.
			}
		}
		gl.getExtension('WEBGL_lose_context')?.loseContext();
		return null;
	}

	/** Bytes `read` needs: the planes, rounded up to a whole row. */
	static byteLength(width: number, height: number): number {
		return width * this.rowsFor(height) * 4;
	}

	/** False when the GPU context was lost; the bytes are then not the picture. */
	read(canvas: OffscreenCanvas, planes: Uint8Array): boolean {
		const { gl } = this;
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
		gl.drawArrays(gl.TRIANGLES, 0, 3);
		gl.readPixels(0, 0, this.width, this.rows, gl.RGBA, gl.UNSIGNED_BYTE, planes);
		return !gl.isContextLost() && gl.getError() === gl.NO_ERROR;
	}

	dispose(): void {
		this.gl.getExtension('WEBGL_lose_context')?.loseContext();
	}
}
