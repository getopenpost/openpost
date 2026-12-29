import { applyColorEffectsToPixels, renderColorEffectsWithCanvas2D } from './cpu-renderer';
import { EDITOR_COLOR_ADJUSTMENT_KEYS, EDITOR_COLOR_ADJUSTMENT_RANGES } from './controls';
import { boundedColorWheels, type EditorColorGrade } from './model';
import type {
	EditorColorCompositor,
	EditorColorRenderEffect,
	EditorColorRenderOptions
} from './rendering';

export { IMAGE_COLOR_GRADE_VERSION } from './model';
export type { EditorColorGradeAdjustments } from './model';

function rounded(value: number): number {
	return Math.round(value * 1_000_000) / 1_000_000;
}

/** Translate still-image controls into the canonical video color pipeline. */
export function editorColorGradeAdjustmentsToEffects(
	grade: EditorColorGrade
): EditorColorRenderEffect[] {
	const adjustments = { ...grade };
	for (const key of EDITOR_COLOR_ADJUSTMENT_KEYS) {
		const { min, max } = EDITOR_COLOR_ADJUSTMENT_RANGES[key];
		const value = grade[key];
		adjustments[key] = Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : 0;
	}
	const effects: EditorColorRenderEffect[] = [];
	if (adjustments.brightness) {
		effects.push({
			effectId: 'gpu-brightness',
			params: { amount: adjustments.brightness }
		});
	}
	if (adjustments.exposure) {
		effects.push({
			effectId: 'gpu-exposure',
			params: {
				exposure: rounded(adjustments.exposure * 3),
				offset: 0,
				gamma: 1
			}
		});
	}
	if (adjustments.contrast) {
		effects.push({
			effectId: 'gpu-contrast',
			params: { amount: 1 + adjustments.contrast }
		});
	}
	if (adjustments.saturation) {
		effects.push({
			effectId: 'gpu-saturation',
			params: { amount: 1 + adjustments.saturation }
		});
	}
	if (adjustments.vibrance) {
		effects.push({
			effectId: 'gpu-vibrance',
			params: { amount: adjustments.vibrance }
		});
	}
	if (adjustments.hue) {
		effects.push({
			effectId: 'gpu-hue-shift',
			params: { shift: ((adjustments.hue % 1) + 1) % 1, span: 1, flow: 0 }
		});
	}
	if (adjustments.temperature || adjustments.tint) {
		effects.push({
			effectId: 'gpu-temperature',
			params: { temperature: adjustments.temperature, tint: adjustments.tint }
		});
	}
	if (adjustments.highlights || adjustments.shadows) {
		effects.push({
			effectId: 'gpu-color-wheels',
			params: {
				lift: 0,
				gain: 1,
				gamma: 1,
				offset: 0,
				shadows: rounded(adjustments.shadows * 100),
				highlights: rounded(adjustments.highlights * 100)
			}
		});
	}
	if (adjustments.wheels)
		effects.push({
			effectId: 'gpu-color-wheels',
			params: { ...boundedColorWheels(adjustments.wheels) }
		});
	if (adjustments.curves)
		effects.push({ effectId: 'gpu-curves', params: { ...adjustments.curves } });
	return effects;
}

export interface ImageGradeGpu {
	compositor: EditorColorCompositor;
	canvas: HTMLCanvasElement | OffscreenCanvas;
}

/** Grades still pictures on the graphics card, or on the CPU when there is none to use. */
export class ImageGradeRenderer {
	private readonly cpuCanvas = document.createElement('canvas');

	/** `gpu` answers with a working context on each call, so a lost one is simply replaced. */
	constructor(private readonly gpu: () => ImageGradeGpu | null = () => null) {}

	/** The returned canvas is reused by the next render; copy what you keep. */
	render(
		source: TexImageSource,
		width: number,
		height: number,
		adjustments: EditorColorGrade,
		options?: EditorColorRenderOptions
	): HTMLCanvasElement | OffscreenCanvas | null {
		const effects = editorColorGradeAdjustmentsToEffects(adjustments);
		if (effects.length > 0) {
			try {
				const gpu = this.gpu();
				if (gpu?.compositor.render(source, width, height, effects, options)) return gpu.canvas;
			} catch {
				// The Canvas2D path below draws the same grade.
			}
		}
		return renderColorEffectsWithCanvas2D(this.cpuCanvas, source, width, height, effects)
			? this.cpuCanvas
			: null;
	}

	dispose(): void {
		this.cpuCanvas.width = this.cpuCanvas.height = 0;
	}
}

export function applyImageGradePixels(
	pixels: Uint8ClampedArray,
	adjustments: EditorColorGrade
): void {
	applyColorEffectsToPixels(pixels, editorColorGradeAdjustmentsToEffects(adjustments));
}
