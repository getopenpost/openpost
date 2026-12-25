import { afterEach, describe, expect, it, vi } from 'vitest';
import { GpuCompositor } from './compositor';
import { getGpuEffectDefaultParams } from './registry';

afterEach(() => vi.restoreAllMocks());

function makeSolidCanvas(color: string): OffscreenCanvas {
	const canvas = new OffscreenCanvas(32, 32);
	const ctx = canvas.getContext('2d')!;
	ctx.fillStyle = color;
	ctx.fillRect(0, 0, 32, 32);
	return canvas;
}

function readCenterPixel(canvas: OffscreenCanvas): [number, number, number, number] {
	const copy = new OffscreenCanvas(canvas.width, canvas.height);
	const ctx = copy.getContext('2d')!;
	ctx.drawImage(canvas, 0, 0);
	const data = ctx.getImageData(16, 16, 1, 1).data;
	return [data[0]!, data[1]!, data[2]!, data[3]!];
}

describe('GpuCompositor sourceToken texture reuse', () => {
	it('skips redundant texImage2D uploads when source and sourceToken match and re-uploads on change', () => {
		const target = new OffscreenCanvas(32, 32);
		const compositor = GpuCompositor.create(target);
		if (!compositor) return;

		try {
			const texSpy = vi.spyOn(WebGL2RenderingContext.prototype, 'texImage2D');
			const source = makeSolidCanvas('#4080c0');
			const brightness = {
				effectId: 'gpu-brightness',
				params: { ...getGpuEffectDefaultParams('gpu-brightness'), amount: 0 }
			};

			// First render uploads source texture once (plus 1x1 neutral base if needed)
			expect(compositor.render(source, 32, 32, [brightness], { sourceToken: 'frame:1' })).toBe(
				true
			);
			const uploadsAfterFirst = texSpy.mock.calls.filter(
				(args: readonly unknown[]) => args[5] === source
			).length;
			expect(uploadsAfterFirst).toBe(1);
			const firstPixel = readCenterPixel(target);

			// Re-rendering with updated effect params and identical sourceToken skips source upload
			const brighter = {
				effectId: 'gpu-brightness',
				params: { ...getGpuEffectDefaultParams('gpu-brightness'), amount: 0.4 }
			};
			for (let i = 0; i < 5; i++) {
				expect(
					compositor.render(source, 32, 32, [brighter], { sourceToken: 'frame:1', time: i * 0.1 })
				).toBe(true);
			}
			const uploadsAfterReuse = texSpy.mock.calls.filter(
				(args: readonly unknown[]) => args[5] === source
			).length;
			expect(uploadsAfterReuse).toBe(1);
			const brighterPixel = readCenterPixel(target);
			expect(brighterPixel[0]).toBeGreaterThan(firstPixel[0]);

			// Changing source pixels and bumping sourceToken re-uploads immediately
			const ctx = source.getContext('2d')!;
			ctx.fillStyle = '#e02020';
			ctx.fillRect(0, 0, 32, 32);
			expect(compositor.render(source, 32, 32, [brightness], { sourceToken: 'frame:2' })).toBe(
				true
			);
			const uploadsAfterBump = texSpy.mock.calls.filter(
				(args: readonly unknown[]) => args[5] === source
			).length;
			expect(uploadsAfterBump).toBe(2);
			const redPixel = readCenterPixel(target);
			expect(redPixel[0]).toBeGreaterThan(200);
			expect(redPixel[2]).toBeLessThan(60);

			// Omitting sourceToken always uploads and invalidates the cache
			expect(compositor.render(source, 32, 32, [brightness])).toBe(true);
			const uploadsAfterUntokened = texSpy.mock.calls.filter(
				(args: readonly unknown[]) => args[5] === source
			).length;
			expect(uploadsAfterUntokened).toBe(3);
		} finally {
			compositor.dispose();
		}
	});
});
