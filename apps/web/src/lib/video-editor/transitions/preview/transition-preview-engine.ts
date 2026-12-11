/** Ported from FreeCut's MIT-licensed transition preview, using OpenPost's Canvas renderers. */

import { transitionRegistry } from '../index';
import { defaultTransitionProperties } from '../default-properties';
import type { FlipDirection, SlideDirection, WipeDirection } from '../types';
import { createPosterQueue } from '../../preview/poster-queue';
import {
	copyPosterCanvas,
	createPosterCanvas,
	POSTER_WIDTH as TRANSITION_PREVIEW_WIDTH,
	POSTER_HEIGHT as TRANSITION_PREVIEW_HEIGHT,
	type PreviewCanvas
} from '../../preview/poster-canvas';

export { TRANSITION_PREVIEW_WIDTH, TRANSITION_PREVIEW_HEIGHT };

const FRAME_A_URL = new URL('./frame-a.svg', import.meta.url).href;
const FRAME_B_URL = new URL('./frame-b.svg', import.meta.url).href;
const BRIGHT_POSTER_IDS = new Set(['fade', 'dipToColorDissolve', 'flip']);

export type PreviewDirection = WipeDirection | SlideDirection | FlipDirection | undefined;

export interface TransitionPreviewFrames {
	a: PreviewCanvas;
	b: PreviewCanvas;
}

let framesPromise: Promise<TransitionPreviewFrames | null> | null = null;
let renderCanvas: PreviewCanvas | null = null;
const queuePoster = createPosterQueue<PreviewCanvas>(2);

async function loadFrame(url: string): Promise<PreviewCanvas> {
	const canvas = createPosterCanvas();
	if (!canvas || typeof Image === 'undefined')
		throw new Error('Transition preview is unavailable.');
	const context = canvas.getContext('2d');
	if (!context) throw new Error('Transition preview canvas is unavailable.');
	const image = new Image();
	image.src = url;
	if (typeof image.decode === 'function') await image.decode();
	else {
		await new Promise<void>((resolve, reject) => {
			image.onload = () => resolve();
			image.onerror = () => reject(new Error('Transition preview image failed to load.'));
		});
	}
	context.drawImage(image, 0, 0, TRANSITION_PREVIEW_WIDTH, TRANSITION_PREVIEW_HEIGHT);
	return canvas;
}

export function getTransitionPreviewFrames(): Promise<TransitionPreviewFrames | null> {
	framesPromise ??= Promise.all([loadFrame(FRAME_A_URL), loadFrame(FRAME_B_URL)])
		.then(([a, b]) => ({ a, b }))
		.catch(() => null);
	return framesPromise;
}

export function transitionPosterProgress(presentationId: string): number {
	return BRIGHT_POSTER_IDS.has(presentationId) ? 0.1 : 0.5;
}

export function renderTransitionPreviewFrame(
	frames: TransitionPreviewFrames,
	presentationId: string,
	direction: PreviewDirection,
	progress: number
): PreviewCanvas | null {
	renderCanvas ??= createPosterCanvas();
	const context = renderCanvas?.getContext('2d');
	if (!renderCanvas || !context) return null;
	context.clearRect(0, 0, TRANSITION_PREVIEW_WIDTH, TRANSITION_PREVIEW_HEIGHT);
	const definition = transitionRegistry.getDefinition(presentationId);
	const renderer = transitionRegistry.getRenderer(presentationId)?.renderCanvas;
	if (!definition || !renderer) return null;
	try {
		renderer(
			context as OffscreenCanvasRenderingContext2D,
			frames.a as OffscreenCanvas,
			frames.b as OffscreenCanvas,
			progress,
			direction,
			{ width: TRANSITION_PREVIEW_WIDTH, height: TRANSITION_PREVIEW_HEIGHT },
			defaultTransitionProperties(definition)
		);
		return renderCanvas;
	} catch {
		return null;
	}
}

export function getTransitionPreviewPoster(
	presentationId: string,
	direction?: PreviewDirection,
	signal?: AbortSignal
): Promise<PreviewCanvas | null> {
	const key = `${presentationId}:${direction ?? ''}`;
	return queuePoster(key, signal, async (hasWaiters) => {
		const frames = await getTransitionPreviewFrames();
		if (!frames || !hasWaiters()) return null;
		const rendered = renderTransitionPreviewFrame(
			frames,
			presentationId,
			direction,
			transitionPosterProgress(presentationId)
		);
		return rendered ? copyPosterCanvas(rendered) : null;
	});
}
