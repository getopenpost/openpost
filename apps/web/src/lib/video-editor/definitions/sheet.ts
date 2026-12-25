/* A row of small pictures that shows what a definition does, drawn by the real renderers. */
import { createGpuCompositor } from '../effects/gpu/compositor';
import { getGpuEffectDefaultParams } from '../effects/gpu/registry';
import { getEffectPreviewSample } from '../effects/preview/effect-preview-engine';
import { defaultTransitionProperties } from '../transitions/default-properties';
import { getTransitionPreviewFrames } from '../transitions/preview/transition-preview-engine';
import { transitionRegistry } from '../transitions/registry';

const SHEET_STEPS = [0, 0.25, 0.5, 0.75, 1] as const;

export interface SheetPictures {
	a: CanvasImageSource;
	b: CanvasImageSource;
}

function scaled(picture: CanvasImageSource, width: number, height: number): OffscreenCanvas {
	const canvas = new OffscreenCanvas(width, height);
	const context = canvas.getContext('2d')!;
	context.imageSmoothingQuality = 'high';
	context.drawImage(picture, 0, 0, width, height);
	return canvas;
}

async function samplePictures(): Promise<SheetPictures> {
	const frames = await getTransitionPreviewFrames();
	if (!frames) throw new Error('Sample pictures are unavailable.');
	return frames;
}

export interface DefinitionPainter {
	/** Draws the result at a share of its length; the canvas stays valid until the next call. */
	paint(progress: number): OffscreenCanvas;
	dispose(): void;
}

/** Draws one transition or effect at any point, with the renderers preview and export use. */
export async function definitionPainter(
	reference: string,
	size: { width: number; height: number },
	pictures?: SheetPictures
): Promise<DefinitionPainter> {
	const { width, height } = size;
	const canvas = new OffscreenCanvas(width, height);
	const transition = transitionRegistry.getDefinition(reference);
	if (transition) {
		const { a, b } = pictures ?? (await samplePictures());
		const [left, right] = [scaled(a, width, height), scaled(b, width, height)];
		const draw = transitionRegistry.getRenderer(reference)!.renderCanvas!;
		const context = canvas.getContext('2d')!;
		const properties = defaultTransitionProperties(transition);
		return {
			paint(progress) {
				context.clearRect(0, 0, width, height);
				draw(context, left, right, progress, undefined, size, properties);
				return canvas;
			},
			dispose() {}
		};
	}
	const sample = pictures?.a ?? (await getEffectPreviewSample());
	const compositor = createGpuCompositor(canvas);
	if (!sample || !compositor) throw new Error('Effects cannot be drawn here.');
	const source = scaled(sample, width, height);
	const effects = [{ effectId: reference, params: getGpuEffectDefaultParams(reference) }];
	return {
		paint(progress) {
			compositor.render(source, width, height, effects, {
				time: progress * 2,
				progress
			});
			return canvas;
		},
		dispose: () => compositor.dispose()
	};
}

/** The transition or effect at five points of its length, side by side. */
export async function definitionSheet(
	reference: string,
	size: { width: number; height: number },
	pictures?: SheetPictures
): Promise<OffscreenCanvas> {
	const painter = await definitionPainter(reference, size, pictures);
	const sheet = new OffscreenCanvas(size.width * SHEET_STEPS.length, size.height);
	const context = sheet.getContext('2d')!;
	try {
		SHEET_STEPS.forEach((progress, index) =>
			context.drawImage(painter.paint(progress), index * size.width, 0)
		);
		return sheet;
	} finally {
		painter.dispose();
	}
}
