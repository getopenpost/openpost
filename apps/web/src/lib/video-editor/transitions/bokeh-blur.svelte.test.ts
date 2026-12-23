import { expect, it } from 'vitest';
import { getGpuTransition } from './gpu';
import { transitionCatalog } from './catalog';
import { transitionRegistry } from './registry';

const WIDTH = 64;
const HEIGHT = 36;

/** A frame split into a dark and a bright half, so defocus shows at the seam. */
function source(dark: string, bright: string): OffscreenCanvas {
	const canvas = new OffscreenCanvas(WIDTH, HEIGHT);
	const context = canvas.getContext('2d')!;
	context.fillStyle = dark;
	context.fillRect(0, 0, WIDTH / 2, HEIGHT);
	context.fillStyle = bright;
	context.fillRect(WIDTH / 2, 0, WIDTH / 2, HEIGHT);
	return canvas;
}

function pixels(canvas: OffscreenCanvas): number[] {
	return [...canvas.getContext('2d')!.getImageData(0, 0, WIDTH, HEIGHT).data];
}

it('defocuses from the outgoing to the incoming frame and stays opaque', () => {
	expect(transitionCatalog().curated.map((entry) => entry.id)).toContain('bokehBlur');
	const renderer = transitionRegistry.getRenderer('bokehBlur')!;
	expect(getGpuTransition(renderer.gpuTransitionId!)?.id).toBe('bokehBlur');
	const outgoing = source('#202020', '#d0d0d0');
	const incoming = source('#102060', '#f0b040');
	const render = (progress: number) => {
		const output = new OffscreenCanvas(WIDTH, HEIGHT);
		renderer.renderCanvas!(
			output.getContext('2d')!,
			outgoing,
			incoming,
			progress,
			undefined,
			{ width: WIDTH, height: HEIGHT },
			{}
		);
		return pixels(output);
	};
	expect(render(0)).toEqual(pixels(outgoing));
	expect(render(1)).toEqual(pixels(incoming));

	// Just left of the seam the bright half bleeds in, before and after the switch.
	const seam = (HEIGHT / 2) * WIDTH * 4 + (WIDTH / 2 - 1) * 4;
	expect(render(0.3)[seam]).toBeGreaterThan(pixels(outgoing)[seam]! + 20);
	expect(render(0.7)[seam]).toBeGreaterThan(pixels(incoming)[seam]! + 20);
	const middle = render(0.5);
	expect(middle).not.toEqual(pixels(outgoing));
	expect(middle).not.toEqual(pixels(incoming));
	// Graphics cards round the blended samples differently, by a few steps at most.
	expect(Math.min(...middle.filter((_, index) => index % 4 === 3))).toBeGreaterThanOrEqual(250);
});
