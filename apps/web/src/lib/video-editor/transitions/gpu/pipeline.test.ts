import { expect, it, vi } from 'vitest';
import { TransitionPipeline } from './pipeline';

it('draws nothing on a graphics device it no longer has', () => {
	const createShaderModule = vi.fn();
	// SAFETY: The test only reaches the few device calls that the pipeline makes before drawing.
	const device = { createSampler: vi.fn(), createShaderModule } as unknown as GPUDevice;
	const pipeline = TransitionPipeline.create(device)!;
	pipeline.destroy();
	// SAFETY: A destroyed pipeline must not read its inputs.
	const picture = {} as OffscreenCanvas;
	expect(pipeline.render('fade', picture, picture, 0.5, 16, 16)).toBeNull();
	expect(createShaderModule).not.toHaveBeenCalled();
});
