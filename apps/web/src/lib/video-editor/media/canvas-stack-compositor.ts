import { ShaderBackgroundRenderer } from '../backgrounds/shader-renderer';
import { shaderTime } from '../backgrounds/shaders';
/** Shared preview/export compositor for transformed layers and real backdrops. */

import type { TimelineItem, TimelineTransition } from '../project/types';
import type { GpuRenderEffect } from '../effects/gpu/compositor';
import { isDefinitionReference } from '../definitions/types';
import { getGpuEffectDefaultParams, gpuEffectsArePerPixel } from '../effects/gpu/registry';
import { isNonNormalBlend } from '../effects/gpu/blend-modes';
import { blendImageData } from '../effects/gpu/cpu-blend';
import { drawCursor } from '../demo/cursor-render.ts';
import { motionFrameOf } from '../motion/frame-state';
import { applyHideAreasToCanvas } from '../motion/hide-render';
import { mediaDrawGeometry, type MediaDrawGeometry } from './render-geometry';
import { applyCropFeatherMask, hasCropFeather } from './crop-layout';
import { transitionRegistry } from '../transitions';
import { TransitionPipeline } from '../transitions/gpu/pipeline';
import { createCanvasGpuDevice } from './canvas-gpu-device';
import { ShapeMaskRasterizer } from '../shapes/masks';
import { drawCornerPinImage, hasCornerPin, resolveCornerPinForSize } from '../preview/corner-pin';
import { clampBackground } from '../backgrounds/types';
import {
	createBackgroundGpuRenderer,
	GPU_BACKGROUND_PIXEL_THRESHOLD,
	renderBackgroundCpu,
	type BackgroundGpuAdapter
} from '../backgrounds/render';
import { canvasPool } from '../effects/gpu/gpu-resource-pool';
import {
	acquireSharedGpuCompositor,
	liveSharedGpuCompositor,
	releaseSharedGpuCompositor
} from '../effects/gpu/shared-gpu-compositor';

type StackCanvas = HTMLCanvasElement | OffscreenCanvas;
type StackContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
interface RoundedPathContext {
	roundRect?: (x: number, y: number, width: number, height: number, radius: number) => void;
	rect: (x: number, y: number, width: number, height: number) => void;
}

export interface StackLayerSource {
	source: CanvasImageSource & TexImageSource;
	width: number;
	height: number;
	/** Native source or authored raster dimensions before rendering at another quality. */
	referenceSize?: { width: number; height: number };
}

export interface StackTransitionParticipant {
	source: StackLayerSource | null;
	item: TimelineItem;
	alpha: number;
	masks?: TimelineItem[];
}

export interface CanvasStackDiagnostics {
	webgl2Ready: boolean;
	webgpuTransitionsReady: boolean;
}

export interface CanvasStackCompositorOptions {
	backgroundAdapter?: BackgroundGpuAdapter | null;
	referenceSize?: { width: number; height: number };
	/** Frames per second of the sequence, for effects that follow the length of a clip. */
	fps?: number;
}

/** Share of a clip that has played at a frame, 0 on its first and 1 on its last. */
export function clipProgress(
	item: Pick<TimelineItem, 'from' | 'durationInFrames'>,
	frame: number
): number {
	return Math.min(1, Math.max(0, (frame - item.from) / Math.max(1, item.durationInFrames - 1)));
}

function createRawCanvas(width: number, height: number): StackCanvas {
	if (typeof OffscreenCanvas === 'function') return new OffscreenCanvas(width, height);
	const c = document.createElement('canvas');
	c.width = width;
	c.height = height;
	return c;
}

function acquireCanvas(width: number, height: number): StackCanvas {
	const pooled = canvasPool.acquire(width, height);
	if (pooled) return pooled.canvas;
	return createRawCanvas(width, height);
}

function releaseCanvas(canvas: StackCanvas | null): void {
	if (!canvas) return;
	canvasPool.release(canvas);
}

interface CanvasSizeResult {
	canvas: StackCanvas;
	context: StackContext;
}

interface RenderedGpuLayer {
	image: CanvasImageSource;
	width: number;
	height: number;
}

function numericProperty(
	properties: TimelineTransition['properties'],
	key: string,
	fallback: number
): number {
	const raw = properties?.[key];
	if (raw === undefined || raw === null || raw === '') return fallback;
	const parsed = Number(raw);
	return Number.isFinite(parsed) ? parsed : fallback;
}

function ensureCanvasSize(
	canvas: StackCanvas,
	context: StackContext,
	targetWidth: number,
	targetHeight: number
): CanvasSizeResult {
	if (canvas.width === targetWidth && canvas.height === targetHeight) return { canvas, context };
	const pooled = canvasPool.acquire(targetWidth, targetHeight);
	if (pooled) {
		releaseCanvas(canvas);
		const nextCanvas = pooled.canvas;
		const nextContext = nextCanvas.getContext('2d');
		if (!nextContext) throw new Error('Failed to acquire pooled canvas context.');
		nextContext.imageSmoothingEnabled = true;
		nextContext.imageSmoothingQuality = 'high';
		return { canvas: nextCanvas, context: nextContext };
	}
	canvas.width = targetWidth;
	canvas.height = targetHeight;
	context.imageSmoothingEnabled = true;
	context.imageSmoothingQuality = 'high';
	return { canvas, context };
}

export function itemOpacity(item: TimelineItem): number {
	return Math.min(1, Math.max(0, item.transform?.opacity ?? 1));
}

export function transitionPresentation({ presentation, type }: TimelineTransition): string {
	return presentation ?? (type === 'fade-black' ? 'dipToColorDissolve' : 'fade');
}

export function drawTransformedLayer(
	context: StackContext,
	image: CanvasImageSource,
	sourceWidth: number,
	sourceHeight: number,
	item: TimelineItem,
	canvasWidth: number,
	canvasHeight: number,
	alpha: number
): void {
	const transform = item.transform ?? {};
	const geometry = mediaDrawGeometry(item, sourceWidth, sourceHeight, canvasWidth, canvasHeight);
	const motion = motionFrameOf(item);
	const stab = motion?.stabilization;
	const hideAreas = motion?.hideAreas;

	let drawImageSource = image;
	let redactedCanvas: StackCanvas | null = null;
	if (hideAreas && hideAreas.length > 0) {
		const rw = Math.max(1, Math.round(sourceWidth));
		const rh = Math.max(1, Math.round(sourceHeight));
		redactedCanvas = acquireCanvas(rw, rh);
		const redactCtx = redactedCanvas.getContext('2d', { willReadFrequently: true });
		if (!redactCtx) {
			releaseCanvas(redactedCanvas);
			throw new Error('Could not apply hidden areas: 2D canvas context is unavailable.');
		}
		redactCtx.globalAlpha = 1;
		redactCtx.globalCompositeOperation = 'source-over';
		redactCtx.filter = 'none';
		redactCtx.clearRect(0, 0, rw, rh);
		redactCtx.drawImage(image, 0, 0, rw, rh);
		applyHideAreasToCanvas(redactCtx, rw, rh, hideAreas);
		drawImageSource = redactedCanvas;
	}
	try {
		if (geometry.pointer || hasCropFeather(geometry.featherPixels)) {
			const width = Math.max(1, Math.ceil(geometry.drawWidth));
			const height = Math.max(1, Math.ceil(geometry.drawHeight));
			const localCanvas = acquireCanvas(width, height);
			const localContext = localCanvas.getContext('2d');
			if (localContext) {
				localContext.globalAlpha = 1;
				localContext.globalCompositeOperation = 'source-over';
				localContext.filter = 'none';
				localContext.clearRect(0, 0, width, height);
				drawMediaIntoLocalCanvas(
					localContext,
					drawImageSource,
					geometry,
					transform.cornerRadius ?? 0,
					true,
					stab
				);
				context.save();
				applyLayerTransform(context, transform, geometry, alpha);
				context.drawImage(localCanvas, -geometry.anchorX, -geometry.anchorY);
				context.restore();
			}
			releaseCanvas(localCanvas);
			return;
		}
		context.save();
		applyLayerTransform(context, transform, geometry, alpha);
		clipRoundedRect(
			context,
			-geometry.anchorX,
			-geometry.anchorY,
			geometry.drawWidth,
			geometry.drawHeight,
			transform.cornerRadius ?? 0
		);
		clipRect(context, geometry.viewportRect, -geometry.anchorX, -geometry.anchorY);
		if (stab) {
			const cx = -geometry.anchorX + geometry.mediaRect.x + geometry.mediaRect.width * 0.5;
			const cy = -geometry.anchorY + geometry.mediaRect.y + geometry.mediaRect.height * 0.5;
			context.translate(cx, cy);
			context.scale(stab.scale, stab.scale);
			context.translate(stab.tx * geometry.mediaRect.width, stab.ty * geometry.mediaRect.height);
			context.rotate((stab.rotationDeg * Math.PI) / 180);
			context.translate(-cx, -cy);
		}
		context.drawImage(
			drawImageSource,
			geometry.sourceX,
			geometry.sourceY,
			geometry.sourceWidth,
			geometry.sourceHeight,
			-geometry.anchorX + geometry.mediaRect.x,
			-geometry.anchorY + geometry.mediaRect.y,
			geometry.mediaRect.width,
			geometry.mediaRect.height
		);
		context.restore();
	} finally {
		releaseCanvas(redactedCanvas);
	}
}

/** Moves the origin to the anchor of a layer, turned and scaled like it. */
export function applyLayerTransform(
	context: StackContext,
	transform: NonNullable<TimelineItem['transform']>,
	geometry: MediaDrawGeometry,
	alpha: number
): void {
	context.globalAlpha = Math.min(1, Math.max(0, alpha));
	context.translate(geometry.centerX, geometry.centerY);
	context.rotate(((transform.rotation ?? 0) * Math.PI) / 180);
	context.scale(
		(transform.flipHorizontal === true ? -1 : 1) * (transform.scaleX ?? 1),
		(transform.flipVertical === true ? -1 : 1) * (transform.scaleY ?? 1)
	);
}

function drawMediaIntoLocalCanvas(
	context: StackContext,
	image: CanvasImageSource,
	geometry: MediaDrawGeometry,
	cornerRadius: number,
	applyFeather: boolean,
	stab?: import('../motion/types').StabilizationPose | null
): void {
	context.save();
	clipRoundedRect(context, 0, 0, geometry.drawWidth, geometry.drawHeight, cornerRadius);
	clipRect(context, geometry.viewportRect);
	if (stab) {
		const cx = geometry.mediaRect.x + geometry.mediaRect.width * 0.5;
		const cy = geometry.mediaRect.y + geometry.mediaRect.height * 0.5;
		context.save();
		context.translate(cx, cy);
		context.scale(stab.scale, stab.scale);
		context.translate(stab.tx * geometry.mediaRect.width, stab.ty * geometry.mediaRect.height);
		context.rotate((stab.rotationDeg * Math.PI) / 180);
		context.translate(-cx, -cy);
	}
	context.drawImage(
		image,
		geometry.sourceX,
		geometry.sourceY,
		geometry.sourceWidth,
		geometry.sourceHeight,
		geometry.mediaRect.x,
		geometry.mediaRect.y,
		geometry.mediaRect.width,
		geometry.mediaRect.height
	);
	if (stab) context.restore();
	if (geometry.pointer) drawCursor(context, geometry.pointer);
	context.restore();
	if (applyFeather) applyCropFeatherMask(context, geometry.viewportRect, geometry.featherPixels);
}

function clipRoundedRect(
	context: StackContext,
	x: number,
	y: number,
	width: number,
	height: number,
	radius: number
): void {
	const cornerRadius = Math.min(Math.max(0, radius), width / 2, height / 2);
	if (cornerRadius <= 0) return;
	context.beginPath();
	const pathContext: RoundedPathContext = context;
	if (pathContext.roundRect) pathContext.roundRect(x, y, width, height, cornerRadius);
	else pathContext.rect(x, y, width, height);
	context.clip();
}

function clipRect(
	context: StackContext,
	rect: { x: number; y: number; width: number; height: number },
	offsetX = 0,
	offsetY = 0
): void {
	context.beginPath();
	context.rect(offsetX + rect.x, offsetY + rect.y, rect.width, rect.height);
	context.clip();
}

interface SharedTransitionGpu {
	device: GPUDevice;
	pipeline: TransitionPipeline;
}

let sharedTransitionGpu: SharedTransitionGpu | null = null;
let sharedTransitionGpuPromise: Promise<SharedTransitionGpu | null> | null = null;
let sharedTransitionGpuUnavailable = false;

async function acquireSharedTransitionGpu(): Promise<SharedTransitionGpu | null> {
	if (sharedTransitionGpu) return sharedTransitionGpu;
	if (sharedTransitionGpuUnavailable) return null;
	if (sharedTransitionGpuPromise) return sharedTransitionGpuPromise;
	sharedTransitionGpuPromise = (async () => {
		const device = await createCanvasGpuDevice();
		if (!device) {
			sharedTransitionGpuUnavailable = true;
			return null;
		}
		let pipeline: TransitionPipeline | null = null;
		try {
			pipeline = TransitionPipeline.create(device);
			if (!pipeline) {
				sharedTransitionGpuUnavailable = true;
				return null;
			}
			// An accepted upload does not prove that a driver can render and return
			// canvas pixels. Exercise the same round trip once per session before replacing Canvas2D.
			const left = new OffscreenCanvas(16, 16);
			const right = new OffscreenCanvas(16, 16);
			const leftContext = left.getContext('2d');
			const rightContext = right.getContext('2d');
			const result = new OffscreenCanvas(16, 16).getContext('2d');
			if (!leftContext || !rightContext || !result) {
				sharedTransitionGpuUnavailable = true;
				return null;
			}
			leftContext.fillStyle = '#ff0000';
			leftContext.fillRect(0, 0, 16, 16);
			rightContext.fillStyle = '#0000ff';
			rightContext.fillRect(0, 0, 16, 16);
			const output = pipeline.render('fade', left, right, 0.5, 16, 16);
			if (!output) {
				sharedTransitionGpuUnavailable = true;
				return null;
			}
			result.drawImage(output, 0, 0);
			const pixel = result.getImageData(8, 8, 1, 1).data;
			await device.queue.onSubmittedWorkDone();
			if (
				pixel[0]! < 127 ||
				pixel[0]! > 128 ||
				pixel[1] !== 0 ||
				pixel[2]! < 127 ||
				pixel[2]! > 128 ||
				pixel[3] !== 255
			) {
				sharedTransitionGpuUnavailable = true;
				return null;
			}
			const created: SharedTransitionGpu = { device, pipeline };
			sharedTransitionGpu = created;
			void device.lost.then(() => {
				if (sharedTransitionGpu !== created) return;
				created.pipeline.destroy();
				sharedTransitionGpu = null;
				sharedTransitionGpuPromise = null;
			});
			return created;
		} catch {
			sharedTransitionGpuUnavailable = true;
			return null;
		} finally {
			if (sharedTransitionGpu?.device !== device) {
				pipeline?.destroy();
				device.destroy();
			}
		}
	})();
	const resolved = await sharedTransitionGpuPromise;
	if (!resolved) sharedTransitionGpuPromise = null;
	return resolved;
}

/** One persistent canvas stack sharing a single WebGL2 compositor across preview and export. */
export class CanvasStackCompositor {
	private context: StackContext;
	private layerCanvas: StackCanvas;
	private layerContext: StackContext;
	private sharedGpu: {
		compositor: import('../effects/gpu/compositor').GpuCompositor;
		canvas: StackCanvas;
	} | null = null;
	private sharedGpuRequested = false;
	private transitionPipelineRequested = false;
	private readonly maskRasterizer = new ShapeMaskRasterizer();
	private cornerPinCanvas: StackCanvas;
	private cornerPinContext: StackContext;
	private backgroundCanvas: StackCanvas;
	private backgroundContext: StackContext;
	private backgroundGpu: BackgroundGpuAdapter | null = null;
	private shaderRenderer: ShaderBackgroundRenderer | null = null;
	private readonly createBackgroundGpuOnDemand: boolean;
	private lastBackgroundKey: string | null = null;
	private lastBackgroundW = 0;
	private lastBackgroundH = 0;
	private transitionLeftCanvas: StackCanvas | null;
	private transitionRightCanvas: StackCanvas | null;
	private transitionOutputCanvas: StackCanvas | null;
	private transitionOutputContext: StackContext | null;
	private readonly transitionLeftStack: CanvasStackCompositor | null;
	private readonly transitionRightStack: CanvasStackCompositor | null;
	private transitionPipeline: TransitionPipeline | null = null;
	private effectReadCanvas: OffscreenCanvas | null = null;
	private effectReadContext: OffscreenCanvasRenderingContext2D | null = null;
	private disposed = false;
	private width = 1;
	private height = 1;
	private lastFrameBackground: string | null = null;
	private hasPaintedLayers = false;
	private lastFailure: string | null = null;
	private exactRenderFailure: string | null = null;

	constructor(
		private canvas: StackCanvas,
		withTransitionBranches = true,
		private readonly options?: CanvasStackCompositorOptions
	) {
		const context = canvas.getContext('2d');
		if (!context) throw new Error('Failed to create the composition canvas context.');
		this.context = context;
		this.context.imageSmoothingEnabled = true;
		this.context.imageSmoothingQuality = 'high';
		this.layerCanvas = acquireCanvas(1, 1);
		const layerContext = this.layerCanvas.getContext('2d');
		if (!layerContext) throw new Error('Failed to create the layer canvas context.');
		this.layerContext = layerContext;
		this.layerContext.imageSmoothingEnabled = true;
		this.layerContext.imageSmoothingQuality = 'high';
		this.cornerPinCanvas = acquireCanvas(1, 1);
		const cornerPinContext = this.cornerPinCanvas.getContext('2d');
		if (!cornerPinContext) throw new Error('Failed to create the corner pin canvas context.');
		this.cornerPinContext = cornerPinContext;
		this.cornerPinContext.imageSmoothingEnabled = true;
		this.cornerPinContext.imageSmoothingQuality = 'high';
		this.backgroundCanvas = acquireCanvas(1, 1);
		const backgroundContext = this.backgroundCanvas.getContext('2d');
		if (!backgroundContext) throw new Error('Failed to create the background canvas context.');
		this.backgroundContext = backgroundContext;
		this.backgroundContext.imageSmoothingEnabled = true;
		this.backgroundContext.imageSmoothingQuality = 'high';
		if (options && 'backgroundAdapter' in options) {
			this.backgroundGpu = options.backgroundAdapter ?? null;
			this.createBackgroundGpuOnDemand = false;
		} else {
			this.createBackgroundGpuOnDemand = true;
		}
		// Defer WebGL2 and WebGPU context creation until a frame actually needs GPU shaders.
		this.sharedGpu = null;
		if (withTransitionBranches) {
			this.transitionLeftCanvas = acquireCanvas(1, 1);
			this.transitionRightCanvas = acquireCanvas(1, 1);
			this.transitionOutputCanvas = acquireCanvas(1, 1);
			this.transitionOutputContext = this.transitionOutputCanvas.getContext('2d');
			this.transitionLeftStack = new CanvasStackCompositor(
				this.transitionLeftCanvas,
				false,
				options
			);
			this.transitionRightStack = new CanvasStackCompositor(
				this.transitionRightCanvas,
				false,
				options
			);
		} else {
			this.transitionLeftCanvas = null;
			this.transitionRightCanvas = null;
			this.transitionOutputCanvas = null;
			this.transitionOutputContext = null;
			this.transitionLeftStack = null;
			this.transitionRightStack = null;
		}
	}

	private ensureSharedGpu(): {
		compositor: import('../effects/gpu/compositor').GpuCompositor;
		canvas: StackCanvas;
	} | null {
		if (this.disposed) return null;
		if (!this.sharedGpuRequested) {
			this.sharedGpuRequested = true;
			this.sharedGpu = acquireSharedGpuCompositor();
		} else if (this.sharedGpu) {
			this.sharedGpu = liveSharedGpuCompositor(this.sharedGpu);
		}
		return this.sharedGpu;
	}

	/** Swap the output canvas/context (e.g. to rotate across a multi-buffered GPU ring). */
	setTargetCanvas(canvas: StackCanvas, context: StackContext): void {
		this.canvas = canvas;
		this.context = context;
		this.context.imageSmoothingEnabled = true;
		this.context.imageSmoothingQuality = 'high';
	}

	private async initializeTransitionPipeline(): Promise<void> {
		if (sharedTransitionGpu) {
			if (!this.disposed) this.transitionPipeline = sharedTransitionGpu.pipeline;
			return;
		}
		const shared = await acquireSharedTransitionGpu();
		if (shared && !this.disposed) {
			this.transitionPipeline = shared.pipeline;
		}
	}

	private resize(width: number, height: number): void {
		this.width = Math.max(1, Math.round(width));
		this.height = Math.max(1, Math.round(height));
		if (this.canvas.width !== this.width) this.canvas.width = this.width;
		if (this.canvas.height !== this.height) this.canvas.height = this.height;
		if (this.transitionOutputCanvas && this.transitionOutputContext) {
			const nextOut = ensureCanvasSize(
				this.transitionOutputCanvas,
				this.transitionOutputContext,
				this.width,
				this.height
			);
			this.transitionOutputCanvas = nextOut.canvas;
			this.transitionOutputContext = nextOut.context;
		}
		this.context.imageSmoothingEnabled = true;
		this.context.imageSmoothingQuality = 'high';
		this.context.globalAlpha = 1;
		this.context.globalCompositeOperation = 'source-over';
		this.context.filter = 'none';
		if (this.sharedGpu) this.sharedGpu = liveSharedGpuCompositor(this.sharedGpu);
	}

	beginFrame(
		width: number,
		height: number,
		backgroundColor: string | null,
		skipClear = false
	): void {
		this.resize(width, height);
		if (!skipClear) {
			this.context.clearRect(0, 0, this.width, this.height);
			if (backgroundColor !== null) {
				this.context.fillStyle = backgroundColor;
				this.context.fillRect(0, 0, this.width, this.height);
			}
		}
		this.lastFrameBackground = backgroundColor;
		this.hasPaintedLayers = false;
		this.lastFailure = null;
		this.exactRenderFailure = null;
	}

	private beginFromBackdrop(backdrop: StackCanvas, width: number, height: number): void {
		this.resize(width, height);
		this.context.globalCompositeOperation = 'copy';
		this.context.drawImage(backdrop, 0, 0, this.width, this.height);
		this.context.globalCompositeOperation = 'source-over';
		this.hasPaintedLayers = true;
		this.lastFailure = null;
		this.exactRenderFailure = null;
	}

	private recordExactRenderFailure(reason: string): void {
		this.exactRenderFailure ??= reason;
		this.lastFailure ??= reason;
	}

	private gpuEffects(effects: TimelineItem['effects']): GpuRenderEffect[] {
		return (effects ?? []).flatMap((effect) =>
			effect.type === 'gpu' && effect.enabled
				? [
						{
							effectId: effect.effectId,
							params: {
								...getGpuEffectDefaultParams(effect.effectId),
								...effect.params
							}
						}
					]
				: []
		);
	}

	/** The picture of a background item. Valid until the next one is painted. */
	paintBackground(item: TimelineItem, time: number): StackLayerSource | null {
		if (item.type !== 'background' || !item.background) return null;
		const bg = clampBackground(item.background);
		const transform = item.transform ?? {};
		const width = Math.max(1, Math.round(transform.width ?? this.width));
		const height = Math.max(1, Math.round(transform.height ?? this.height));
		const key = `${JSON.stringify(bg)}_${width}x${height}_${bg.kind === 'shader' ? shaderTime(bg, time) : 0}`;
		if (
			this.lastBackgroundKey === key &&
			this.lastBackgroundW === width &&
			this.lastBackgroundH === height
		) {
			return { source: this.backgroundCanvas, width, height };
		}
		this.lastBackgroundKey = null;
		const next = ensureCanvasSize(this.backgroundCanvas, this.backgroundContext, width, height);
		this.backgroundCanvas = next.canvas;
		this.backgroundContext = next.context;
		this.backgroundContext.clearRect(0, 0, width, height);
		if (bg.kind === 'shader') {
			try {
				this.shaderRenderer ??= new ShaderBackgroundRenderer();
				this.backgroundContext.drawImage(this.shaderRenderer.render(bg, width, height, time), 0, 0);
				this.lastBackgroundKey = key;
				this.lastBackgroundW = width;
				this.lastBackgroundH = height;
			} catch (error) {
				this.recordExactRenderFailure(
					error instanceof Error ? error.message : 'Shader rendering failed.'
				);
				this.shaderRenderer?.dispose();
				this.shaderRenderer = null;
			}
			return { source: this.backgroundCanvas, width, height };
		}
		if (
			!this.backgroundGpu &&
			this.createBackgroundGpuOnDemand &&
			width * height >= GPU_BACKGROUND_PIXEL_THRESHOLD
		) {
			this.backgroundGpu = createBackgroundGpuRenderer();
		}
		if (this.backgroundGpu && width * height >= GPU_BACKGROUND_PIXEL_THRESHOLD) {
			const ok = this.backgroundGpu.render(bg, width, height);
			if (ok) {
				this.backgroundContext.drawImage(this.backgroundGpu.canvas, 0, 0);
			} else {
				renderBackgroundCpu(this.backgroundContext, bg, width, height);
				return { source: this.backgroundCanvas, width, height };
			}
		} else {
			renderBackgroundCpu(this.backgroundContext, bg, width, height);
		}
		this.lastBackgroundKey = key;
		this.lastBackgroundW = width;
		this.lastBackgroundH = height;
		return { source: this.backgroundCanvas, width, height };
	}

	private renderGpuEffects(
		source: StackLayerSource,
		item: TimelineItem,
		time: number
	): RenderedGpuLayer {
		const effects = this.gpuEffects(item.effects);
		if (effects.length === 0) {
			return {
				image: source.source,
				width: source.width,
				height: source.height
			};
		}
		const sharedGpu = this.ensureSharedGpu();
		if (!sharedGpu) {
			if (!effects.every(({ effectId }) => isDefinitionReference(effectId)))
				this.recordExactRenderFailure('WebGL2 is unavailable for enabled GPU effects');
			return {
				image: source.source,
				width: source.width,
				height: source.height
			};
		}
		const transform = item.transform ?? {};
		const geometry = mediaDrawGeometry(item, source.width, source.height, this.width, this.height);
		// Grain, blocks, blurs and the like change with the size they are drawn at. Below half the
		// size single samples would skip pixels, so the canvas does the rest of the shrinking.
		const targetScale = gpuEffectsArePerPixel(effects)
			? Math.min(
					1,
					Math.max(
						0.5,
						(geometry.mediaRect.width * Math.abs(transform.scaleX ?? 1)) /
							Math.max(1, source.width),
						(geometry.mediaRect.height * Math.abs(transform.scaleY ?? 1)) /
							Math.max(1, source.height)
					)
				)
			: 1;
		const renderWidth =
			targetScale < 0.99 ? Math.max(1, Math.round(source.width * targetScale)) : source.width;
		const renderHeight =
			targetScale < 0.99 ? Math.max(1, Math.round(source.height * targetScale)) : source.height;
		const rendered = sharedGpu.compositor.render(
			source.source,
			renderWidth,
			renderHeight,
			effects,
			{
				time,
				progress: clipProgress(item, time * (this.options?.fps ?? 30)),
				referenceSize:
					source.referenceSize ??
					(item.type === 'background' && this.options?.referenceSize
						? {
								width: (source.width * this.options.referenceSize.width) / this.width,
								height: (source.height * this.options.referenceSize.height) / this.height
							}
						: renderWidth !== source.width || renderHeight !== source.height
							? { width: source.width, height: source.height }
							: undefined)
			}
		);
		if (!rendered) {
			this.recordExactRenderFailure(
				sharedGpu.compositor.failureReason() ?? 'An enabled GPU effect could not render'
			);
			return {
				image: source.source,
				width: source.width,
				height: source.height
			};
		}
		return {
			image: sharedGpu.canvas,
			width: renderWidth,
			height: renderHeight
		};
	}

	/** The same pixels after effects that need neither their place nor the time. */
	runEffects(effects: readonly GpuRenderEffect[], pixels: ImageData): Uint8ClampedArray | null {
		const sharedGpu = this.ensureSharedGpu();
		const { width, height } = pixels;
		if (!sharedGpu?.compositor.render(pixels, width, height, effects, { time: 0 })) return null;
		if (!this.effectReadCanvas || !this.effectReadContext) {
			this.effectReadCanvas = new OffscreenCanvas(width, height);
			this.effectReadContext = this.effectReadCanvas.getContext('2d', {
				willReadFrequently: true
			});
		}
		if (!this.effectReadContext) return null;
		if (this.effectReadCanvas.width !== width) this.effectReadCanvas.width = width;
		if (this.effectReadCanvas.height !== height) this.effectReadCanvas.height = height;
		this.effectReadContext.clearRect(0, 0, width, height);
		this.effectReadContext.drawImage(sharedGpu.canvas, 0, 0);
		return this.effectReadContext.getImageData(0, 0, width, height).data;
	}

	/** Apply sequence-owned effects to the fully composited frame. */
	applyOutputEffects(effects: TimelineItem['effects'], time: number): void {
		if (effects?.some((effect) => effect.enabled && effect.type !== 'gpu')) {
			this.recordExactRenderFailure('Sequence output supports GPU effects only');
			return;
		}
		const gpuEffects = this.gpuEffects(effects);
		if (gpuEffects.length === 0) return;
		const sharedGpu = this.ensureSharedGpu();
		if (!sharedGpu) {
			this.recordExactRenderFailure('WebGL2 is unavailable for enabled sequence effects');
			return;
		}
		const rendered = sharedGpu.compositor.render(this.canvas, this.width, this.height, gpuEffects, {
			time,
			referenceSize: this.options?.referenceSize
		});
		if (!rendered) {
			this.recordExactRenderFailure(
				sharedGpu.compositor.failureReason() ?? 'An enabled sequence effect could not render'
			);
			return;
		}
		this.context.globalAlpha = 1;
		this.context.globalCompositeOperation = 'copy';
		this.context.filter = 'none';
		this.context.drawImage(sharedGpu.canvas, 0, 0, this.width, this.height);
		this.context.globalCompositeOperation = 'source-over';
	}

	private drawLayer(
		context: StackContext,
		image: CanvasImageSource,
		source: StackLayerSource,
		item: TimelineItem,
		alpha: number
	): void {
		const geometry = mediaDrawGeometry(item, source.width, source.height, this.width, this.height);
		const pinWidth = Math.max(1, Math.round(geometry.drawWidth));
		const pinHeight = Math.max(1, Math.round(geometry.drawHeight));
		const pin = resolveCornerPinForSize(item.cornerPin, pinWidth, pinHeight);
		if (!pin || !hasCornerPin(pin)) {
			drawTransformedLayer(
				context,
				image,
				source.width,
				source.height,
				item,
				this.width,
				this.height,
				alpha
			);
			return;
		}

		const nextPin = ensureCanvasSize(
			this.cornerPinCanvas,
			this.cornerPinContext,
			pinWidth,
			pinHeight
		);
		this.cornerPinCanvas = nextPin.canvas;
		this.cornerPinContext = nextPin.context;
		this.cornerPinContext.globalAlpha = 1;
		this.cornerPinContext.globalCompositeOperation = 'source-over';
		this.cornerPinContext.filter = 'none';
		this.cornerPinContext.clearRect(0, 0, pinWidth, pinHeight);
		drawMediaIntoLocalCanvas(
			this.cornerPinContext,
			image,
			geometry,
			item.transform?.cornerRadius ?? 0,
			hasCropFeather(geometry.featherPixels)
		);

		const transform = item.transform ?? {};
		context.save();
		context.globalAlpha = Math.min(1, Math.max(0, alpha));
		context.translate(geometry.centerX, geometry.centerY);
		context.rotate(((transform.rotation ?? 0) * Math.PI) / 180);
		context.scale(
			(transform.flipHorizontal === true ? -1 : 1) * (transform.scaleX ?? 1),
			(transform.flipVertical === true ? -1 : 1) * (transform.scaleY ?? 1)
		);
		drawCornerPinImage(
			context,
			this.cornerPinCanvas,
			pinWidth,
			pinHeight,
			-geometry.anchorX,
			-geometry.anchorY,
			pin
		);
		context.restore();
	}

	compositeLayer(
		source: StackLayerSource | null,
		item: TimelineItem,
		alpha: number,
		time: number,
		masks: readonly TimelineItem[] = [],
		replaceBackdrop = false
	): void {
		const bgSource = this.paintBackground(item, time);
		const effectiveSource = bgSource ?? source;
		if (!effectiveSource) return;
		this.hasPaintedLayers = true;
		const processed = this.renderGpuEffects(effectiveSource, item, time);
		const drawSource: StackLayerSource =
			processed.width === effectiveSource.width && processed.height === effectiveSource.height
				? effectiveSource
				: {
						...effectiveSource,
						width: processed.width,
						height: processed.height
					};
		const blendMode = item.blendMode ?? 'normal';
		const needsLayerCanvas =
			!!item.clipShadow ||
			masks.length > 0 ||
			isNonNormalBlend(blendMode) ||
			hasCornerPin(item.cornerPin);
		if (!needsLayerCanvas) {
			if (replaceBackdrop) this.context.globalCompositeOperation = 'copy';
			drawTransformedLayer(
				this.context,
				processed.image,
				drawSource.width,
				drawSource.height,
				item,
				this.width,
				this.height,
				alpha
			);
			if (replaceBackdrop) this.context.globalCompositeOperation = 'source-over';
			return;
		}

		const nextLayer = ensureCanvasSize(
			this.layerCanvas,
			this.layerContext,
			this.width,
			this.height
		);
		this.layerCanvas = nextLayer.canvas;
		this.layerContext = nextLayer.context;
		this.layerContext.globalAlpha = 1;
		this.layerContext.globalCompositeOperation = 'source-over';
		this.layerContext.filter = 'none';
		this.layerContext.clearRect(0, 0, this.width, this.height);
		this.drawLayer(this.layerContext, processed.image, drawSource, item, alpha);
		this.maskRasterizer.apply(this.layerContext, masks, this.width, this.height);

		if (item.clipShadow) {
			// Use the isolated, clipped layer as the alpha mask, including corner pins.
			const ctx = this.layerContext,
				shadow = item.clipShadow;
			const copy = acquireCanvas(this.width, this.height);
			const copyContext = copy.getContext('2d');
			if (copyContext) {
				copyContext.clearRect(0, 0, this.width, this.height);
				copyContext.drawImage(this.layerCanvas, 0, 0);
				ctx.save();
				ctx.clearRect(0, 0, this.width, this.height);
				ctx.shadowColor = shadow.color;
				ctx.shadowBlur = shadow.blur;
				ctx.shadowOffsetX = shadow.offsetX;
				ctx.shadowOffsetY = shadow.offsetY;
				ctx.drawImage(copy, 0, 0);
				ctx.restore();
			}
			releaseCanvas(copy);
		}
		if (!isNonNormalBlend(blendMode)) {
			this.context.globalAlpha = 1;
			this.context.globalCompositeOperation = 'source-over';
			this.context.filter = 'none';
			this.context.drawImage(this.layerCanvas, 0, 0, this.width, this.height);
			return;
		}

		const sharedGpu = this.ensureSharedGpu();
		if (
			sharedGpu?.compositor.render(this.layerCanvas, this.width, this.height, [], {
				time,
				blendMode,
				backdrop: this.canvas,
				dissolveAlpha: alpha
			})
		) {
			this.context.globalAlpha = 1;
			this.context.globalCompositeOperation = 'copy';
			this.context.filter = 'none';
			this.context.drawImage(sharedGpu.canvas, 0, 0);
			this.context.globalCompositeOperation = 'source-over';
			return;
		}

		this.lastFailure = sharedGpu?.compositor.failureReason() ?? 'WebGL2 unavailable';
		const basePixels = this.context.getImageData(0, 0, this.width, this.height);
		const layerPixels = this.layerContext.getImageData(0, 0, this.width, this.height);
		this.context.putImageData(blendImageData(basePixels, layerPixels, blendMode, alpha), 0, 0);
	}

	/** Pre-compile transition shaders before the playhead reaches a transition window. */
	warmTransition(presentation: string): void {
		if (this.disposed) return;
		const entry = transitionRegistry.getRenderer(presentation);
		if (entry?.gpuTransitionId === 'bokehBlur') {
			this.ensureSharedGpu()?.compositor.warmBokehTransition();
		}
	}

	/** Transition two complete scene branches, then keep painting higher tracks. */
	compositeTransition(
		outgoing: StackTransitionParticipant,
		incoming: StackTransitionParticipant,
		transition: TimelineTransition,
		progress: number,
		time: number
	): boolean {
		const leftStack = this.transitionLeftStack;
		const rightStack = this.transitionRightStack;
		const leftCanvas = this.transitionLeftCanvas;
		const rightCanvas = this.transitionRightCanvas;
		const outputCanvas = this.transitionOutputCanvas;
		const outputContext = this.transitionOutputContext;
		if (
			!leftStack ||
			!rightStack ||
			!leftCanvas ||
			!rightCanvas ||
			!outputCanvas ||
			!outputContext
		) {
			this.recordExactRenderFailure('Transition branches unavailable');
			return false;
		}
		const presentation = transitionPresentation(transition);
		const rendererEntry = transitionRegistry.getRenderer(presentation);
		const renderer = rendererEntry?.renderCanvas;
		if (!renderer) {
			this.recordExactRenderFailure(`Transition renderer unavailable: ${presentation}`);
			return false;
		}

		const isBokehBlur = rendererEntry.gpuTransitionId === 'bokehBlur';
		const clampedProgress = Math.max(0, Math.min(1, progress));
		const needsLeft = !isBokehBlur || clampedProgress < 0.54;
		const needsRight = !isBokehBlur || clampedProgress > 0.46;

		if (needsLeft) {
			if (this.hasPaintedLayers) {
				leftStack.beginFromBackdrop(this.canvas, this.width, this.height);
			} else {
				leftStack.beginFrame(this.width, this.height, this.lastFrameBackground);
			}
			leftStack.compositeLayer(
				outgoing.source,
				outgoing.item,
				outgoing.alpha,
				time,
				outgoing.masks
			);
		}
		if (needsRight) {
			if (this.hasPaintedLayers) {
				rightStack.beginFromBackdrop(this.canvas, this.width, this.height);
			} else {
				rightStack.beginFrame(this.width, this.height, this.lastFrameBackground);
			}
			rightStack.compositeLayer(
				incoming.source,
				incoming.item,
				incoming.alpha,
				time,
				incoming.masks
			);
		}

		let renderedByWebgl = false;
		const bokehGpu =
			isBokehBlur && (rendererEntry.usesGpu?.(transition.properties) ?? true)
				? this.ensureSharedGpu()
				: null;
		if (bokehGpu) {
			const radiusProp = numericProperty(transition.properties, 'radius', 7);
			const brightnessProp = numericProperty(transition.properties, 'brightness', 0.06);
			renderedByWebgl = bokehGpu.compositor.renderBokehBlurTransition(
				needsLeft ? leftCanvas : null,
				needsRight ? rightCanvas : null,
				this.width,
				this.height,
				clampedProgress,
				radiusProp / 100,
				brightnessProp
			);
		}
		if (renderedByWebgl && bokehGpu) {
			this.context.globalAlpha = 1;
			this.context.globalCompositeOperation = 'copy';
			this.context.filter = 'none';
			this.context.drawImage(bokehGpu.canvas, 0, 0, this.width, this.height);
			this.context.globalCompositeOperation = 'source-over';
		} else {
			if (isBokehBlur && !needsLeft) {
				if (this.hasPaintedLayers)
					leftStack.beginFromBackdrop(this.canvas, this.width, this.height);
				else leftStack.beginFrame(this.width, this.height, this.lastFrameBackground);
				leftStack.compositeLayer(
					outgoing.source,
					outgoing.item,
					outgoing.alpha,
					time,
					outgoing.masks
				);
			}
			if (isBokehBlur && !needsRight) {
				if (this.hasPaintedLayers)
					rightStack.beginFromBackdrop(this.canvas, this.width, this.height);
				else rightStack.beginFrame(this.width, this.height, this.lastFrameBackground);
				rightStack.compositeLayer(
					incoming.source,
					incoming.item,
					incoming.alpha,
					time,
					incoming.masks
				);
			}
			// Plain fade is faster on Canvas2D than initializing WebGPU + uploading two full textures.
			const useWebgpu =
				presentation !== 'fade' &&
				!isBokehBlur &&
				Boolean(rendererEntry.gpuTransitionId) &&
				(rendererEntry.usesGpu?.(transition.properties) ?? true);
			if (useWebgpu && !this.transitionPipelineRequested) {
				this.transitionPipelineRequested = true;
				void this.initializeTransitionPipeline();
			}
			const pipeline = useWebgpu
				? (this.transitionPipeline ?? sharedTransitionGpu?.pipeline ?? null)
				: null;
			if (pipeline && this.transitionPipeline !== pipeline) this.transitionPipeline = pipeline;
			const gpuOutput =
				pipeline &&
				rendererEntry.gpuTransitionId &&
				typeof OffscreenCanvas === 'function' &&
				leftCanvas instanceof OffscreenCanvas &&
				rightCanvas instanceof OffscreenCanvas
					? pipeline.render(
							rendererEntry.gpuTransitionId,
							leftCanvas,
							rightCanvas,
							progress,
							this.width,
							this.height,
							transition.direction,
							transition.properties
						)
					: null;
			if (gpuOutput) {
				// Blit WebGPU output directly onto the destination stack canvas without an extra copy.
				this.context.globalAlpha = 1;
				this.context.globalCompositeOperation = 'copy';
				this.context.filter = 'none';
				this.context.drawImage(gpuOutput, 0, 0, this.width, this.height);
				this.context.globalCompositeOperation = 'source-over';
			} else {
				const nextOut = ensureCanvasSize(outputCanvas, outputContext, this.width, this.height);
				this.transitionOutputCanvas = nextOut.canvas;
				this.transitionOutputContext = nextOut.context;
				const outCtx = this.transitionOutputContext;
				const outCanvas = this.transitionOutputCanvas;
				outCtx.globalAlpha = 1;
				outCtx.globalCompositeOperation = 'source-over';
				outCtx.filter = 'none';
				outCtx.clearRect(0, 0, this.width, this.height);
				if (
					outCtx instanceof OffscreenCanvasRenderingContext2D &&
					leftCanvas instanceof OffscreenCanvas &&
					rightCanvas instanceof OffscreenCanvas
				) {
					renderer(
						outCtx,
						leftCanvas,
						rightCanvas,
						progress,
						transition.direction,
						{ width: this.width, height: this.height },
						transition.properties,
						this.options?.referenceSize
					);
				}
				this.context.globalAlpha = 1;
				this.context.globalCompositeOperation = 'copy';
				this.context.filter = 'none';
				this.context.drawImage(outCanvas, 0, 0, this.width, this.height);
				this.context.globalCompositeOperation = 'source-over';
			}
		}
		this.hasPaintedLayers = true;
		const branchExactFailure =
			leftStack.exactRenderFailureReason() ?? rightStack.exactRenderFailureReason();
		if (branchExactFailure) this.recordExactRenderFailure(branchExactFailure);
		this.lastFailure ??= leftStack.failureReason() ?? rightStack.failureReason();
		return true;
	}

	failureReason(): string | null {
		return this.lastFailure;
	}

	exactRenderFailureReason(): string | null {
		return this.exactRenderFailure;
	}

	assertExactRender(): void {
		if (!this.exactRenderFailure) return;
		throw new Error(`Video frame could not render exactly: ${this.exactRenderFailure}`);
	}

	diagnostics(): CanvasStackDiagnostics {
		return {
			webgl2Ready: this.ensureSharedGpu() !== null,
			webgpuTransitionsReady: this.transitionPipeline !== null
		};
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		if (this.sharedGpu) {
			releaseSharedGpuCompositor();
			this.sharedGpu = null;
		}
		this.transitionLeftStack?.dispose();
		this.transitionRightStack?.dispose();
		// Keep the shared WebGPU transition pipeline warm across transitions and sessions.
		this.transitionPipeline = null;
		releaseCanvas(this.layerCanvas);
		releaseCanvas(this.cornerPinCanvas);
		releaseCanvas(this.backgroundCanvas);
		this.shaderRenderer?.dispose();
		this.shaderRenderer = null;
		if (this.backgroundGpu) {
			this.backgroundGpu.dispose();
			this.backgroundGpu = null;
		}
		if (this.transitionLeftCanvas) releaseCanvas(this.transitionLeftCanvas);
		if (this.transitionRightCanvas) releaseCanvas(this.transitionRightCanvas);
		if (this.transitionOutputCanvas) releaseCanvas(this.transitionOutputCanvas);
		if (this.effectReadCanvas) {
			this.effectReadCanvas.width = 0;
			this.effectReadCanvas.height = 0;
			this.effectReadCanvas = null;
			this.effectReadContext = null;
		}
	}
}
