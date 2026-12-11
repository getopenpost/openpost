/**
 * Live effect previews rendered by the same WebGL2 compositor as playback and export.
 * Ported from FreeCut's effect-thumbnail engine and adapted to OpenPost's registry.
 */

import { previewKey } from './preview-key';
import { createGpuCompositor, type GpuCompositor } from '../gpu/compositor';
import { getGpuEffect } from '../gpu/registry';
import {
	defaultGpuParams,
	normalizeGpuParam,
	type GpuParamValues,
	type GpuShaderDefinition
} from '../gpu/types';
import type { EffectTemplate } from '../../timeline/effect-drop';
import { createPosterQueue } from '../../preview/poster-queue';
import {
	copyPosterCanvas,
	createHtmlCanvas,
	createOffscreenCanvas,
	createPosterCanvas,
	POSTER_WIDTH as EFFECT_PREVIEW_WIDTH,
	POSTER_HEIGHT as EFFECT_PREVIEW_HEIGHT,
	type PreviewCanvas
} from '../../preview/poster-canvas';

export { EFFECT_PREVIEW_WIDTH, EFFECT_PREVIEW_HEIGHT };

const SAMPLE_URL = new URL('./effect-preview-sample.svg', import.meta.url).href;
const LOGO_SAMPLE_URL = new URL('./effect-preview-logo.svg', import.meta.url).href;

interface PreviewPipeline {
	canvas: PreviewCanvas;
	compositor: GpuCompositor;
}

let pipeline: PreviewPipeline | null = null;
let pipelinePromise: Promise<PreviewPipeline | null> | null = null;
const samplePromises = new Map<string, Promise<PreviewCanvas | null>>();
const queuePoster = createPosterQueue<EffectPreviewFrame>(1);

export interface EffectPreviewFrame {
	canvas: PreviewCanvas;
	mode: 'gpu' | 'fallback';
}

export function getEffectPreviewPoster(
	effects: readonly EffectTemplate[],
	signal?: AbortSignal
): Promise<EffectPreviewFrame | null> {
	return queuePoster(previewKey(effects), signal, async (hasWaiters) => {
		const sample = await getEffectPreviewSample(effects);
		if (!sample || !hasWaiters()) return null;
		await ensureEffectPreviewPipeline();
		if (!hasWaiters()) return null;
		const rendered = renderEffectPreviewFrame(sample, effects, 1);
		const canvas = copyPosterCanvas(rendered.canvas);
		return canvas ? { canvas, mode: rendered.mode } : null;
	});
}

export function ensureEffectPreviewPipeline(): Promise<PreviewPipeline | null> {
	if (pipelinePromise) return pipelinePromise;
	pipelinePromise = Promise.resolve().then(() => {
		const candidates = [createHtmlCanvas(), createOffscreenCanvas()];
		for (const canvas of candidates) {
			if (!canvas) continue;
			const compositor = createGpuCompositor(canvas);
			if (!compositor) continue;
			pipeline = { canvas, compositor };
			return pipeline;
		}
		return null;
	});
	return pipelinePromise;
}

/** Decode each bundled sample once; logo effects need transparent input bounds. */
export function getEffectPreviewSample(
	effects: readonly EffectTemplate[] = []
): Promise<PreviewCanvas | null> {
	const source = effects.some((effect) => getGpuEffect(effect.effectId)?.preview?.sample === 'logo')
		? LOGO_SAMPLE_URL
		: SAMPLE_URL;
	const cached = samplePromises.get(source);
	if (cached) return cached;
	const samplePromise = new Promise<PreviewCanvas | null>((resolve) => {
		const canvas = createPosterCanvas();
		// eslint-disable-next-line anti-slop/no-runtime-typeof -- this is the SSR boundary for the browser Image API.
		if (!canvas || typeof Image === 'undefined') {
			resolve(null);
			return;
		}
		const context = canvas.getContext('2d');
		if (!context) {
			resolve(null);
			return;
		}
		const image = new Image();
		image.onload = () => {
			context.drawImage(image, 0, 0, EFFECT_PREVIEW_WIDTH, EFFECT_PREVIEW_HEIGHT);
			resolve(canvas);
		};
		image.onerror = () => resolve(null);
		image.src = source;
	});
	samplePromises.set(source, samplePromise);
	return samplePromise;
}

/**
 * The live preview sample on the user's own footage: the selected clip's poster
 * cropped to the preview frame. Effects that need a transparent logo keep the
 * bundled sample.
 */
export async function getClipPreviewSample(
	effects: readonly EffectTemplate[],
	poster: ImageBitmap | null
): Promise<PreviewCanvas | null> {
	const needsLogo = effects.some(
		(effect) => getGpuEffect(effect.effectId)?.preview?.sample === 'logo'
	);
	if (!poster || needsLogo) return getEffectPreviewSample(effects);
	const canvas = createPosterCanvas();
	const context = canvas?.getContext('2d');
	if (!canvas || !context) return getEffectPreviewSample(effects);
	const scale = Math.max(
		EFFECT_PREVIEW_WIDTH / poster.width,
		EFFECT_PREVIEW_HEIGHT / poster.height
	);
	const width = poster.width * scale;
	const height = poster.height * scale;
	context.drawImage(
		poster,
		(EFFECT_PREVIEW_WIDTH - width) / 2,
		(EFFECT_PREVIEW_HEIGHT - height) / 2,
		width,
		height
	);
	return canvas;
}

/** Push neutral defaults toward a useful poster value without leaving the declared range. */
function getShowcaseParams(definition: GpuShaderDefinition): GpuParamValues {
	if (definition.preview)
		return {
			...defaultGpuParams(definition.schema),
			...definition.preview.params
		};
	return Object.fromEntries(
		definition.schema.map((param) => {
			if (!param.type || param.type === 'number') {
				const value =
					param.default === param.min
						? param.min + (param.max - param.min) * 0.3
						: param.default === param.max
							? param.default
							: param.default + (param.max - param.default) * 0.3;
				return [param.name, value];
			}
			return [param.name, param.default];
		})
	);
}

/** Blend from registry defaults to the poster target. Non-numeric choices use the target. */
function blendGpuPreviewParams(
	effectId: string,
	target: GpuParamValues,
	strength: number
): GpuParamValues {
	const definition = getGpuEffect(effectId);
	if (!definition) return target;
	return {
		...target,
		...Object.fromEntries(
			definition.schema.map((param) => {
				if (!param.type || param.type === 'number') {
					const goal = Number(normalizeGpuParam(param, target[param.name] ?? param.default));
					return [param.name, param.default + (goal - param.default) * strength];
				}
				return [param.name, target[param.name] ?? param.default];
			})
		)
	};
}

function renderGpuEffectPreview(
	sample: TexImageSource,
	effects: readonly { effectId: string; target: GpuParamValues }[],
	strength: number,
	time: number
): PreviewCanvas | null {
	const ready = pipeline;
	if (!ready) return null;
	const rendered = ready.compositor.render(
		sample,
		EFFECT_PREVIEW_WIDTH,
		EFFECT_PREVIEW_HEIGHT,
		effects.map((effect) => ({
			effectId: effect.effectId,
			params: blendGpuPreviewParams(effect.effectId, effect.target, strength)
		})),
		{ time }
	);
	return rendered ? ready.canvas : null;
}

/** Render a GPU stack through the same compositor as playback and export. */
export function renderEffectPreviewFrame(
	sample: PreviewCanvas,
	effects: readonly EffectTemplate[],
	strength: number,
	time = 0
): EffectPreviewFrame {
	const enabled = effects.filter((effect) => effect.enabled !== false);
	const gpuEffects = enabled.flatMap((effect) => {
		const definition = getGpuEffect(effect.effectId);
		if (!definition) return [];
		return [
			{
				effectId: effect.effectId,
				target: effect.params ? { ...effect.params } : getShowcaseParams(definition)
			}
		];
	});

	let source: PreviewCanvas = sample;
	let gpuRendered = false;
	if (gpuEffects.length > 0) {
		const output = renderGpuEffectPreview(source, gpuEffects, strength, time);
		if (output) {
			source = output;
			gpuRendered = true;
		}
	}
	if (gpuRendered) return { canvas: source, mode: 'gpu' };
	return { canvas: sample, mode: 'fallback' };
}
