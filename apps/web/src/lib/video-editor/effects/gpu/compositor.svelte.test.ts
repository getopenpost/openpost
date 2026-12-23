import { describe, expect, it, vi } from 'vitest';
import { GpuCompositor } from './compositor';
import { lut, encodeLutData } from './lut';
import type { GpuParamValues } from './types';

function solidLut(red: number, green: number, blue: number, size = 2): GpuParamValues {
	const data = new Uint8Array(size ** 3 * 4);
	for (let index = 0; index < data.length; index += 4) data.set([red, green, blue, 255], index);
	return { lutSize: size, lutData: encodeLutData(data), intensity: 1 };
}

function fixture() {
	const canvas = new OffscreenCanvas(1, 1);
	const compositor = GpuCompositor.create(canvas)!;
	const source = new ImageData(new Uint8ClampedArray([80, 120, 160, 255]), 1, 1);
	const read = new OffscreenCanvas(1, 1).getContext('2d', {
		willReadFrequently: true
	})!;
	return {
		compositor,
		gl: canvas.getContext('webgl2')!,
		render(params: GpuParamValues) {
			expect(compositor.render(source, 1, 1, [{ effectId: 'gpu-lut', params }])).toBe(true);
			read.drawImage(canvas, 0, 0);
			return [...read.getImageData(0, 0, 1, 1).data];
		}
	};
}

describe('GPU effect texture reuse', () => {
	it('keeps distinct clip LUTs resident while rendering their current colors', () => {
		const { compositor, render } = fixture();
		if (lut.paperShader !== undefined) throw new Error('Expected a LUT program.');
		const build = vi.spyOn(lut.dataTexture!, 'build');
		const red = solidLut(255, 0, 0);
		const blue = solidLut(0, 0, 255);
		try {
			for (let frame = 0; frame < 3; frame++) {
				expect(render(red)).toEqual([255, 0, 0, 255]);
				expect(render(blue)).toEqual([0, 0, 255, 255]);
			}
			expect(build).toHaveBeenCalledTimes(2);
		} finally {
			build.mockRestore();
			compositor.dispose();
		}
	});

	it('releases large LUTs evicted by the retained-byte budget', () => {
		const { compositor, render, gl } = fixture();
		if (lut.paperShader !== undefined) throw new Error('Expected a LUT program.');
		const build = vi.spyOn(lut.dataTexture!, 'build');
		// Each 129-cube consumes over 8 MiB. Two exceed the 16 MiB retention budget.
		const red = solidLut(255, 0, 0, 129);
		const blue = solidLut(0, 0, 255, 129);
		try {
			expect(render(red)).toEqual([255, 0, 0, 255]);
			const redTexture = gl.getParameter(gl.TEXTURE_BINDING_3D);
			expect(render(blue)).toEqual([0, 0, 255, 255]);
			expect(gl.isTexture(redTexture)).toBe(false);
			const blueTexture = gl.getParameter(gl.TEXTURE_BINDING_3D);
			expect(render(red)).toEqual([255, 0, 0, 255]);
			expect(gl.isTexture(blueTexture)).toBe(false);
			expect(build).toHaveBeenCalledTimes(3);
		} finally {
			build.mockRestore();
			compositor.dispose();
		}
	});
});

it('keeps an active compositor usable after other compositors are disposed', () => {
	const active = fixture();
	const retired: OffscreenCanvas[] = [];
	try {
		expect(active.render(solidLut(255, 0, 0))).toEqual([255, 0, 0, 255]);
		for (let index = 0; index < 32; index++) {
			const canvas = new OffscreenCanvas(1, 1);
			retired.push(canvas);
			const transient = GpuCompositor.create(canvas);
			expect(transient).not.toBeNull();
			transient!.dispose();
		}
		expect(active.render(solidLut(0, 0, 255))).toEqual([0, 0, 255, 255]);
	} finally {
		active.compositor.dispose();
		for (const canvas of retired)
			canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext();
	}
});

it('renders hexagonal bokeh blur transitions on WebGL2 with single-side skipping', () => {
	const width = 64;
	const height = 36;
	const output = new OffscreenCanvas(width, height);
	const compositor = GpuCompositor.create(output)!;
	const left = new OffscreenCanvas(width, height);
	const leftCtx = left.getContext('2d')!;
	leftCtx.fillStyle = '#202020';
	leftCtx.fillRect(0, 0, width / 2, height);
	leftCtx.fillStyle = '#d0d0d0';
	leftCtx.fillRect(width / 2, 0, width / 2, height);
	const right = new OffscreenCanvas(width, height);
	const rightCtx = right.getContext('2d')!;
	rightCtx.fillStyle = '#102060';
	rightCtx.fillRect(0, 0, width / 2, height);
	rightCtx.fillStyle = '#f0b040';
	rightCtx.fillRect(width / 2, 0, width / 2, height);
	const read = new OffscreenCanvas(width, height).getContext('2d', {
		willReadFrequently: true
	})!;
	const renderAt = (p: number) => {
		expect(
			compositor.renderBokehBlurTransition(
				p < 0.54 ? left : null,
				p > 0.46 ? right : null,
				width,
				height,
				p,
				0.07,
				0.06
			)
		).toBe(true);
		read.drawImage(output, 0, 0);
		return [...read.getImageData(0, 0, width, height).data];
	};
	try {
		const seam = (height / 2) * width * 4 + (width / 2 - 1) * 4;
		const start = renderAt(0);
		const early = renderAt(0.3);
		const middle = renderAt(0.5);
		const late = renderAt(0.7);
		const end = renderAt(1);
		expect(early[seam]).toBeGreaterThan(start[seam]! + 20);
		expect(late[seam]).toBeGreaterThan(end[seam]! + 20);
		expect(middle).not.toEqual(start);
		expect(middle).not.toEqual(end);
		expect(middle.filter((_, index) => index % 4 === 3).every((alpha) => alpha === 255)).toBe(true);
	} finally {
		compositor.dispose();
	}
});
