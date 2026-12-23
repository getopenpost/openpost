import { expect, it } from 'vitest';
import { CanvasStackCompositor } from '../../media/canvas-stack-compositor';
import { getGpuEffectDefaultParams } from './registry';
import { acquireSharedGpuCompositor, releaseSharedGpuCompositor } from './shared-gpu-compositor';

it('keeps grading a long-lived preview after the browser takes the graphics context away', async () => {
	const output = new OffscreenCanvas(16, 16);
	const stack = new CanvasStackCompositor(output);
	const source = new OffscreenCanvas(16, 16);
	const paint = source.getContext('2d')!;
	paint.fillStyle = '#ff0000';
	paint.fillRect(0, 0, 16, 16);
	const read = new OffscreenCanvas(16, 16).getContext('2d', { willReadFrequently: true })!;
	const draw = () => {
		stack.beginFrame(16, 16, '#000000');
		stack.compositeLayer(
			{ source, width: 16, height: 16 },
			{
				id: 'clip',
				type: 'video',
				label: 'Clip',
				trackId: 'track',
				from: 0,
				durationInFrames: 30,
				effects: [
					{
						id: 'gray',
						type: 'gpu',
						enabled: true,
						effectId: 'gpu-grayscale',
						params: getGpuEffectDefaultParams('gpu-grayscale')
					}
				]
			},
			1,
			0
		);
		read.drawImage(output, 0, 0);
		return [...read.getImageData(8, 8, 1, 1).data];
	};
	try {
		const graded = draw();
		expect(graded[0]).toBe(graded[1]);

		const shared = acquireSharedGpuCompositor()!;
		releaseSharedGpuCompositor();
		const lost = new Promise((resolve) =>
			shared.canvas.addEventListener('webglcontextlost', resolve, { once: true })
		);
		// SAFETY: The shared compositor draws with WebGL2 on this canvas.
		const gl = shared.canvas.getContext('webgl2') as WebGL2RenderingContext;
		gl.getExtension('WEBGL_lose_context')!.loseContext();
		await lost;

		expect(draw()).toEqual(graded);
	} finally {
		stack.dispose();
	}
});
