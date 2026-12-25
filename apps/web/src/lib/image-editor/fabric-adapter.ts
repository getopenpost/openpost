import { ImageEditorAnimationError } from './animation-error';
import { abortable } from '#lib/abortable.ts';
import { renderCurvedText } from './curved-text';
import { imageEditorMediaCache } from './media-cache';
import {
	ImageEditorRasterCache,
	animationEqual,
	buildAlphaStrokeCacheKey,
	buildEraseMaskCacheKey,
	buildGradientBackgroundCacheKey,
	buildInnerShadowCacheKey,
	buildPaintCacheKey,
	buildVectorStrokeCacheKey,
	cropEqual,
	imageAdjustmentsEqual,
	layerAlphaHitChanged,
	layerDecorationNeedsRebuild,
	layersRenderEqual,
	lensEffectEqual,
	pageBackgroundEqual,
	paintEqual,
	textCurveEqual,
	type RasterCacheStats,
	type RasterTransformKeyInput
} from './render-cache';
import { imageEditorTextFontFamily, loadImageEditorTextFont } from './fonts';
import { renderImageEditorLensEffect } from './lens-effects';
import { readImageEditorGif } from './gif-client';
import type { ImageEditorGifInfo } from './gif-source';
import { imageEditorAnimationFrame, IMAGE_EDITOR_ANIMATION_LIMITS } from './animation';
import { hasEditorColorGrade } from '#lib/editor-color-grade/model.ts';
import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
import type {
	ImageEditorDocument,
	ImageEditorGradientValue,
	ImageEditorImageAdjustments,
	ImageEditorLayer,
	ImageEditorPage,
	ImageEditorTool,
	ImageEditorTextValue
} from './types';
import { textGraphemeOffset, textGraphemes, type ImageEditorTextEdit } from './text-runs';
import {
	defaultImageAdjustments,
	isEmptyImageEditorPaintLayer,
	imageEditorPageBackground,
	imageEditorLayerRenderOrder
} from './document';
import { imageEditorPageDimensions } from './page-dimensions';
import { createTextCurvePath, shadowColor, shadowOffset, textCurveStartOffset } from './effects';
import {
	createImageEditorCanvasGradient,
	gradientColorAt,
	paintImageEditorCanvasGradient
} from './gradient';
import { ImageGradeRenderer, type ImageGradeBackend } from '#lib/editor-color-grade/image-grade.ts';
import { IMAGE_COLOR_GRADE_VERSION } from '#lib/editor-color-grade/model.ts';
import { createGpuCompositor } from '#lib/video-editor/effects/gpu/compositor.ts';
import {
	boundsIntersect,
	colorsWithinTolerance,
	isPixelTool,
	pixelMaskToSpans,
	type SelectionBounds,
	type SelectionPoint
} from './selection';
import { imageEditorTransformFromCenterDecomposition } from './collective-transform';
import type { TPointerEvent } from 'fabric';

type FabricModule = typeof import('fabric');
type FabricCanvas = InstanceType<FabricModule['Canvas']>;
type FabricStaticCanvas = InstanceType<FabricModule['StaticCanvas']>;

/**
 * Fabric picks image layers per pixel, so a click on a transparent pixel of the selected logo
 * would grab the photo underneath. Inside its own box the selected layer wins unless a layer
 * stacked above it is hit, or shift asks for a multi-selection. Shift-click must also group while
 * `selection` stays false, because this editor draws its own marquee.
 */
function selectionAwareCanvas(fabric: FabricModule) {
	return class OpenPostSelectionCanvas extends fabric.Canvas {
		override findTarget(event: TPointerEvent): ReturnType<FabricCanvas['findTarget']> {
			const info = super.findTarget(event);
			const active = this.getActiveObject();
			if (!active || info.target === active || !active.evented || !active.selectable) return info;
			if (event.shiftKey || this.getActiveObjects().length > 1) return info;
			if (info.target?.isInFrontOf(active)) return info;
			if (!active.containsPoint(this.getScenePoint(event))) return info;
			return { ...info, target: active };
		}

		protected override handleMultiSelection(
			event: TPointerEvent,
			target?: InstanceType<FabricModule['FabricObject']>
		): boolean {
			const selection = this.selection;
			this.selection = true;
			try {
				return super.handleMultiSelection(event, target);
			} finally {
				this.selection = selection;
			}
		}
	};
}
type FabricObject = InstanceType<FabricModule['FabricObject']> & {
	__imageEditorLayerID?: string;
	__imageEditorDecorationKind?: 'stroke' | 'inner_shadow';
	__imageEditorObjectURL?: string;
	__imageEditorSourceWidth?: number;
	__imageEditorSourceHeight?: number;
	__imageEditorGradeApplied?: boolean;
	__imageEditorAnimationSourceIndex?: number;
	snapAngle?: number;
	snapThreshold?: number;
	__corner?: string;
};
type FabricImageObject = InstanceType<FabricModule['FabricImage']> &
	FabricObject & {
		__imageEditorGradeApplied?: boolean;
		__imageEditorGradeSource?: ReturnType<FabricImageObject['getElement']>;
		__imageEditorGradeKey?: string;
		__imageEditorFilterKey?: string;
		__imageEditorGradeGeometry?: ImageEditorImageGeometry;
		__imageEditorGradeCanvas?: HTMLCanvasElement;
		__imageEditorGradeBackend?: ImageGradeBackend;
		__imageEditorRenderWidth?: number;
		__imageEditorRenderHeight?: number;
	};

interface FabricObjectCollection extends FabricObject {
	getObjects(): InstanceType<FabricModule['FabricObject']>[];
}

interface EditableFabricText extends FabricObject {
	text: string;
	hiddenTextarea?: HTMLTextAreaElement | null;
	selectionStart: number;
	selectionEnd: number;
	styles: Record<number, Record<number, Record<string, string | number | boolean>>>;
	get2DCursorLocation(
		index: number,
		skipWrapping?: boolean
	): { lineIndex: number; charIndex: number };
	initDimensions(): void;
	enterEditing(): void;
	setSelectionStart(index: number): void;
	setSelectionEnd(index: number): void;
	getSelectionStartFromPointer(event: Event): number;
	selectAll?(): void;
	isEditing?: boolean;
}

interface PointerModifiers {
	altKey: boolean;
	ctrlKey: boolean;
	metaKey: boolean;
	shiftKey: boolean;
	button: number;
}

function isFabricObjectCollection(object: FabricObject): object is FabricObjectCollection {
	return 'getObjects' in object;
}

function isEditableFabricText(object: FabricObject): object is EditableFabricText {
	return 'enterEditing' in object && 'initDimensions' in object && 'text' in object;
}

function pointerModifiers(event: Event | undefined): PointerModifiers {
	const button = event && 'button' in event ? Number(event.button) : -1;
	return {
		altKey: Boolean(event && 'altKey' in event && event.altKey),
		ctrlKey: Boolean(event && 'ctrlKey' in event && event.ctrlKey),
		metaKey: Boolean(event && 'metaKey' in event && event.metaKey),
		shiftKey: Boolean(event && 'shiftKey' in event && event.shiftKey),
		button: Number.isInteger(button) ? button : -1
	};
}

function imageEditorFabricObjects(
	objects: InstanceType<FabricModule['FabricObject']>[]
): FabricObject[] {
	// SAFETY: ImageEditor metadata is optional and is attached only to objects owned by this adapter.
	return objects as FabricObject[];
}
function setFabricRenderer(
	object: FabricObject,
	render: (context: CanvasRenderingContext2D) => void
): void {
	Object.assign(object, { _render: render });
}

export interface ImageEditorImageGeometry {
	left: number;
	top: number;
	cropX: number;
	cropY: number;
	width: number;
	height: number;
	scaleX: number;
	scaleY: number;
}

export interface ImageEditorPixelGrid {
	data: Uint8ClampedArray;
	width: number;
	height: number;
	centerPixel: Uint8ClampedArray;
}

interface FabricAdapterOptions extends FabricCallbacks {
	signal?: AbortSignal;
	canvas: HTMLCanvasElement;
	document: ImageEditorDocument;
	page: ImageEditorPage;
	readOnly: boolean;
	staticCanvas?: boolean;
	renderScale?: number;
	disableRasterCache?: boolean;
	rasterCacheMaxPixels?: number;
	rasterCacheMaxEntries?: number;
	selectionColor?: string;
	handleColor?: string;
}

interface FabricCallbacks {
	onSelection?(ids: string[]): void;
	onTransform?(id: string, updates: Partial<ImageEditorLayer['transform']>): void;
	onAltDuplicate?(entries: Array<{ id: string; transform: ImageEditorLayer['transform'] }>): void;
	onTextChange?(id: string, text: string, edit?: ImageEditorTextEdit): ImageEditorTextValue | void;
	onTextSelectionChange?(id: string, start: number, end: number): void;
	onTextEditingChange?(editing: boolean): void;
	onImageDimensions?(id: string, width: number, height: number): void;
	onMissingMedia?(mediaID: string, layerID?: string): void;
	/** The image layer whose picture is being fetched, or null once the page is drawn. */
	onImageLoading?(layerID: string | null): void;
	onRenderError?(layerID: string): void;
	onRender?(canvas: HTMLCanvasElement, pageID: string): void;
}

const SNAP_SCREEN_PX = 10;
const ROTATION_SNAP_ANGLE = 15;
const MAX_INTERACTIVE_DIAMOND_BITMAP_DIMENSION = 1024;
const MAX_INTERACTIVE_GRADE_DIMENSION = 1024;
const MAX_CACHED_DECORATION_PIXELS = 4_194_304;
const MAX_CACHED_PAINT_PIXELS = 16_777_216;

export interface FabricAdapterPerformanceCounters {
	renders: number;
	objectRebuilds: number;
	objectUpdates: number;
	decorationRebuilds: number;
	orderSyncs: number;
}

export interface ImageEditorSnapBounds {
	left: number;
	top: number;
	width: number;
	height: number;
}

export interface ImageEditorResizeSnap {
	bounds: ImageEditorSnapBounds;
	guideX: number | null;
	guideY: number | null;
}

export interface ImageEditorPointSnap {
	point: SelectionPoint;
	guideX: number | null;
	guideY: number | null;
}

interface ImageEditorAlphaHitMask {
	width: number;
	height: number;
	alpha: Uint8Array;
}

interface ImageGradeRenderPlan {
	width: number;
	height: number;
	sourceBounds?: SelectionBounds;
	geometry?: ImageEditorImageGeometry;
}

const MAXIMUM_ALPHA_HIT_MASK_PIXELS = 1_048_576;

export function imageEditorScreenZoom(
	canvasZoom: number,
	renderedWidth: number,
	logicalWidth: number
): number {
	const internalZoom = Number.isFinite(canvasZoom) ? Math.max(0.01, canvasZoom) : 1;
	if (!Number.isFinite(renderedWidth) || renderedWidth <= 0) return internalZoom;
	if (!Number.isFinite(logicalWidth) || logicalWidth <= 0) return internalZoom;
	return Math.max(0.01, internalZoom * (renderedWidth / logicalWidth));
}

export function imageEditorPixelGrid(
	image: Pick<ImageData, 'data' | 'width' | 'height'>,
	point: SelectionPoint,
	radius = 4
): ImageEditorPixelGrid {
	const safeRadius = Math.max(1, Math.min(16, Math.floor(radius)));
	const size = safeRadius * 2 + 1;
	const data = new Uint8ClampedArray(size * size * 4);
	const centerX = Math.floor(point.x);
	const centerY = Math.floor(point.y);
	for (let outputY = 0; outputY < size; outputY++) {
		const sourceY = centerY + outputY - safeRadius;
		if (sourceY < 0 || sourceY >= image.height) continue;
		for (let outputX = 0; outputX < size; outputX++) {
			const sourceX = centerX + outputX - safeRadius;
			if (sourceX < 0 || sourceX >= image.width) continue;
			const sourceOffset = (sourceY * image.width + sourceX) * 4;
			const outputOffset = (outputY * size + outputX) * 4;
			data.set(image.data.subarray(sourceOffset, sourceOffset + 4), outputOffset);
		}
	}
	const centerOffset = (safeRadius * size + safeRadius) * 4;
	return {
		data,
		width: size,
		height: size,
		centerPixel: data.slice(centerOffset, centerOffset + 4)
	};
}

function nearestSnap(
	value: number,
	candidates: readonly number[],
	threshold: number
): number | null {
	let nearest: number | null = null;
	let distance = threshold + Number.EPSILON;
	for (const candidate of candidates) {
		const nextDistance = Math.abs(candidate - value);
		if (nextDistance > threshold || nextDistance >= distance) continue;
		nearest = candidate;
		distance = nextDistance;
	}
	return nearest;
}

export function snapImageEditorPoint(
	point: SelectionPoint,
	candidatesX: readonly number[],
	candidatesY: readonly number[],
	threshold: number,
	axes: 'both' | 'x' | 'y' = 'both'
): ImageEditorPointSnap {
	const guideX = axes === 'y' ? null : nearestSnap(point.x, candidatesX, threshold);
	const guideY = axes === 'x' ? null : nearestSnap(point.y, candidatesY, threshold);
	return {
		point: {
			...point,
			x: guideX ?? point.x,
			y: guideY ?? point.y
		},
		guideX,
		guideY
	};
}

export function snapImageEditorResize(
	bounds: ImageEditorSnapBounds,
	corner: string,
	candidatesX: readonly number[],
	candidatesY: readonly number[],
	threshold: number
): ImageEditorResizeSnap {
	const next = { ...bounds };
	const right = bounds.left + bounds.width;
	const bottom = bounds.top + bounds.height;
	const horizontalEdge = corner.includes('l') ? 'left' : corner.includes('r') ? 'right' : '';
	const verticalEdge = corner.includes('t') ? 'top' : corner.includes('b') ? 'bottom' : '';
	const horizontalValue = horizontalEdge === 'left' ? bounds.left : right;
	const verticalValue = verticalEdge === 'top' ? bounds.top : bottom;
	const guideX = horizontalEdge ? nearestSnap(horizontalValue, candidatesX, threshold) : null;
	const guideY = verticalEdge ? nearestSnap(verticalValue, candidatesY, threshold) : null;
	const preserveAspect = Boolean(horizontalEdge && verticalEdge);

	if (preserveAspect && guideX !== null && guideY !== null) {
		if (Math.abs(guideX - horizontalValue) <= Math.abs(guideY - verticalValue)) {
			return snapImageEditorResize(bounds, corner, [guideX], [], threshold);
		}
		return snapImageEditorResize(bounds, corner, [], [guideY], threshold);
	}

	if (guideX !== null) {
		const width = horizontalEdge === 'left' ? right - guideX : guideX - bounds.left;
		if (width >= 1) {
			next.width = width;
			if (horizontalEdge === 'left') next.left = guideX;
			if (preserveAspect) {
				next.height = bounds.height * (width / Math.max(1, bounds.width));
				if (verticalEdge === 'top') next.top = bottom - next.height;
			}
		}
	}

	if (guideY !== null) {
		const height = verticalEdge === 'top' ? bottom - guideY : guideY - bounds.top;
		if (height >= 1) {
			next.height = height;
			if (verticalEdge === 'top') next.top = guideY;
			if (preserveAspect) {
				next.width = bounds.width * (height / Math.max(1, bounds.height));
				if (horizontalEdge === 'left') next.left = right - next.width;
			}
		}
	}

	return { bounds: next, guideX, guideY };
}

function applyImageEditorRotationConstraint(
	target: { snapAngle?: number; snapThreshold?: number },
	constrain: boolean
): void {
	target.snapAngle = constrain ? ROTATION_SNAP_ANGLE : undefined;
	target.snapThreshold = constrain ? ROTATION_SNAP_ANGLE / 2 : undefined;
}

function layerIsVisibleIn(
	layer: ImageEditorLayer,
	layers: ReadonlyMap<string, ImageEditorLayer>
): boolean {
	let current: ImageEditorLayer | undefined = layer;
	const visited = new Set<string>();
	while (current) {
		if (!current.visible) return false;
		if (!current.parent_id || visited.has(current.parent_id)) break;
		visited.add(current.parent_id);
		current = layers.get(current.parent_id);
	}
	return true;
}

function layerIsLockedIn(
	layer: ImageEditorLayer,
	layers: ReadonlyMap<string, ImageEditorLayer>
): boolean {
	let current: ImageEditorLayer | undefined = layer;
	const visited = new Set<string>();
	while (current) {
		if (current.locked) return true;
		if (!current.parent_id || visited.has(current.parent_id)) break;
		visited.add(current.parent_id);
		current = layers.get(current.parent_id);
	}
	return false;
}

export class OpenPostFabricAdapter {
	private fabric: FabricModule | null = null;
	private canvas: FabricStaticCanvas | null = null;
	private readonly element: HTMLCanvasElement;
	private animationTimeMs = 0;
	private animationFrameOverrides: Readonly<Record<string, number>> = {};
	private gifSources = new Map<string, ImageEditorGifInfo & { pixels: ArrayBuffer[] }>();
	private objectURLs = new Set<string>();
	private readonly objectByLayerID = new Map<string, FabricObject>();
	private decorationsByLayerID = new Map<string, FabricObject[]>();
	private layerSnapshots = new Map<string, ImageEditorLayer>();
	private alphaHitMasks = new Map<string, ImageEditorAlphaHitMask>();
	private desiredSelectionIDs: string[] = [];
	private pendingTextEditingID = '';
	private guideObjects: FabricObject[] = [];
	private guideLineX: FabricObject | null = null;
	private guideLineY: FabricObject | null = null;
	private snapSession: {
		target: FabricObject;
		screenZoom: number;
		candidatesX: number[];
		candidatesY: number[];
	} | null = null;
	private backgroundObject: FabricObject | null = null;
	private backgroundSnapshot: ReturnType<typeof imageEditorPageBackground> | null = null;
	private readonly rasterCache: ImageEditorRasterCache;
	private perfCounters: FabricAdapterPerformanceCounters = {
		renders: 0,
		objectRebuilds: 0,
		objectUpdates: 0,
		decorationRebuilds: 0,
		orderSyncs: 0
	};
	private syncing = false;
	private renderSequence = 0;
	private disposed = false;
	private renderAbort = new AbortController();
	private signal?: AbortSignal;
	private colorGradeComparisonPage = false;
	private colorGradeComparisonLayerIDs = new Set<string>();
	private interactivePreview = false;
	private readonly readyFontFaces = new Set<string>();
	private gradeRenderer: ImageGradeRenderer | null = null;
	private gradeInputCanvas: HTMLCanvasElement | null = null;
	private applyingPageGrade = false;
	private document: ImageEditorDocument;
	private page: ImageEditorPage;
	private layerByID = new Map<string, ImageEditorLayer>();
	private readOnly: boolean;
	private interactionTool: ImageEditorTool = 'select';
	private snappingEnabled = true;
	private snapGuideX: number[] = [];
	private snapGuideY: number[] = [];
	private snapGridSize = 0;
	private readonly staticMode: boolean;
	private readonly renderScale: number;
	private readonly disableRasterCache: boolean;
	private readonly curvedTextVersions = new WeakMap<FabricObject, number>();
	private readonly curvedTextNeedsRefresh = new WeakSet<FabricObject>();
	private readonly selectionColor: string;
	private readonly handleColor: string;
	private readonly callbacks: FabricCallbacks;
	private publishRenderedFrame = (): void => {
		this.perfCounters.renders += 1;
		this.callbacks.onRender?.(this.element, this.page.id);
	};
	private altDuplicatePending = false;
	private altOriginGhost: FabricObject | null = null;
	private altOriginGhostLayerIDs: string[] = [];
	private activeTextInput: {
		target: EditableFabricText;
		textarea: HTMLTextAreaElement;
		beforeInput: (event: Event) => void;
		input: () => void;
		compositionStart: () => void;
		compositionEnd: () => void;
		compositionRange: { start: number; end: number } | null;
		edit?: ImageEditorTextEdit;
	} | null = null;

	constructor({
		document,
		page,
		...options
	}: FabricAdapterOptions &
		(
			| { staticCanvas: true }
			| Required<Pick<FabricCallbacks, 'onSelection' | 'onTransform' | 'onTextChange'>>
		)) {
		this.element = options.canvas;
		this.signal = options.signal;
		this.callbacks = options;
		this.document = document;
		this.page = page;
		this.indexPageLayers();
		this.backgroundSnapshot = imageEditorPageBackground(page);
		this.readOnly = options.readOnly;
		this.staticMode = Boolean(options.staticCanvas);
		this.renderScale = Math.max(0.01, options.renderScale ?? 1);
		this.disableRasterCache = Boolean(options.disableRasterCache);
		this.rasterCache = new ImageEditorRasterCache(
			options.rasterCacheMaxPixels,
			options.rasterCacheMaxEntries
		);
		this.selectionColor = options.selectionColor || '#f97316';
		this.handleColor = options.handleColor || '#ffffff';
	}

	private get pageDimensions(): { width: number; height: number } {
		return imageEditorPageDimensions(this.document, this.page);
	}

	private indexPageLayers(): void {
		this.layerByID = new Map();
		for (const layer of this.page.layers) {
			if (!this.layerByID.has(layer.id)) this.layerByID.set(layer.id, layer);
		}
	}

	async mount(): Promise<void> {
		const fabric = await import('fabric');
		if (this.disposed || this.signal?.aborted) return;
		this.fabric = fabric;
		this.gradeRenderer = new ImageGradeRenderer(createGpuCompositor);
		this.canvas = this.staticMode
			? new this.fabric.StaticCanvas(this.element, {
					width: Math.max(1, Math.round(this.pageDimensions.width * this.renderScale)),
					height: Math.max(1, Math.round(this.pageDimensions.height * this.renderScale)),
					backgroundColor: 'transparent',
					renderOnAddRemove: false,
					enableRetinaScaling: false
				})
			: new (selectionAwareCanvas(this.fabric))(this.element, {
					width: this.pageDimensions.width,
					height: this.pageDimensions.height,
					backgroundColor: 'transparent',
					selection: false,
					preserveObjectStacking: true,
					renderOnAddRemove: false,
					stopContextMenu: false,
					enableRetinaScaling: false
				});
		this.canvas.on('after:render', this.applyPageColorGrade);
		this.canvas.on('after:render', this.publishRenderedFrame);
		if (!this.staticMode) this.bindEvents();
		await this.render(this.document, this.page);
	}

	getPerformanceCounters(): FabricAdapterPerformanceCounters {
		return { ...this.perfCounters };
	}

	resetPerformanceCounters(): void {
		this.perfCounters = {
			renders: 0,
			objectRebuilds: 0,
			objectUpdates: 0,
			decorationRebuilds: 0,
			orderSyncs: 0
		};
	}

	getRasterCacheStats(): RasterCacheStats {
		return this.rasterCache.stats();
	}

	setSignal(signal?: AbortSignal): void {
		this.signal = signal;
	}

	private resetCanvas(canvas: FabricStaticCanvas): void {
		this.interactiveCanvas()?.discardActiveObject();
		for (const object of this.objectByLayerID.values()) this.releaseObjectURL(object);
		canvas.clear();
		this.altOriginGhost = null;
		this.altOriginGhostLayerIDs = [];
		this.revokeObjectURLs();
		this.objectByLayerID.clear();
		this.decorationsByLayerID.clear();
		this.layerSnapshots.clear();
		this.alphaHitMasks.clear();
		this.guideObjects = [];
		this.guideLineX = null;
		this.guideLineY = null;
		this.snapSession = null;
		this.rasterCache.clear();
		this.backgroundObject = null;
		const { width, height } = this.pageDimensions;
		canvas.setDimensions({
			width: Math.max(1, Math.round(width * this.renderScale)),
			height: Math.max(1, Math.round(height * this.renderScale))
		});
		if (this.staticMode) canvas.setZoom(this.renderScale);
	}

	render(document: ImageEditorDocument, page: ImageEditorPage): Promise<void> {
		return this.renderPage(document, page, true);
	}

	async sync(
		document: ImageEditorDocument,
		page: ImageEditorPage,
		animation?: {
			timeMs: number;
			frameOverrides?: Readonly<Record<string, number>>;
		},
		options?: {
			interactivePreview?: boolean;
		}
	): Promise<void> {
		if (animation) {
			this.animationTimeMs = animation.timeMs;
			this.animationFrameOverrides = animation.frameOverrides ?? {};
		}
		const nextInteractivePreview = !this.staticMode && Boolean(options?.interactivePreview);
		const previewChanged = nextInteractivePreview !== this.interactivePreview;
		this.interactivePreview = nextInteractivePreview;
		if (!this.canvas || !this.fabric) return;
		const dimensions = imageEditorPageDimensions(document, page);
		const previous = this.pageDimensions;
		const reset =
			page.id !== this.page.id ||
			dimensions.width !== previous.width ||
			dimensions.height !== previous.height;
		const retainedGIFs = new Set(
			page.layers.flatMap((layer) => (layer.image?.animation ? [layer.image.media_id] : []))
		);
		for (const id of this.gifSources.keys()) if (!retainedGIFs.has(id)) this.gifSources.delete(id);
		await this.renderPage(document, page, reset, previewChanged);
	}

	private async renderPage(
		document: ImageEditorDocument,
		page: ImageEditorPage,
		reset: boolean,
		previewChanged = false
	): Promise<void> {
		if (!this.canvas || !this.fabric) return;
		const sequence = ++this.renderSequence;
		this.renderAbort.abort();
		this.renderAbort = new AbortController();
		this.document = document;
		this.page = page;
		this.indexPageLayers();
		this.syncing = true;
		try {
			if (reset) {
				this.resetCanvas(this.canvas);
			} else {
				const canvas = this.interactiveCanvas();
				const active = canvas?.getActiveObject();
				if (active && isFabricObjectCollection(active) && !active.__imageEditorLayerID)
					canvas?.discardActiveObject();
			}
			const previousLayers = new Map(this.layerSnapshots);
			const hierarchyChanged =
				!reset &&
				(page.layers.some(
					(layer) => layer.type === 'group' && previousLayers.get(layer.id) !== layer
				) ||
					[...previousLayers.values()].some(
						(layer) => layer.type === 'group' && this.layerByID.get(layer.id) !== layer
					));
			const backgroundValue = imageEditorPageBackground(page);
			const backgroundChanged =
				reset || !pageBackgroundEqual(backgroundValue, this.backgroundSnapshot);
			const orderedLayers = imageEditorLayerRenderOrder(page.layers);
			this.snapSession = null;
			await this.preloadPageAssets(orderedLayers, backgroundValue, backgroundChanged);
			if (sequence !== this.renderSequence) return;
			if (backgroundChanged) {
				if (this.backgroundObject) {
					this.canvas.remove(this.backgroundObject);
					this.releaseObjectURL(this.backgroundObject);
					this.backgroundObject = null;
				}
				this.canvas.backgroundColor = 'transparent';
				const backgroundObject = await this.createPageBackgroundObject(page);
				if (sequence !== this.renderSequence) {
					if (backgroundObject) this.releaseObjectURL(backgroundObject);
					return;
				}
				if (backgroundObject) {
					this.backgroundObject = backgroundObject;
					this.canvas.add(backgroundObject);
				}
				this.backgroundSnapshot = backgroundValue;
			}
			for (const [id, object] of this.objectByLayerID) {
				if (this.layerByID.has(id)) continue;
				this.removeLayerObjects(id, object);
				this.objectByLayerID.delete(id);
				this.layerSnapshots.delete(id);
				this.alphaHitMasks.delete(id);
			}
			for (const layer of orderedLayers) {
				const previous = this.layerSnapshots.get(layer.id);
				let object = this.objectByLayerID.get(layer.id);
				const animationChanged = Boolean(
					layer.image?.animation &&
					object?.__imageEditorAnimationSourceIndex !== this.animationSourceIndex(layer)
				);
				const needsPreviewRefresh =
					previewChanged &&
					layer.type === 'image' &&
					Boolean(
						layer.image &&
						!layer.image.lens_effect &&
						(layer.image.color_grade_version === IMAGE_COLOR_GRADE_VERSION ||
							layer.image.adjustments.blur > 0)
					);
				if (
					previous === layer &&
					object &&
					!animationChanged &&
					!needsPreviewRefresh &&
					!this.curvedTextNeedsRefresh.has(object)
				) {
					// Ancestor edits change inherited flags without changing the child artwork.
					if (hierarchyChanged) {
						const interaction = this.layerInteractionOptions(layer);
						object.set(interaction);
						for (const decoration of this.decorationsByLayerID.get(layer.id) ?? []) {
							decoration.set({ visible: interaction.visible });
						}
					}
					continue;
				}
				if (animationChanged || (previous && layerAlphaHitChanged(previous, layer))) {
					this.alphaHitMasks.delete(layer.id);
				}
				if (
					!previous ||
					!object ||
					animationChanged ||
					this.requiresObjectRebuild(previous, layer)
				) {
					if (object) this.removeLayerObjects(layer.id, object);
					if (layer.type === 'image') this.callbacks.onImageLoading?.(layer.id);
					const replacement = await this.createObject(layer);
					if (sequence !== this.renderSequence) {
						if (replacement) this.releaseObjectURL(replacement);
						return;
					}
					if (!replacement) {
						this.objectByLayerID.delete(layer.id);
						this.layerSnapshots.delete(layer.id);
						continue;
					}
					object = replacement;
					this.perfCounters.objectRebuilds += 1;
					this.objectByLayerID.set(layer.id, object);
					this.canvas.add(object);
					this.refreshDecorations(layer, object);
				} else if (
					needsPreviewRefresh ||
					this.curvedTextNeedsRefresh.has(object) ||
					!layersRenderEqual(previous, layer) ||
					layerIsVisibleIn(previous, previousLayers) !== this.layerIsVisible(layer) ||
					layerIsLockedIn(previous, previousLayers) !== this.layerIsLocked(layer)
				) {
					this.perfCounters.objectUpdates += 1;
					this.updateObject(object, layer);
					const curvedRefreshed = await this.refreshCurvedText(object, layer);
					if (sequence !== this.renderSequence) return;
					if (
						curvedRefreshed ||
						needsPreviewRefresh ||
						layerDecorationNeedsRebuild(previous, layer)
					) {
						this.refreshDecorations(layer, object);
					} else {
						this.syncDecorationState(layer, object);
					}
				}
				this.layerSnapshots.set(layer.id, layer);
			}
			if (!reset) this.syncObjectOrder(orderedLayers);
			if (!this.staticMode) this.restoreSelection(this.desiredSelectionIDs);
			this.flushPendingTextEditing();
			if (this.staticMode) this.canvas.renderAll();
			else this.canvas.requestRenderAll();
		} finally {
			if (sequence === this.renderSequence) {
				this.syncing = false;
				this.callbacks.onImageLoading?.(null);
			}
		}
	}

	private async preloadPageAssets(
		orderedLayers: readonly ImageEditorLayer[],
		background: ReturnType<typeof imageEditorPageBackground>,
		backgroundChanged: boolean
	): Promise<void> {
		const signal = this.renderSignal;
		const mediaURLs = new Set<string>();
		const textLayersToWarm: NonNullable<ImageEditorLayer['text']>[] = [];
		const seenFontKeys = new Set<string>();
		if (backgroundChanged && background.type === 'image' && background.image?.media_id) {
			mediaURLs.add(getAuthenticatedMediaURL(`/media/${background.image.media_id}`));
		}
		for (const layer of orderedLayers) {
			const previous = this.layerSnapshots.get(layer.id);
			const object = this.objectByLayerID.get(layer.id);
			const needsCreate = !previous || !object || this.requiresObjectRebuild(previous, layer);
			if (!needsCreate) continue;
			if (layer.type === 'image' && layer.image && !layer.image.animation) {
				mediaURLs.add(getAuthenticatedMediaURL(`/media/${layer.image.media_id}`));
			} else if (layer.type === 'text' && layer.text) {
				const fontKey = `${layer.text.font_asset_id ?? ''}:${layer.text.font_family}:${layer.text.font_weight}:${layer.text.font_style ?? 'normal'}`;
				if (!seenFontKeys.has(fontKey)) {
					seenFontKeys.add(fontKey);
					textLayersToWarm.push(layer.text);
				}
			}
		}
		if (mediaURLs.size === 0 && textLayersToWarm.length === 0) return;
		const tasks: Promise<unknown>[] = [];
		for (const url of mediaURLs) {
			tasks.push(imageEditorMediaCache.load(url, signal).catch(() => undefined));
		}
		for (const text of textLayersToWarm) {
			tasks.push(
				(async () => {
					try {
						await loadImageEditorTextFont(text, undefined, signal);
					} catch {
						// Layer creation handles missing font reporting individually.
					}
					if (!signal.aborted) await this.ensureTextFontReady(text);
				})()
			);
		}
		await Promise.all(tasks);
	}

	async setColorGradeComparisonBefore(options: {
		page: boolean;
		layerIDs: readonly string[];
	}): Promise<void> {
		if (this.staticMode) return;
		const nextLayerIDs = new Set(options.layerIDs);
		const layersUnchanged =
			nextLayerIDs.size === this.colorGradeComparisonLayerIDs.size &&
			[...nextLayerIDs].every((id) => this.colorGradeComparisonLayerIDs.has(id));
		if (options.page === this.colorGradeComparisonPage && layersUnchanged) return;
		this.colorGradeComparisonPage = options.page;
		this.colorGradeComparisonLayerIDs = nextLayerIDs;
		if (layersUnchanged) {
			// Page grading runs after Fabric paints the existing objects. Retain them
			// so comparison never clears the artwork or reloads its media.
			this.canvas?.requestRenderAll();
			return;
		}
		await this.render(this.document, this.page);
	}

	accept(document: ImageEditorDocument, page: ImageEditorPage): void {
		this.document = document;
		this.page = page;
		this.indexPageLayers();
		this.layerSnapshots = new Map(page.layers.map((layer) => [layer.id, layer] as const));
		this.backgroundSnapshot = imageEditorPageBackground(page);
	}

	setReadOnly(readOnly: boolean): void {
		this.readOnly = readOnly;
		this.refreshInteractivity();
	}

	setInteractionTool(tool: ImageEditorTool): void {
		if (this.interactionTool === tool) return;
		this.interactionTool = tool;
		this.refreshInteractivity();
	}

	setSnapping(enabled: boolean): void {
		this.snappingEnabled = enabled;
		if (!enabled) this.clearGuides();
	}

	setPrecisionSnapSources(
		guides: { horizontal: number[]; vertical: number[] } | undefined,
		gridSize: number
	): void {
		this.snapGuideX = [...(guides?.vertical ?? [])];
		this.snapGuideY = [...(guides?.horizontal ?? [])];
		this.snapGridSize = Number.isFinite(gridSize) ? Math.max(0, gridSize) : 0;
		this.snapSession = null;
	}

	snapDocumentPoint(
		point: SelectionPoint,
		options: {
			axes?: 'both' | 'x' | 'y';
			bypass?: boolean;
			excludeLayerIDs?: readonly string[];
			excludeX?: number;
			excludeY?: number;
		} = {}
	): ImageEditorPointSnap {
		if (!this.snappingEnabled || options.bypass || !this.canvas) {
			this.clearGuides();
			return { point, guideX: null, guideY: null };
		}
		this.clearGuides();
		const excluded = new Set(options.excludeLayerIDs ?? []);
		const candidatesX = [0, this.pageDimensions.width / 2, this.pageDimensions.width];
		const candidatesY = [0, this.pageDimensions.height / 2, this.pageDimensions.height];
		this.appendPrecisionCandidates(candidatesX, candidatesY);
		for (const object of imageEditorFabricObjects(this.canvas.getObjects())) {
			if (
				!object.__imageEditorLayerID ||
				excluded.has(object.__imageEditorLayerID) ||
				object.visible === false ||
				this.guideObjects.includes(object)
			)
				continue;
			const left = object.left ?? 0;
			const top = object.top ?? 0;
			const width = object.getScaledWidth();
			const height = object.getScaledHeight();
			candidatesX.push(left, left + width / 2, left + width);
			candidatesY.push(top, top + height / 2, top + height);
		}
		const filteredX =
			options.excludeX === undefined
				? candidatesX
				: candidatesX.filter((candidate) => Math.abs(candidate - options.excludeX!) > 0.001);
		const filteredY =
			options.excludeY === undefined
				? candidatesY
				: candidatesY.filter((candidate) => Math.abs(candidate - options.excludeY!) > 0.001);
		const threshold = SNAP_SCREEN_PX / this.screenZoom();
		const snapped = snapImageEditorPoint(point, filteredX, filteredY, threshold, options.axes);
		this.updateGuides(snapped.guideX, snapped.guideY);
		return snapped;
	}

	clearSnappingGuides(): void {
		this.clearGuides();
	}

	private screenZoom(): number {
		if (!this.canvas) return 1;
		const logicalWidth = this.canvas.getWidth();
		const renderedWidth = this.canvas.getElement().getBoundingClientRect().width;
		return imageEditorScreenZoom(this.canvas.getZoom(), renderedWidth, logicalWidth);
	}

	private appendPrecisionCandidates(candidatesX: number[], candidatesY: number[]): void {
		candidatesX.push(...this.snapGuideX);
		candidatesY.push(...this.snapGuideY);
		if (this.snapGridSize <= 0) return;
		for (let x = this.snapGridSize; x < this.pageDimensions.width; x += this.snapGridSize) {
			candidatesX.push(x);
		}
		for (let y = this.snapGridSize; y < this.pageDimensions.height; y += this.snapGridSize) {
			candidatesY.push(y);
		}
	}

	layerIDsInRectangle(bounds: SelectionBounds): string[] {
		const ids: string[] = [];
		for (const layer of this.selectionRoots()) {
			const object = this.objectByLayerID.get(layer.id);
			if (!object || !boundsIntersect(bounds, this.objectBounds(object))) continue;
			ids.push(layer.id);
		}
		return ids;
	}

	topmostLayerIDAtPoint(point: SelectionPoint): string | null {
		for (const layer of this.selectableLayersAtPoint(point)) return this.selectionRootID(layer);
		return null;
	}

	layerIDsAtPoint(point: SelectionPoint): string[] {
		const ids = new Set<string>();
		for (const layer of this.selectableLayersAtPoint(point)) ids.add(this.selectionRootID(layer));
		return [...ids];
	}

	private *selectableLayersAtPoint(point: SelectionPoint): Iterable<ImageEditorLayer> {
		if (!this.fabric) return;
		for (const layer of imageEditorLayerRenderOrder(this.page.layers).reverse()) {
			if (layer.type === 'group' || !this.layerCanBeSelected(layer)) continue;
			const object = this.objectByLayerID.get(layer.id);
			if (!object || !this.objectContainsPoint(object, point)) continue;
			if (!this.layerHasVisiblePixelAtPoint(layer, point)) continue;
			yield layer;
		}
	}

	lockedLayerIDAtPoint(point: SelectionPoint): string | null {
		const layer = this.lockedLeafAtPoint(point);
		return layer ? this.selectionRootID(layer) : null;
	}

	/** The topmost visible, locked, non-group layer painted at a point. */
	lockedLeafLayerIDAtPoint(point: SelectionPoint): string | null {
		return this.lockedLeafAtPoint(point)?.id ?? null;
	}

	private lockedLeafAtPoint(point: SelectionPoint): ImageEditorLayer | null {
		if (!this.fabric) return null;
		for (const layer of imageEditorLayerRenderOrder(this.page.layers).reverse()) {
			if (layer.type === 'group' || !this.layerIsVisible(layer) || !this.layerIsLocked(layer))
				continue;
			const object = this.objectByLayerID.get(layer.id);
			if (!object || !this.objectContainsPoint(object, point)) continue;
			if (this.layerHasVisiblePixelAtPoint(layer, point)) return layer;
		}
		return null;
	}

	magicLayerIDsAtPoint(point: SelectionPoint, tolerance: number): string[] {
		if (!this.fabric) return [];
		let hitLayer: ImageEditorLayer | null = null;
		for (const layer of imageEditorLayerRenderOrder(this.page.layers).reverse()) {
			if (layer.type === 'group' || !this.layerCanBeSelected(layer)) continue;
			const object = this.objectByLayerID.get(layer.id);
			if (object && this.objectContainsPoint(object, point)) {
				hitLayer = layer;
				break;
			}
		}
		if (!hitLayer) return [];
		const hitColor = this.layerFlatColor(hitLayer);
		if (!hitColor) return [this.selectionRootID(hitLayer)];
		const matches: string[] = [];
		for (const layer of imageEditorLayerRenderOrder(this.page.layers)) {
			if (layer.type === 'group' || !this.layerCanBeSelected(layer)) continue;
			const color = this.layerFlatColor(layer);
			if (!color || !colorsWithinTolerance(hitColor, color, tolerance)) continue;
			matches.push(this.selectionRootID(layer));
		}
		return [...new Set(matches)];
	}

	private ensureFullResolutionPreview(): void {
		if (!this.interactivePreview || !this.canvas) return;
		this.interactivePreview = false;
		let updated = false;
		for (const layer of this.page.layers) {
			if (layer.type !== 'image' || !layer.image || layer.image.lens_effect) continue;
			const object = this.objectByLayerID.get(layer.id);
			if (!object) continue;
			this.updateObject(object, layer);
			updated = true;
		}
		if (updated) this.canvas.renderAll();
	}

	rasterizeLayerIDs(ids: string[]): ImageData | null {
		if (!this.canvas || this.staticMode || ids.length === 0) return null;
		this.ensureFullResolutionPreview();
		const expanded = new Set(ids);
		let changed = true;
		while (changed) {
			changed = false;
			for (const layer of this.page.layers) {
				if (!layer.parent_id || !expanded.has(layer.parent_id) || expanded.has(layer.id)) continue;
				expanded.add(layer.id);
				changed = true;
			}
		}
		const visibleObjects = new Set<FabricObject>();
		for (const id of expanded) {
			const object = this.objectByLayerID.get(id);
			if (object) visibleObjects.add(object);
			for (const decoration of this.decorationsByLayerID.get(id) ?? []) {
				visibleObjects.add(decoration);
			}
		}
		const objects = this.canvas.getObjects();
		const visibility = objects.map((object) => object.visible);
		const background = this.canvas.backgroundColor;
		try {
			this.canvas.backgroundColor = 'rgba(0,0,0,0)';
			for (const object of objects) object.visible = visibleObjects.has(object);
			this.canvas.renderAll();
			return this.canvas
				.getContext()
				.getImageData(0, 0, this.pageDimensions.width, this.pageDimensions.height);
		} finally {
			this.canvas.backgroundColor = background;
			objects.forEach((object, index) => (object.visible = visibility[index]));
			this.canvas.renderAll();
		}
	}

	samplePagePixelGrid(point: SelectionPoint, radius = 4): ImageEditorPixelGrid | null {
		if (!this.canvas || this.staticMode) return null;
		this.ensureFullResolutionPreview();
		const centerX = Math.floor(point.x);
		const centerY = Math.floor(point.y);
		if (
			centerX < 0 ||
			centerY < 0 ||
			centerX >= this.pageDimensions.width ||
			centerY >= this.pageDimensions.height
		)
			return null;
		const safeRadius = Math.max(1, Math.min(16, Math.floor(radius)));
		const startX = Math.max(0, centerX - safeRadius);
		const startY = Math.max(0, centerY - safeRadius);
		const endX = Math.min(this.pageDimensions.width, centerX + safeRadius + 1);
		const endY = Math.min(this.pageDimensions.height, centerY + safeRadius + 1);
		try {
			const image = this.canvas
				.getContext()
				.getImageData(startX, startY, endX - startX, endY - startY);
			return imageEditorPixelGrid(image, { x: centerX - startX, y: centerY - startY }, safeRadius);
		} catch {
			return null;
		}
	}

	sampleLayerPixelGrid(id: string, point: SelectionPoint, radius = 4): ImageEditorPixelGrid | null {
		this.ensureFullResolutionPreview();
		const object = this.objectByLayerID.get(id);
		if (!object || !globalThis.document) return null;
		const { width: pageWidth, height: pageHeight } = imageEditorPageDimensions(
			this.document,
			this.page
		);
		const centerX = Math.floor(point.x);
		const centerY = Math.floor(point.y);
		if (centerX < 0 || centerY < 0 || centerX >= pageWidth || centerY >= pageHeight) return null;
		const safeRadius = Math.max(1, Math.min(16, Math.floor(radius)));
		const startX = Math.max(0, centerX - safeRadius);
		const startY = Math.max(0, centerY - safeRadius);
		const endX = Math.min(pageWidth, centerX + safeRadius + 1);
		const endY = Math.min(pageHeight, centerY + safeRadius + 1);
		const canvas = globalThis.document.createElement('canvas');
		canvas.width = endX - startX;
		canvas.height = endY - startY;
		const context = canvas.getContext('2d', { willReadFrequently: true });
		if (!context) return null;
		context.translate(-startX, -startY);
		object.render(context);
		return imageEditorPixelGrid(
			context.getImageData(0, 0, canvas.width, canvas.height),
			{ x: centerX - startX, y: centerY - startY },
			safeRadius
		);
	}

	previewImageLayer(id: string, preview?: ImageEditorLayer): void {
		if (!this.canvas || this.staticMode) return;
		const object = this.objectByLayerID.get(id);
		const current = this.layerByID.get(id);
		const target = preview ?? current;
		if (!object || !current || target?.type !== 'image' || !target.image) return;
		this.updateObject(object, target);
		object.setCoords();
		this.canvas.requestRenderAll();
	}

	projectPixelMaskToLayer(
		id: string,
		mask: Uint8Array,
		documentWidth: number,
		documentHeight: number
	): { width: number; height: number; data: Uint8Array } | null {
		if (!this.fabric || !globalThis.document) return null;
		const object = this.objectByLayerID.get(id);
		if (!object) return null;
		const width = Math.max(1, Math.round(object.width ?? 1));
		const height = Math.max(1, Math.round(object.height ?? 1));
		const canvas = globalThis.document.createElement('canvas');
		canvas.width = width;
		canvas.height = height;
		const context = canvas.getContext('2d', { willReadFrequently: true });
		if (!context) return null;
		const inverse = this.fabric.util.invertTransform(object.calcTransformMatrix());
		context.setTransform(
			inverse[0],
			inverse[1],
			inverse[2],
			inverse[3],
			inverse[4] + width / 2,
			inverse[5] + height / 2
		);
		context.fillStyle = '#ffffff';
		for (const span of pixelMaskToSpans(mask, documentWidth, documentHeight)) {
			context.fillRect(span.x, span.y, span.width, 1);
		}
		context.resetTransform();
		const pixels = context.getImageData(0, 0, width, height).data;
		const data = new Uint8Array(width * height);
		for (let index = 0; index < data.length; index++) {
			if ((pixels[index * 4 + 3] ?? 0) >= 8) data[index] = 1;
		}
		return { width, height, data };
	}

	layerAlphaPixelMask(
		id: string,
		documentWidth: number,
		documentHeight: number
	): Uint8Array | null {
		const rendered = this.rasterizeLayerIDs([id]);
		if (!rendered || rendered.width !== documentWidth || rendered.height !== documentHeight)
			return null;
		const mask = new Uint8Array(documentWidth * documentHeight);
		for (let index = 0; index < mask.length; index++) {
			if (rendered.data[index * 4 + 3]) mask[index] = 1;
		}
		return mask;
	}

	rasterizeLayerAtPoint(
		id: string,
		point: SelectionPoint
	): { image: ImageData; point: SelectionPoint } | null {
		this.ensureFullResolutionPreview();
		const object = this.objectByLayerID.get(id);
		const geometry = this.layerLocalGeometry(id, point);
		if (!object || !geometry) return null;
		const paint = this.layerByID.get(id)?.paint;
		const displaySize = { width: object.width, height: object.height };
		try {
			// Erase masks address authored paint pixels, independently of the layer's display size.
			if (paint) object.set({ width: paint.source_width, height: paint.source_height });
			const canvas = object.toCanvasElement({
				withoutTransform: true,
				withoutShadow: true,
				enableRetinaScaling: false
			});
			const context = canvas.getContext('2d', { willReadFrequently: true });
			if (!context || canvas.width <= 0 || canvas.height <= 0) return null;
			return {
				image: context.getImageData(0, 0, canvas.width, canvas.height),
				point: {
					x: (geometry.point.x / geometry.width) * canvas.width,
					y: (geometry.point.y / geometry.height) * canvas.height
				}
			};
		} finally {
			if (paint) {
				object.set(displaySize);
				object.setCoords();
			}
		}
	}

	localEraseStroke(
		id: string,
		points: SelectionPoint[],
		size: number
	): {
		sourceWidth: number;
		sourceHeight: number;
		points: SelectionPoint[];
		size: number;
	} | null {
		const first = points[0];
		const initial = first ? this.layerLocalGeometry(id, first) : null;
		if (!initial) return null;
		const localPoints = points
			.map((point) => this.layerLocalGeometry(id, point)?.point)
			.filter((point): point is SelectionPoint => Boolean(point));
		if (localPoints.length === 0) return null;
		return {
			sourceWidth: initial.width,
			sourceHeight: initial.height,
			points: localPoints,
			size: size / Math.max(0.01, initial.scale)
		};
	}

	private layerLocalGeometry(
		id: string,
		point: SelectionPoint
	): {
		point: SelectionPoint;
		width: number;
		height: number;
		scale: number;
	} | null {
		if (!this.fabric) return null;
		const object = this.objectByLayerID.get(id);
		if (!object) return null;
		const width = Math.max(1, object.width ?? 1);
		const height = Math.max(1, object.height ?? 1);
		const inverse = this.fabric.util.invertTransform(object.calcTransformMatrix());
		const local = this.fabric.util.transformPoint(new this.fabric.Point(point.x, point.y), inverse);
		const decomposition = this.fabric.util.qrDecompose(object.calcTransformMatrix());
		return {
			point: {
				x: local.x + width / 2,
				y: local.y + height / 2
			},
			width,
			height,
			scale: Math.sqrt(Math.max(0.0001, Math.abs(decomposition.scaleX * decomposition.scaleY)))
		};
	}

	private refreshInteractivity(): void {
		const canvas = this.interactiveCanvas();
		if (!canvas) return;
		const areaSelection = this.usesAreaSelection();
		const textTool = this.interactionTool === 'text';
		canvas.selection = false;
		canvas.defaultCursor = areaSelection ? 'crosshair' : textTool ? 'text' : 'default';
		canvas.hoverCursor = areaSelection ? 'crosshair' : textTool ? 'text' : 'move';
		for (const object of imageEditorFabricObjects(canvas.getObjects())) {
			const layer = object.__imageEditorLayerID && this.layerByID.get(object.__imageEditorLayerID);
			const interactive = layer ? this.layerInteractionOptions(layer).selectable : false;
			object.selectable = interactive;
			object.evented = interactive;
		}
		canvas.requestRenderAll();
	}

	setSelection(ids: string[]): void {
		this.desiredSelectionIDs = [...ids];
		if (this.syncing) return;
		const current = this.selectedIDs();
		if (current.length === ids.length && current.every((id, index) => id === ids[index])) return;
		this.restoreSelection(ids);
	}

	hasInteractiveTarget(event: PointerEvent): boolean {
		if (this.readOnly || this.interactionTool !== 'select') return false;
		return Boolean(this.interactiveCanvas()?.findTarget(event).target);
	}

	enterTextEditing(id: string): void {
		if (this.readOnly || this.staticMode) return;
		this.pendingTextEditingID = id;
		this.flushPendingTextEditing();
	}

	/**
	 * Text tool click on an existing text layer: start editing it with the caret at the
	 * pointer. Returns false when the pointer is not over an editable text layer.
	 */
	editTextAtPointer(event: PointerEvent): boolean {
		const canvas = this.interactiveCanvas();
		if (this.readOnly || !canvas) return false;
		const found = canvas.findTarget(event).target;
		const target = found ? imageEditorFabricObjects([found])[0] : undefined;
		const id = target?.__imageEditorLayerID;
		const layer = id ? this.layerByID.get(id) : undefined;
		if (!target || !id || !layer || layer.type !== 'text' || this.layerIsLocked(layer))
			return false;
		if (!isEditableFabricText(target)) return false;
		canvas.setActiveObject(target);
		this.emitSelection();
		if (!target.isEditing) target.enterEditing();
		const index = target.getSelectionStartFromPointer(event);
		target.setSelectionStart(index);
		target.setSelectionEnd(index);
		canvas.requestRenderAll();
		return true;
	}

	dispose(): void {
		this.disposed = true;
		this.gifSources.clear();
		this.renderAbort.abort();
		this.renderSequence++;
		this.releaseTextInput();
		for (const object of this.objectByLayerID.values()) this.releaseObjectURL(object);
		this.revokeObjectURLs();
		this.objectByLayerID.clear();
		this.decorationsByLayerID.clear();
		this.layerSnapshots.clear();
		this.layerByID.clear();
		this.backgroundObject = null;
		this.backgroundSnapshot = null;
		this.guideLineX = null;
		this.guideLineY = null;
		this.snapSession = null;
		this.rasterCache.clear();
		this.clearAltOriginGhost();
		this.canvas?.off('after:render', this.applyPageColorGrade);
		this.canvas?.off('after:render', this.publishRenderedFrame);
		this.canvas?.dispose();
		if (this.gradeInputCanvas) {
			this.gradeInputCanvas.width = this.gradeInputCanvas.height = 0;
			this.gradeInputCanvas = null;
		}
		this.gradeRenderer?.dispose();
		this.gradeRenderer = null;
		this.canvas = null;
		this.fabric = null;
	}

	private bindEvents(): void {
		const canvas = this.interactiveCanvas();
		if (!canvas) return;
		canvas.on('mouse:down:before', (event) => {
			const pointer = pointerModifiers(event.e);
			this.altDuplicatePending =
				this.interactionTool === 'select' &&
				pointer.button === 0 &&
				pointer.altKey &&
				Boolean(event.target);
		});
		canvas.on('mouse:move:before', (event) => {
			if (event.transform?.action !== 'rotate') return;
			const pointer = pointerModifiers(event.e);
			applyImageEditorRotationConstraint(
				event.transform.target,
				this.snappingEnabled && !this.snapBypassed(event.e) && pointer.shiftKey
			);
		});
		canvas.on('mouse:down', (event) => {
			const pointer = pointerModifiers(event.e);
			const target = event.target;
			if (this.interactionTool !== 'select' || pointer.button !== 0 || !pointer.altKey || !target) {
				return;
			}
			this.altDuplicatePending = true;
			this.createAltOriginGhost(target);
		});
		canvas.on('mouse:up', () => {
			this.snapSession = null;
			const activeObject = canvas.getActiveObject();
			if (activeObject) applyImageEditorRotationConstraint(activeObject, false);
			queueMicrotask(() => {
				this.clearAltOriginGhost();
				this.altDuplicatePending = false;
			});
		});
		canvas.on('selection:created', () => this.emitSelection());
		canvas.on('selection:updated', () => this.emitSelection());
		canvas.on('selection:cleared', () => this.emitSelection());
		canvas.on('object:moving', (event) => {
			const target = event.target;
			this.snapObject(target, this.snapBypassed(event.e));
			this.syncDecorationTransform(target);
		});
		canvas.on('object:scaling', (event) => {
			const target = event.target;
			const transform = event.transform;
			this.snapScaledObject(
				target,
				transform?.corner ?? target.__corner ?? '',
				this.snapBypassed(event.e)
			);
			this.syncDecorationTransform(target);
		});
		canvas.on('object:rotating', (event) => {
			const target = event.target;
			this.syncDecorationTransform(target);
		});
		canvas.on('object:modified', (event) => {
			this.snapSession = null;
			this.clearGuides();
			const target = event.target;
			const pointer = pointerModifiers(event.e);
			if (this.interactionTool === 'select' && (this.altDuplicatePending || pointer.altKey)) {
				this.clearAltOriginGhost();
				this.callbacks.onAltDuplicate?.(this.transformEntries(target));
				this.altDuplicatePending = false;
			} else {
				this.emitTransform(target);
			}
		});
		canvas.on('text:changed', (event) => this.emitTextChange(event.target));
		canvas.on('text:selection:changed', (event) => {
			const target = event.target;
			if (isEditableFabricText(target) && target.__imageEditorLayerID) {
				this.callbacks.onTextSelectionChange?.(
					target.__imageEditorLayerID,
					target.selectionStart,
					target.selectionEnd
				);
			}
		});
		canvas.on('text:editing:entered', (event) => {
			if (isEditableFabricText(event.target)) this.captureTextInput(event.target);
			this.callbacks.onTextEditingChange?.(true);
		});
		canvas.on('text:editing:exited', () => {
			this.releaseTextInput();
			this.callbacks.onTextEditingChange?.(false);
		});
	}

	private captureTextInput(target: EditableFabricText): void {
		this.releaseTextInput();
		const textarea = target.hiddenTextarea;
		if (!textarea) return;
		const beforeInput = (event: Event): void => {
			if (!(event instanceof InputEvent)) return;
			const active = this.activeTextInput;
			if (!active || active.target !== target) return;
			const composing = event.inputType === 'insertCompositionText' && active.compositionRange;
			active.edit = {
				start: composing
					? composing.start
					: textGraphemeOffset(textarea.value, textarea.selectionStart),
				end: composing ? composing.end : textGraphemeOffset(textarea.value, textarea.selectionEnd),
				inputType: event.inputType,
				previousText: textarea.value
			};
		};
		const input = (): void => {
			const range = this.activeTextInput?.compositionRange;
			if (range) range.end = textGraphemeOffset(textarea.value, textarea.selectionEnd);
		};
		const compositionStart = (): void => {
			const start = textGraphemeOffset(textarea.value, textarea.selectionStart);
			if (this.activeTextInput) this.activeTextInput.compositionRange = { start, end: start };
		};
		const compositionEnd = (): void => {
			if (this.activeTextInput) this.activeTextInput.compositionRange = null;
		};
		textarea.addEventListener('beforeinput', beforeInput);
		textarea.addEventListener('input', input);
		textarea.addEventListener('compositionstart', compositionStart);
		textarea.addEventListener('compositionend', compositionEnd);
		this.activeTextInput = {
			target,
			textarea,
			beforeInput,
			input,
			compositionStart,
			compositionEnd,
			compositionRange: null
		};
	}

	private releaseTextInput(): void {
		const active = this.activeTextInput;
		if (active) {
			active.textarea.removeEventListener('beforeinput', active.beforeInput);
			active.textarea.removeEventListener('input', active.input);
			active.textarea.removeEventListener('compositionstart', active.compositionStart);
			active.textarea.removeEventListener('compositionend', active.compositionEnd);
		}
		this.activeTextInput = null;
	}

	private createAltOriginGhost(target: FabricObject): void {
		if (!this.fabric) return;
		const canvas = this.interactiveCanvas();
		if (!canvas) return;
		this.clearAltOriginGhost();
		const layerIDs = this.altOriginLayerIDs(target);
		const targetIndex = this.altOriginAnchorIndex(layerIDs);
		if (targetIndex === null) return;
		const bounds = target.getBoundingRect();
		const snapshot = target.toCanvasElement({
			withoutShadow: false,
			enableRetinaScaling: false
		});
		const ghost: FabricObject = new this.fabric.FabricImage(snapshot, {
			left: bounds.left,
			top: bounds.top,
			originX: 'left',
			originY: 'top',
			selectable: false,
			evented: false,
			opacity: target.opacity,
			excludeFromExport: true
		});
		canvas.insertAt(targetIndex, ghost);
		this.altOriginGhost = ghost;
		this.altOriginGhostLayerIDs = layerIDs;
		canvas.requestRenderAll();
	}

	private altOriginLayerIDs(target: FabricObject): string[] {
		if (!target.__imageEditorLayerID && isFabricObjectCollection(target)) {
			return imageEditorFabricObjects(target.getObjects())
				.map((object) => object.__imageEditorLayerID)
				.filter((id): id is string => Boolean(id));
		}
		return target.__imageEditorLayerID ? [target.__imageEditorLayerID] : [];
	}

	private altOriginAnchorIndex(layerIDs: readonly string[]): number | null {
		if (!this.canvas) return null;
		const objects = this.canvas.getObjects();
		const indices = layerIDs
			.map((id) => this.objectByLayerID.get(id))
			.map((object) => (object ? objects.indexOf(object) : -1))
			.filter((index) => index >= 0);
		return indices.length > 0 ? Math.min(...indices) : null;
	}

	private clearAltOriginGhost(): void {
		if (this.altOriginGhost) this.canvas?.remove(this.altOriginGhost);
		this.altOriginGhost = null;
		this.altOriginGhostLayerIDs = [];
	}

	private flushPendingTextEditing(): void {
		const id = this.pendingTextEditingID;
		const canvas = this.interactiveCanvas();
		const object = id ? this.objectByLayerID.get(id) : undefined;
		if (!canvas || !object || !isEditableFabricText(object)) return;
		this.pendingTextEditingID = '';
		canvas.setActiveObject(object);
		if (!object.isEditing) {
			object.enterEditing();
			object.selectAll?.();
		}
		canvas.requestRenderAll();
	}

	private emitSelection(): void {
		if (this.syncing) return;
		const ids = this.selectedIDs();
		this.desiredSelectionIDs = ids;
		this.callbacks.onSelection?.(ids);
	}

	private selectedIDs(): string[] {
		const activeObjects = this.interactiveCanvas()?.getActiveObjects();
		const active = activeObjects ? imageEditorFabricObjects(activeObjects) : [];
		return active
			.map((object) => object.__imageEditorLayerID)
			.filter((id): id is string => Boolean(id));
	}

	private interactiveCanvas(): FabricCanvas | null {
		if (this.staticMode) return null;
		// SAFETY: mount creates Canvas in interactive mode and StaticCanvas only when staticMode is true.
		return this.canvas as FabricCanvas | null;
	}

	private emitTransform(target?: FabricObject): void {
		if (!target || this.syncing) return;
		for (const entry of this.transformEntries(target)) {
			this.callbacks.onTransform?.(entry.id, entry.transform);
		}
	}

	private transformEntries(
		target: FabricObject
	): Array<{ id: string; transform: ImageEditorLayer['transform'] }> {
		if (!this.fabric) return [];
		if (!target.__imageEditorLayerID && isFabricObjectCollection(target)) {
			return imageEditorFabricObjects(target.getObjects())
				.filter((object): object is FabricObject & { __imageEditorLayerID: string } =>
					Boolean(object.__imageEditorLayerID)
				)
				.map((object) => {
					const decomposition = this.fabric!.util.qrDecompose(object.calcTransformMatrix());
					return {
						id: object.__imageEditorLayerID,
						transform: imageEditorTransformFromCenterDecomposition(
							object.width ?? 1,
							object.height ?? 1,
							decomposition,
							object.strokeWidth ?? 0
						)
					};
				});
		}
		if (!target.__imageEditorLayerID) return [];
		return [
			{
				id: target.__imageEditorLayerID,
				transform: {
					x: target.left ?? 0,
					y: target.top ?? 0,
					width: Math.max(1, target.getScaledWidth()),
					height: Math.max(1, target.getScaledHeight()),
					rotation: target.angle ?? 0,
					flip_x: Boolean(target.flipX),
					flip_y: Boolean(target.flipY)
				}
			}
		];
	}

	/**
	 * Fabric widens a word-wrapped text box to fit its longest word. Save that width,
	 * growing around the alignment edge, so selection, alignment and export match the canvas.
	 */
	private reportGrownTextBox(layer: ImageEditorLayer, object: FabricObject): void {
		const text = layer.text;
		if (this.readOnly || !text || text.wrap === 'character') return;
		if (text.curve && text.curve.type !== 'none') return;
		const width = object.width ?? 0;
		const extra = width - layer.transform.width;
		if (extra <= 0.5) return;
		const shift =
			layer.transform.rotation !== 0
				? 0
				: text.align === 'center'
					? extra / 2
					: text.align === 'right'
						? extra
						: 0;
		const layerID = layer.id;
		const x = layer.transform.x - shift;
		const height = Math.max(layer.transform.height, object.height ?? 0);
		// Report after the current sync finishes; the editor then syncs the saved size back.
		queueMicrotask(() => {
			if (!this.disposed) this.callbacks.onTransform?.(layerID, { x, width, height });
		});
	}

	private emitTextChange(target?: FabricObject): void {
		const layerID = target?.__imageEditorLayerID;
		if (!layerID || this.syncing || !target || !isEditableFabricText(target)) return;
		const edit = this.activeTextInput?.target === target ? this.activeTextInput.edit : undefined;
		if (this.activeTextInput) this.activeTextInput.edit = undefined;
		const value = this.callbacks.onTextChange?.(layerID, target.text, edit);
		if (value) {
			applyTextRuns(target, value);
			const layer = this.layerByID.get(layerID);
			if (layer?.text?.curve) {
				void this.refreshCurvedText(target, { ...layer, text: value })
					.then((rendered) => {
						if (
							!rendered ||
							this.disposed ||
							this.curvedTextNeedsRefresh.has(target) ||
							this.objectByLayerID.get(layerID) !== target
						)
							return;
						const current = this.layerByID.get(layerID);
						if (current && (current.effects?.stroke || current.effects?.inner_shadow)) {
							this.refreshDecorations(current, target);
							this.syncObjectOrder();
						}
						this.canvas?.requestRenderAll();
					})
					.catch(() => this.callbacks.onRenderError?.(layerID));
			}
		}
		this.callbacks.onTextSelectionChange?.(layerID, target.selectionStart, target.selectionEnd);
		const layer = this.layerByID.get(layerID);
		if (
			layer &&
			!this.curvedTextNeedsRefresh.has(target) &&
			(layer.effects?.stroke || layer.effects?.inner_shadow)
		) {
			// Canvas-origin edits are accepted without a document render to preserve the caret.
			this.refreshDecorations(layer, target);
			this.syncObjectOrder();
			this.canvas?.requestRenderAll();
		}
	}

	private snapBypassed(event: Event | undefined): boolean {
		if (!event) return false;
		const pointer = pointerModifiers(event);
		return pointer.ctrlKey || pointer.metaKey;
	}

	private getSnapSession(target: FabricObject): {
		target: FabricObject;
		screenZoom: number;
		candidatesX: number[];
		candidatesY: number[];
	} {
		if (this.snapSession && this.snapSession.target === target) return this.snapSession;
		const selectionMembers = new Set(
			!target.__imageEditorLayerID && isFabricObjectCollection(target) ? target.getObjects() : []
		);
		const candidatesX = [0, this.pageDimensions.width / 2, this.pageDimensions.width];
		const candidatesY = [0, this.pageDimensions.height / 2, this.pageDimensions.height];
		this.appendPrecisionCandidates(candidatesX, candidatesY);
		if (this.canvas) {
			for (const object of imageEditorFabricObjects(this.canvas.getObjects())) {
				if (
					object === target ||
					selectionMembers.has(object) ||
					!object.__imageEditorLayerID ||
					this.guideObjects.includes(object)
				)
					continue;
				const left = object.left ?? 0;
				const top = object.top ?? 0;
				const objectWidth = object.getScaledWidth();
				const objectHeight = object.getScaledHeight();
				candidatesX.push(left, left + objectWidth / 2, left + objectWidth);
				candidatesY.push(top, top + objectHeight / 2, top + objectHeight);
			}
		}
		this.snapSession = {
			target,
			screenZoom: this.screenZoom(),
			candidatesX,
			candidatesY
		};
		return this.snapSession;
	}

	private snapObject(target?: FabricObject, bypass = false): void {
		if (!this.snappingEnabled || bypass || !target || !this.canvas || !this.fabric) {
			this.clearGuides();
			return;
		}
		const session = this.getSnapSession(target);
		const threshold = SNAP_SCREEN_PX / session.screenZoom;
		const width = target.getScaledWidth();
		const height = target.getScaledHeight();
		const objectX = [target.left ?? 0, (target.left ?? 0) + width / 2, (target.left ?? 0) + width];
		const objectY = [target.top ?? 0, (target.top ?? 0) + height / 2, (target.top ?? 0) + height];
		let guideX: number | null = null;
		let guideY: number | null = null;
		let deltaX = threshold + Number.EPSILON;
		let deltaY = threshold + Number.EPSILON;
		for (const [index, edge] of objectX.entries()) {
			const candidate = nearestSnap(edge, session.candidatesX, threshold);
			if (candidate === null || Math.abs(candidate - edge) >= Math.abs(deltaX)) continue;
			deltaX = candidate - edge;
			guideX = candidate;
			target.left = candidate - [0, width / 2, width][index];
		}
		for (const [index, edge] of objectY.entries()) {
			const candidate = nearestSnap(edge, session.candidatesY, threshold);
			if (candidate === null || Math.abs(candidate - edge) >= Math.abs(deltaY)) continue;
			deltaY = candidate - edge;
			guideY = candidate;
			target.top = candidate - [0, height / 2, height][index];
		}
		this.updateGuides(guideX, guideY);
	}

	private snapScaledObject(target?: FabricObject, corner = '', bypass = false): void {
		if (
			!this.snappingEnabled ||
			bypass ||
			!target ||
			!this.canvas ||
			!this.fabric ||
			!corner ||
			Math.abs(target.angle ?? 0) > 0.01
		) {
			this.clearGuides();
			return;
		}
		const session = this.getSnapSession(target);
		const threshold = SNAP_SCREEN_PX / session.screenZoom;
		const current = {
			left: target.left ?? 0,
			top: target.top ?? 0,
			width: Math.max(1, target.getScaledWidth()),
			height: Math.max(1, target.getScaledHeight())
		};
		const snapped = snapImageEditorResize(
			current,
			corner,
			session.candidatesX,
			session.candidatesY,
			threshold
		);
		if (snapped.guideX === null && snapped.guideY === null) {
			this.clearGuides();
			return;
		}
		target.left = snapped.bounds.left;
		target.top = snapped.bounds.top;
		target.scaleX = (target.scaleX ?? 1) * (snapped.bounds.width / current.width);
		target.scaleY = (target.scaleY ?? 1) * (snapped.bounds.height / current.height);
		target.setCoords();
		this.updateGuides(snapped.guideX, snapped.guideY);
	}

	private updateGuides(guideX: number | null, guideY: number | null): void {
		this.syncGuideLine('x', guideX);
		this.syncGuideLine('y', guideY);
	}

	private syncGuideLine(axis: 'x' | 'y', coord: number | null): void {
		if (!this.canvas || !this.fabric) return;
		const existing = axis === 'x' ? this.guideLineX : this.guideLineY;
		if (coord === null) {
			if (existing) {
				existing.visible = false;
				existing.dirty = true;
			}
			return;
		}
		const points: [number, number, number, number] =
			axis === 'x'
				? [coord, 0, coord, this.pageDimensions.height]
				: [0, coord, this.pageDimensions.width, coord];
		if (!existing) {
			const guide: FabricObject = new this.fabric.Line(points, {
				stroke: '#f97316',
				strokeWidth: 1,
				strokeDashArray: [6, 5],
				selectable: false,
				evented: false,
				excludeFromExport: true
			});
			this.guideObjects.push(guide);
			if (axis === 'x') this.guideLineX = guide;
			else this.guideLineY = guide;
			this.canvas.add(guide);
			return;
		}
		existing.set({
			x1: points[0],
			y1: points[1],
			x2: points[2],
			y2: points[3],
			visible: true
		});
		existing.setCoords();
		this.canvas.bringObjectToFront(existing);
	}

	private clearGuides(): void {
		if (this.guideLineX) {
			this.guideLineX.visible = false;
			this.guideLineX.dirty = true;
		}
		if (this.guideLineY) {
			this.guideLineY.visible = false;
			this.guideLineY.dirty = true;
		}
	}

	private isTextFontReady(text: NonNullable<ImageEditorLayer['text']>): boolean {
		const family = imageEditorTextFontFamily(text);
		const face = `${text.font_style ?? 'normal'} ${text.font_weight} 16px "${family}"`;
		if (this.readyFontFaces.has(face)) return true;
		const fonts = globalThis.document?.fonts;
		if (!fonts) return false;
		try {
			return fonts.check(face);
		} catch {
			return false;
		}
	}

	/**
	 * Web fonts load only when something uses them. Fabric measures and caches glyph widths on
	 * first use, so a text box measured before its font arrives wraps with fallback widths and
	 * then draws wider than its box. Load the face first and drop widths cached without it.
	 */
	private async ensureTextFontReady(text: NonNullable<ImageEditorLayer['text']>): Promise<void> {
		const fonts = globalThis.document?.fonts;
		if (!fonts || !this.fabric) return;
		const family = imageEditorTextFontFamily(text);
		const face = `${text.font_style ?? 'normal'} ${text.font_weight} 16px "${family}"`;
		if (this.readyFontFaces.has(face)) return;
		try {
			if (fonts.check(face)) {
				this.readyFontFaces.add(face);
				return;
			}
			await fonts.load(face);
		} catch {
			return;
		}
		this.readyFontFaces.add(face);
		this.fabric.cache.clearFontCache(family);
	}

	private get renderSignal(): AbortSignal {
		return this.signal
			? AbortSignal.any([this.signal, this.renderAbort.signal])
			: this.renderAbort.signal;
	}

	private async loadMediaImage(
		mediaID: string,
		layerID?: string
	): Promise<FabricImageObject | null> {
		const fabric = this.fabric;
		if (!fabric || this.disposed) return null;
		const signal = this.renderSignal;
		try {
			signal.throwIfAborted();
			const url = getAuthenticatedMediaURL(`/media/${mediaID}`);
			const element = await imageEditorMediaCache.load(url, signal);
			signal.throwIfAborted();
			const image: FabricImageObject = new fabric.FabricImage(element);
			return image;
		} catch {
			if (!signal.aborted) this.callbacks.onMissingMedia?.(mediaID, layerID);
			return null;
		}
	}

	private animationSourceIndex(layer: ImageEditorLayer): number {
		const animation = layer.image!.animation!;
		const override = this.animationFrameOverrides[layer.id];
		const index =
			override === undefined
				? imageEditorAnimationFrame(animation, this.animationTimeMs)
				: Math.min(animation.frames.length - 1, Math.max(0, override));
		return animation.frames[index].source_index;
	}

	private async loadAnimatedMediaImage(layer: ImageEditorLayer): Promise<FabricImageObject | null> {
		if (!this.fabric || !layer.image?.animation) return null;
		const signal = this.renderSignal;
		const mediaID = layer.image.media_id;
		let source = this.gifSources.get(mediaID);
		if (!source) {
			const response = await fetch(getAuthenticatedMediaURL(`/media/${mediaID}`), {
				credentials: 'include',
				signal
			});
			if (!response.ok) throw new ImageEditorAnimationError('missing_media');
			source = await readImageEditorGif(await response.blob(), true, signal);
			signal.throwIfAborted();
			const retainedPixels = [...this.gifSources.values()].reduce(
				(sum, gif) => sum + gif.width * gif.height * gif.pixels.length,
				0
			);
			if (
				retainedPixels + source.width * source.height * source.pixels.length >
				IMAGE_EDITOR_ANIMATION_LIMITS.maxDecodedPixels
			)
				throw new ImageEditorAnimationError('source_limit');
			this.gifSources.set(mediaID, source);
		}
		const sourceIndex = this.animationSourceIndex(layer);
		const pixels = source.pixels[sourceIndex];
		if (!pixels) throw new ImageEditorAnimationError('frame_missing');
		const canvas = document.createElement('canvas');
		canvas.width = source.width;
		canvas.height = source.height;
		canvas
			.getContext('2d')!
			.putImageData(
				new ImageData(new Uint8ClampedArray(pixels), source.width, source.height),
				0,
				0
			);
		const image: FabricImageObject = new this.fabric.FabricImage(canvas);
		image.__imageEditorAnimationSourceIndex = sourceIndex;
		return image;
	}

	private async createPageBackgroundObject(page: ImageEditorPage): Promise<FabricObject | null> {
		if (!this.fabric || !this.canvas) return null;
		const background = imageEditorPageBackground(page);
		if (background.type === 'transparent') return null;
		if (background.type === 'solid') {
			this.canvas.backgroundColor = colorWithOpacity(
				background.color ?? '#ffffff',
				background.opacity
			);
			return null;
		}
		const width = this.pageDimensions.width;
		const height = this.pageDimensions.height;
		if (background.type === 'gradient' && background.gradient) {
			const gradient = structuredClone(background.gradient);
			const gradientBitmap =
				gradient.type === 'diamond' ? this.createGradientBitmap(width, height, gradient) : null;
			const object: FabricObject = new this.fabric.FabricObject({
				left: 0,
				top: 0,
				width,
				height,
				originX: 'left',
				originY: 'top',
				opacity: background.opacity,
				selectable: false,
				evented: false,
				objectCaching: false
			});
			setFabricRenderer(object, (context: CanvasRenderingContext2D) => {
				context.save();
				context.translate(-width / 2, -height / 2);
				if (gradientBitmap) context.drawImage(gradientBitmap, 0, 0, width, height);
				else paintImageEditorCanvasGradient(context, gradient, width, height);
				context.restore();
			});
			return object;
		}
		if (background.type !== 'image' || !background.image?.media_id) return null;
		const backgroundMediaID = background.image.media_id;
		const image = await this.loadMediaImage(backgroundMediaID);
		if (!image) return null;
		const sourceWidth = Math.max(1, image.width);
		const sourceHeight = Math.max(1, image.height);
		const fit = background.image.fit;
		const scaleX = width / sourceWidth;
		const scaleY = height / sourceHeight;
		const scale = fit === 'cover' ? Math.max(scaleX, scaleY) : Math.min(scaleX, scaleY);
		const resolvedScaleX = fit === 'stretch' ? scaleX : scale;
		const resolvedScaleY = fit === 'stretch' ? scaleY : scale;
		const renderedWidth = sourceWidth * resolvedScaleX;
		const renderedHeight = sourceHeight * resolvedScaleY;
		image.set({
			left: (width - renderedWidth) / 2,
			top: (height - renderedHeight) / 2,
			scaleX: resolvedScaleX,
			scaleY: resolvedScaleY,
			originX: 'left',
			originY: 'top',
			opacity: background.opacity,
			selectable: false,
			evented: false
		});
		const object: FabricObject = image;
		return object;
	}

	private createGradientBitmap(
		width: number,
		height: number,
		gradient: ImageEditorGradientValue
	): HTMLCanvasElement | null {
		const bitmapScale = this.staticMode
			? this.renderScale
			: Math.min(1, MAX_INTERACTIVE_DIAMOND_BITMAP_DIMENSION / Math.max(width, height));
		const build = (): HTMLCanvasElement => {
			const bitmapWidth = Math.max(1, Math.round(width * bitmapScale));
			const bitmapHeight = Math.max(1, Math.round(height * bitmapScale));
			const canvas = this.element.ownerDocument.createElement('canvas');
			canvas.width = bitmapWidth;
			canvas.height = bitmapHeight;
			const context = canvas.getContext('2d');
			if (!context) return canvas;
			const scaleX = bitmapWidth / Math.max(1, width);
			const scaleY = bitmapHeight / Math.max(1, height);
			paintImageEditorCanvasGradient(
				context,
				{
					...gradient,
					start: {
						x: gradient.start.x * scaleX,
						y: gradient.start.y * scaleY
					},
					end: {
						x: gradient.end.x * scaleX,
						y: gradient.end.y * scaleY
					}
				},
				bitmapWidth,
				bitmapHeight
			);
			return canvas;
		};
		if (!this.element.ownerDocument) return null;
		if (this.disableRasterCache) return build();
		const key = buildGradientBackgroundCacheKey({ width, height, bitmapScale, gradient });
		return this.rasterCache.getOrCreate(key, build);
	}

	private async createObject(layer: ImageEditorLayer): Promise<FabricObject | null> {
		if (!this.fabric) return null;
		const options = this.baseObjectOptions(layer);
		let object: FabricObject | null = null;
		if (layer.type === 'group') {
			object = new this.fabric.Rect({
				...options,
				width: layer.transform.width,
				height: layer.transform.height,
				fill: 'rgba(0,0,0,0)',
				strokeWidth: 0
			});
		}
		if (layer.type === 'text' && layer.text) {
			const signal = this.renderSignal;
			try {
				await loadImageEditorTextFont(layer.text, undefined, signal);
			} catch {
				if (signal.aborted) return null;
				if (layer.text.font_asset_id && (!layer.text.curve || layer.text.curve.type === 'none'))
					this.callbacks.onMissingMedia?.(layer.text.font_asset_id, layer.id);
			}
			if (signal.aborted) return null;
			await this.ensureTextFontReady(layer.text);
			if (signal.aborted) return null;
			const curve = layer.text.curve;
			const pathData = curve
				? createTextCurvePath(layer.transform.width, layer.transform.height, curve)
				: null;
			const textOptions = {
				...options,
				width: layer.transform.width,
				...textStyle(layer.text)
			};
			if (pathData && curve) {
				const path = new this.fabric.Path(pathData, {
					fill: '',
					stroke: '',
					visible: false
				});
				object = new this.fabric.IText(curvedTextContent(layer.text.text), {
					...textOptions,
					path,
					pathAlign: 'center',
					pathSide: curve.reverse ? 'right' : 'left',
					pathStartOffset: textCurveStartOffset(layer.transform.width, curve)
				});
			} else {
				object = new this.fabric.Textbox(layer.text.text, textOptions);
			}
			if (isEditableFabricText(object)) {
				applyTextRuns(object, layer.text);
				this.reportGrownTextBox(layer, object);
			}
			await this.refreshCurvedText(object, layer);
			if (signal.aborted) return null;
		}
		if (layer.type === 'shape' && layer.shape) {
			const shapeOptions = {
				...options,
				width: layer.transform.width,
				height: layer.transform.height,
				fill: layer.shape.fill,
				stroke: layer.shape.stroke,
				strokeWidth: layer.shape.stroke_width
			};
			if (layer.shape.kind === 'ellipse') {
				object = new this.fabric.Ellipse({
					...shapeOptions,
					rx: layer.transform.width / 2,
					ry: layer.transform.height / 2
				});
			} else if (layer.shape.kind === 'line') {
				object = new this.fabric.Line([0, 0, layer.transform.width, 0], shapeOptions);
			} else {
				object = new this.fabric.Rect({
					...shapeOptions,
					rx: layer.shape.kind === 'rounded_rectangle' ? layer.shape.radius : 0,
					ry: layer.shape.kind === 'rounded_rectangle' ? layer.shape.radius : 0
				});
			}
		}
		if (layer.type === 'paint' && layer.paint) {
			const paint = structuredClone(layer.paint);
			const width = Math.max(1, layer.transform.width);
			const height = Math.max(1, layer.transform.height);
			const gradientBitmap =
				paint.kind === 'gradient' && paint.gradient ? createGradientBitmap(paint) : null;
			const blendMode = layer.effects?.blend_mode ?? 'normal';
			object = new this.fabric.FabricObject({
				...options,
				width,
				height,
				strokeWidth: 0,
				objectCaching: false
			});
			const paintObject = object;
			setFabricRenderer(paintObject, (context: CanvasRenderingContext2D) => {
				const currentWidth = Math.max(1, paintObject.width);
				const currentHeight = Math.max(1, paintObject.height);
				if (gradientBitmap) {
					context.save();
					context.translate(-currentWidth / 2, -currentHeight / 2);
					context.scale(
						currentWidth / Math.max(1, paint.source_width),
						currentHeight / Math.max(1, paint.source_height)
					);
					context.globalAlpha = paint.opacity;
					context.drawImage(gradientBitmap, 0, 0);
					context.restore();
					return;
				}
				const drawDirect = (target: CanvasRenderingContext2D): void => {
					target.save();
					target.translate(-currentWidth / 2, -currentHeight / 2);
					target.scale(
						currentWidth / Math.max(1, paint.source_width),
						currentHeight / Math.max(1, paint.source_height)
					);
					drawPaintArtwork(target, paint);
					target.restore();
				};
				context.save();
				context.globalAlpha = paint.opacity;
				const strokeExpand =
					paint.kind === 'stroke'
						? (paint.size / 2) *
							Math.max(
								currentWidth / Math.max(1, paint.source_width),
								currentHeight / Math.max(1, paint.source_height)
							)
						: 0;
				this.renderWithCanvasAlignedCache(
					context,
					currentWidth,
					currentHeight,
					strokeExpand,
					MAX_CACHED_PAINT_PIXELS,
					(transform) =>
						buildPaintCacheKey({
							width: currentWidth,
							height: currentHeight,
							transform,
							paint,
							blendMode
						}),
					drawDirect
				);
				context.restore();
			});
		}
		if (layer.type === 'image' && layer.image) {
			const layerMediaID = layer.image.media_id;
			const sequence = this.renderSequence;
			const image = layer.image.animation
				? await this.loadAnimatedMediaImage(layer)
				: await this.loadMediaImage(layerMediaID, layer.id);
			if (!image) return null;
			const sourceWidth = Math.max(1, image.width);
			const sourceHeight = Math.max(1, image.height);
			if (layer.image.color_grade_version === IMAGE_COLOR_GRADE_VERSION) {
				image.__imageEditorGradeApplied = true;
				image.__imageEditorGradeSource = image.getElement();
				this.applyImageGrade(image, layer, this.gradeRenderPlan(layer, sourceWidth, sourceHeight));
			}
			if (layer.image.intrinsic_pending) {
				queueMicrotask(() => {
					if (sequence === this.renderSequence && !this.signal?.aborted)
						this.callbacks.onImageDimensions?.(layer.id, sourceWidth, sourceHeight);
				});
			}
			const geometry =
				image.__imageEditorGradeGeometry ??
				computeImageGeometry(
					layer,
					image.__imageEditorRenderWidth ?? sourceWidth,
					image.__imageEditorRenderHeight ?? sourceHeight
				);
			this.applyImageFilters(image, layer);
			if (layer.image.lens_effect) {
				const source = image.getElement();
				image.filters = [];
				image.setElement(
					renderImageEditorLensEffect(source, image.width, image.height, layer.image.lens_effect)
				);
			}
			image.set({ ...options, ...geometry });
			object = image;
			object.__imageEditorSourceWidth = sourceWidth;
			object.__imageEditorSourceHeight = sourceHeight;
		}
		if (!object) return null;
		object.__imageEditorLayerID = layer.id;
		this.applyLayerEffects(object, layer);
		object.set(this.layerInteractionOptions(layer));
		return object;
	}

	private async refreshCurvedText(object: FabricObject, layer: ImageEditorLayer): Promise<boolean> {
		if (!layer.text?.curve || layer.text.curve.type === 'none' || !('path' in object)) return false;
		// SAFETY: curved text is created as Fabric IText by this adapter.
		const textObject = object as InstanceType<FabricModule['IText']>;
		const version = (this.curvedTextVersions.get(object) ?? 0) + 1;
		this.curvedTextVersions.set(object, version);
		// Accepted canvas edits can outlive their render signal. Retry until their pixels are installed.
		this.curvedTextNeedsRefresh.add(object);
		const signal = this.renderSignal;
		if (signal.aborted) return false;
		let rendered: Awaited<ReturnType<typeof renderCurvedText>>;
		try {
			rendered = await abortable(
				renderCurvedText(layer.text, textObject, {
					onMissingFont: (assetID) => {
						if (!signal.aborted) this.callbacks.onMissingMedia?.(assetID, layer.id);
					}
				}),
				signal,
				() => new DOMException('Rendering cancelled.', 'AbortError')
			);
		} catch (error) {
			if (signal.aborted) return false;
			throw error;
		}
		if (signal.aborted || this.curvedTextVersions.get(object) !== version) return false;
		Object.assign(textObject, {
			_renderText: (context: CanvasRenderingContext2D) => {
				context.drawImage(
					rendered.image,
					rendered.left,
					rendered.top,
					rendered.width,
					rendered.height
				);
			},
			_renderTextDecoration: () => {}
		});
		textObject.dirty = true;
		this.curvedTextNeedsRefresh.delete(object);
		return true;
	}

	private requiresObjectRebuild(previous: ImageEditorLayer, next: ImageEditorLayer): boolean {
		if (previous.type !== next.type) return true;
		if (next.type === 'shape') return previous.shape?.kind !== next.shape?.kind;
		if (next.type === 'paint') return !paintEqual(previous.paint, next.paint);
		if (next.type === 'text') {
			return (
				!textCurveEqual(previous.text?.curve, next.text?.curve) ||
				Boolean(
					next.text?.curve &&
					next.text.curve.type !== 'none' &&
					(previous.transform.width !== next.transform.width ||
						previous.transform.height !== next.transform.height)
				) ||
				previous.text?.font_asset_id !== next.text?.font_asset_id ||
				Boolean(
					next.text?.font_asset_id &&
					(previous.text?.font_family !== next.text.font_family ||
						previous.text?.font_weight !== next.text.font_weight ||
						previous.text?.font_style !== next.text.font_style)
				)
			);
		}
		if (next.type !== 'image') return false;
		return (
			previous.image?.media_id !== next.image?.media_id ||
			!lensEffectEqual(previous.image?.lens_effect, next.image?.lens_effect) ||
			!animationEqual(previous.image?.animation, next.image?.animation) ||
			(Boolean(next.image?.lens_effect) &&
				!imageAdjustmentsEqual(previous.image?.adjustments, next.image?.adjustments)) ||
			previous.image?.fit !== next.image?.fit ||
			!cropEqual(previous.image?.crop, next.image?.crop) ||
			previous.image?.color_grade_version !== next.image?.color_grade_version
		);
	}

	private layerInteractionOptions(layer: ImageEditorLayer) {
		const effectivelyLocked = this.layerIsLocked(layer);
		const emptyPaintLayer = isEmptyImageEditorPaintLayer(layer);
		const interactive =
			!this.readOnly && !this.usesAreaSelection() && !effectivelyLocked && !emptyPaintLayer;
		return {
			visible: this.layerIsVisible(layer),
			selectable: interactive,
			evented: interactive,
			hasControls: !emptyPaintLayer,
			hasBorders: !emptyPaintLayer,
			lockMovementX: effectivelyLocked,
			lockMovementY: effectivelyLocked,
			lockRotation: effectivelyLocked,
			lockScalingX: effectivelyLocked,
			lockScalingY: effectivelyLocked
		};
	}

	private updateObject(object: FabricObject, layer: ImageEditorLayer): void {
		if (!this.fabric) return;
		const common = {
			angle: layer.transform.rotation,
			flipX: layer.transform.flip_x,
			flipY: layer.transform.flip_y,
			opacity: layer.opacity,
			...this.layerInteractionOptions(layer)
		};

		if (layer.type === 'image' && layer.image) {
			// SAFETY: image layers are rebuilt as FabricImage objects whenever their layer type changes.
			const image = object as FabricImageObject;
			if (
				!layer.image.lens_effect &&
				layer.image.color_grade_version === IMAGE_COLOR_GRADE_VERSION &&
				image.__imageEditorGradeSource
			) {
				const renderSize = this.gradeRenderPlan(
					layer,
					object.__imageEditorSourceWidth ?? layer.image.source_width,
					object.__imageEditorSourceHeight ?? layer.image.source_height
				);
				this.applyImageGrade(image, layer, renderSize);
			}
			object.set(common);
			this.applyImageGeometry(object, layer);
			if (!layer.image.lens_effect) this.applyImageFilters(image, layer);
		} else {
			const frame = {
				...common,
				scaleX: 1,
				scaleY: 1,
				left: layer.transform.x,
				top: layer.transform.y,
				width: layer.transform.width
			};
			if (layer.type === 'text' && layer.text) {
				if (!isEditableFabricText(object)) return;
				const text =
					layer.text.curve && layer.text.curve.type !== 'none'
						? curvedTextContent(layer.text.text)
						: layer.text.text;
				const textChanged = object.text !== text;
				object.set({
					...frame,
					text,
					...textStyle(layer.text)
				});
				applyTextRuns(object, layer.text);
				this.reportGrownTextBox(layer, object);
				if (textChanged && object.isEditing && object.hiddenTextarea) {
					// Fabric's model setter does not update the input that owns the next canvas edit.
					object.hiddenTextarea.value = text;
					const length = textGraphemes(text).length;
					object.setSelectionStart(Math.min(object.selectionStart, length));
					object.setSelectionEnd(Math.min(object.selectionEnd, length));
					if (this.activeTextInput?.target === object) {
						this.activeTextInput.edit = undefined;
						this.activeTextInput.compositionRange = null;
					}
				}
			} else if (layer.type === 'shape' && layer.shape) {
				object.set({
					...frame,
					height: layer.transform.height,
					fill: layer.shape.fill,
					stroke: layer.shape.stroke,
					strokeWidth: layer.shape.stroke_width
				});
				if (layer.shape.kind === 'rounded_rectangle') {
					object.set({ rx: layer.shape.radius, ry: layer.shape.radius });
				} else if (layer.shape.kind === 'ellipse') {
					object.set({
						rx: layer.transform.width / 2,
						ry: layer.transform.height / 2
					});
				} else if (layer.shape.kind === 'line') {
					object.set({ x2: layer.transform.width, y2: 0 });
					object.set({ left: layer.transform.x, top: layer.transform.y });
				}
			} else {
				object.set({
					...frame,
					height: layer.transform.height
				});
			}
		}
		this.applyLayerEffects(object, layer);
		object.setCoords();
	}

	private applyLayerEffects(object: FabricObject, layer: ImageEditorLayer): void {
		if (!this.fabric) return;
		const blendMode = layer.effects?.blend_mode ?? 'normal';
		object.globalCompositeOperation =
			blendMode === 'normal'
				? 'source-over'
				: blendMode === 'soft_light'
					? 'soft-light'
					: blendMode;
		const effect = layer.effects?.drop_shadow;
		if (effect) {
			const offset = shadowOffset(effect);
			object.shadow = new this.fabric.Shadow({
				color: shadowColor(effect),
				blur: effect.blur,
				offsetX: offset.x,
				offsetY: offset.y,
				nonScaling: true
			});
		} else if (
			layer.type === 'text' &&
			layer.text &&
			(layer.text.shadow.blur ||
				layer.text.shadow.offset_x ||
				layer.text.shadow.offset_y ||
				layer.text.shadow.color !== '#00000000')
		) {
			object.shadow = new this.fabric.Shadow({
				color: layer.text.shadow.color,
				blur: layer.text.shadow.blur,
				offsetX: layer.text.shadow.offset_x,
				offsetY: layer.text.shadow.offset_y,
				nonScaling: true
			});
		} else {
			object.shadow = null;
		}
		object.clipPath = this.createMaskClip(layer, object);
		object.dirty = true;
	}

	private createMaskClip(layer: ImageEditorLayer, object: FabricObject): FabricObject | undefined {
		if (!this.fabric || (!layer.mask && !layer.erase_mask)) return undefined;
		const scaleX = Math.max(0.01, Math.abs(object.scaleX ?? 1));
		const scaleY = Math.max(0.01, Math.abs(object.scaleY ?? 1));
		const objectWidth = Math.max(1, object.width ?? layer.transform.width);
		const objectHeight = Math.max(1, object.height ?? layer.transform.height);
		const width = Math.max(1, objectWidth - ((layer.mask?.inset ?? 0) * 2) / scaleX);
		const height = Math.max(1, objectHeight - ((layer.mask?.inset ?? 0) * 2) / scaleY);
		const common = {
			left: 0,
			top: 0,
			originX: 'center' as const,
			originY: 'center' as const,
			fill: '#000000',
			strokeWidth: 0,
			selectable: false,
			evented: false
		};
		if (layer.erase_mask) {
			const eraseMask = structuredClone(layer.erase_mask);
			const renderMask = effectiveMask(layer, object);
			const clip: FabricObject = new this.fabric.FabricObject({
				...common,
				width: objectWidth,
				height: objectHeight,
				objectCaching: false
			});
			setFabricRenderer(clip, (context: CanvasRenderingContext2D) => {
				this.renderWithCanvasAlignedCache(
					context,
					objectWidth,
					objectHeight,
					0,
					MAX_CACHED_DECORATION_PIXELS,
					(transform) =>
						buildEraseMaskCacheKey({
							width: objectWidth,
							height: objectHeight,
							transform,
							mask: renderMask,
							eraseMask
						}),
					(target) => drawEraseMaskClip(target, objectWidth, objectHeight, renderMask, eraseMask)
				);
			});
			return clip;
		}
		if (!layer.mask) return undefined;
		if (layer.mask.shape === 'circle') {
			return new this.fabric.Circle({
				...common,
				radius: Math.min(width, height) / 2
			});
		}
		if (layer.mask.shape === 'ellipse') {
			return new this.fabric.Ellipse({
				...common,
				rx: width / 2,
				ry: height / 2
			});
		}
		if (layer.mask.shape === 'diamond') {
			return new this.fabric.Path(
				`M 0 ${-height / 2} L ${width / 2} 0 L 0 ${height / 2} L ${-width / 2} 0 Z`,
				common
			);
		}
		const radius =
			layer.mask.shape === 'rounded_rectangle'
				? Math.min(layer.mask.radius / Math.max(scaleX, scaleY), width / 2, height / 2)
				: 0;
		return new this.fabric.Rect({
			...common,
			width,
			height,
			rx: radius,
			ry: radius
		});
	}

	private refreshDecorations(layer: ImageEditorLayer, object: FabricObject): void {
		if (!this.canvas) return;
		for (const decoration of this.decorationsByLayerID.get(layer.id) ?? []) {
			this.canvas.remove(decoration);
		}
		this.decorationsByLayerID.delete(layer.id);
		if (layer.type === 'group') return;
		const decorations = [
			layer.effects?.stroke
				? this.createStrokeDecoration(layer, object, layer.effects.stroke)
				: null,
			layer.effects?.inner_shadow
				? this.createInnerShadowDecoration(layer, object, layer.effects.inner_shadow)
				: null
		].filter((decoration): decoration is FabricObject => Boolean(decoration));
		if (decorations.length === 0) return;
		this.perfCounters.decorationRebuilds += 1;
		this.decorationsByLayerID.set(layer.id, decorations);
		for (const decoration of decorations) this.canvas.add(decoration);
	}

	private syncDecorationState(layer: ImageEditorLayer, object: FabricObject): void {
		const decorations = this.decorationsByLayerID.get(layer.id);
		if (!decorations || decorations.length === 0) return;
		const visible = this.layerIsVisible(layer);
		const transform = decorationTransform(object);
		for (const decoration of decorations) {
			const effectOpacity =
				decoration.__imageEditorDecorationKind === 'stroke'
					? (layer.effects?.stroke?.opacity ?? 1)
					: 1;
			decoration.set({
				...transform,
				opacity: layer.opacity * effectOpacity,
				visible
			});
			decoration.setCoords();
		}
	}

	private decorationOptions(layer: ImageEditorLayer, object: FabricObject, opacity = 1) {
		return {
			...decorationTransform(object),
			width: Math.max(1, object.width ?? layer.transform.width),
			height: Math.max(1, object.height ?? layer.transform.height),
			opacity: layer.opacity * opacity,
			visible: this.layerIsVisible(layer),
			selectable: false,
			evented: false,
			objectCaching: false
		};
	}

	private renderWithCanvasAlignedCache(
		context: CanvasRenderingContext2D,
		localWidth: number,
		localHeight: number,
		localExpand: number,
		maxPixels: number,
		buildKey: (transform: RasterTransformKeyInput) => string,
		draw: (target: CanvasRenderingContext2D) => void
	): void {
		if (this.disableRasterCache || !globalThis.document || !context.getTransform) {
			draw(context);
			return;
		}
		const matrix = context.getTransform();
		const { a, b, c, d, e, f } = matrix;
		if (![a, b, c, d, e, f].every(Number.isFinite)) {
			draw(context);
			return;
		}
		const halfLocalW = localWidth / 2 + localExpand;
		const halfLocalH = localHeight / 2 + localExpand;
		const halfPixelW = Math.ceil(Math.abs(a) * halfLocalW + Math.abs(c) * halfLocalH) + 2;
		const halfPixelH = Math.ceil(Math.abs(b) * halfLocalW + Math.abs(d) * halfLocalH) + 2;
		const pixelW = halfPixelW * 2;
		const pixelH = halfPixelH * 2;
		if (pixelW <= 0 || pixelH <= 0 || pixelW * pixelH > maxPixels) {
			draw(context);
			return;
		}
		const originX = Math.floor(e);
		const originY = Math.floor(f);
		const subX = e - originX;
		const subY = f - originY;
		const key = buildKey({ a, b, c, d, subX, subY });
		const bitmap = this.rasterCache.getOrCreate(key, () => {
			const canvas = globalThis.document.createElement('canvas');
			canvas.width = pixelW;
			canvas.height = pixelH;
			const bitmapContext = canvas.getContext('2d');
			if (!bitmapContext) return canvas;
			bitmapContext.setTransform(a, b, c, d, halfPixelW + subX, halfPixelH + subY);
			draw(bitmapContext);
			return canvas;
		});
		context.save();
		context.setTransform(1, 0, 0, 1, 0, 0);
		context.drawImage(bitmap, originX - halfPixelW, originY - halfPixelH);
		context.restore();
	}

	private createStrokeDecoration(
		layer: ImageEditorLayer,
		object: FabricObject,
		effect: NonNullable<NonNullable<ImageEditorLayer['effects']>['stroke']>
	): FabricObject | null {
		if (!this.fabric || layer.shape?.kind === 'line' || effect.width <= 0) return null;
		if (layer.type === 'image' || layer.type === 'paint' || layer.type === 'text') {
			return this.createAlphaStrokeDecoration(layer, object, effect);
		}
		const options = this.decorationOptions(layer, object, effect.opacity);
		const { width, height } = options;
		const decoration: FabricObject = new this.fabric.FabricObject(options);
		decoration.__imageEditorDecorationKind = 'stroke';
		const mask = effectiveMask(layer, object);
		const blendMode = layer.effects?.blend_mode ?? 'normal';
		const localExpand = effect.position === 'inside' ? 0 : effect.width;
		setFabricRenderer(decoration, (context: CanvasRenderingContext2D) => {
			this.renderWithCanvasAlignedCache(
				context,
				width,
				height,
				localExpand,
				MAX_CACHED_DECORATION_PIXELS,
				(transform) =>
					buildVectorStrokeCacheKey({
						width,
						height,
						transform,
						mask,
						stroke: effect,
						blendMode
					}),
				(target) => drawVectorStroke(target, width, height, mask, effect)
			);
		});
		return decoration;
	}

	private createAlphaStrokeDecoration(
		layer: ImageEditorLayer,
		object: FabricObject,
		effect: NonNullable<NonNullable<ImageEditorLayer['effects']>['stroke']>
	): FabricObject | null {
		if (!this.fabric) return null;
		const options = this.decorationOptions(layer, object, effect.opacity);
		const { width, height } = options;
		const multiplier = Math.min(1, 1024 / Math.max(width, height));
		const scale = Math.sqrt(
			Math.max(0.0001, Math.abs((object.scaleX ?? 1) * (object.scaleY ?? 1)))
		);
		const buildBitmap = (): HTMLCanvasElement => {
			let source: HTMLCanvasElement;
			const opacity = object.opacity;
			const visible = object.visible;
			try {
				// Visibility and opacity belong to the decoration, not its retained alpha geometry.
				object.set({ opacity: 1, visible: true });
				source = object.toCanvasElement({
					multiplier,
					withoutTransform: true,
					withoutShadow: true,
					enableRetinaScaling: false
				});
			} finally {
				object.set({ opacity, visible });
			}
			return createAlphaStrokeBitmap(
				source,
				Math.max(1, (effect.width / scale) * multiplier),
				effect.position,
				effect.color
			);
		};
		let bitmap: HTMLCanvasElement;
		try {
			if (this.disableRasterCache) {
				bitmap = buildBitmap();
			} else {
				const key = buildAlphaStrokeCacheKey({
					layer,
					width,
					height,
					scale,
					multiplier,
					zoom: this.canvas?.getZoom() ?? this.renderScale,
					stroke: effect,
					fontLoaded:
						layer.type === 'text' && layer.text ? this.isTextFontReady(layer.text) : undefined,
					animationSourceIndex:
						layer.type === 'image' && layer.image?.animation
							? this.animationSourceIndex(layer)
							: undefined,
					gradeBefore: layer.type === 'image' ? this.layerGradeBefore(layer.id) : undefined,
					interactivePreview: layer.type === 'image' ? this.interactivePreview : undefined
				});
				bitmap = this.rasterCache.getOrCreate(key, buildBitmap);
			}
		} catch {
			return null;
		}
		const decoration: FabricObject = new this.fabric.FabricObject(options);
		decoration.__imageEditorDecorationKind = 'stroke';
		setFabricRenderer(decoration, (context: CanvasRenderingContext2D) => {
			const renderedWidth = bitmap.width / multiplier;
			const renderedHeight = bitmap.height / multiplier;
			context.drawImage(
				bitmap,
				-renderedWidth / 2,
				-renderedHeight / 2,
				renderedWidth,
				renderedHeight
			);
		});
		return decoration;
	}

	private createInnerShadowDecoration(
		layer: ImageEditorLayer,
		object: FabricObject,
		effect: NonNullable<NonNullable<ImageEditorLayer['effects']>['inner_shadow']>
	): FabricObject | null {
		if (!this.fabric || layer.shape?.kind === 'line') return null;
		const options = this.decorationOptions(layer, object);
		const { width, height } = options;
		const decoration: FabricObject = new this.fabric.FabricObject(options);
		decoration.__imageEditorDecorationKind = 'inner_shadow';
		const mask = effectiveMask(layer, object);
		const offset = shadowOffset(effect);
		const color = shadowColor(effect);
		const blendMode = layer.effects?.blend_mode ?? 'normal';
		setFabricRenderer(decoration, (context: CanvasRenderingContext2D) => {
			this.renderWithCanvasAlignedCache(
				context,
				width,
				height,
				0,
				MAX_CACHED_DECORATION_PIXELS,
				(transform) =>
					buildInnerShadowCacheKey({
						width,
						height,
						transform,
						mask,
						innerShadow: effect,
						blendMode
					}),
				(target) => drawInnerShadow(target, width, height, mask, color, effect.blur, offset)
			);
		});
		return decoration;
	}

	private syncDecorationTransform(target: FabricObject): void {
		if (!target.__imageEditorLayerID) return;
		for (const decoration of this.decorationsByLayerID.get(target.__imageEditorLayerID) ?? []) {
			decoration.set(decorationTransform(target));
			decoration.setCoords();
		}
	}

	private syncObjectOrder(orderedLayers = imageEditorLayerRenderOrder(this.page.layers)): void {
		if (!this.canvas) return;
		const desired: FabricObject[] = [];
		if (this.backgroundObject) desired.push(this.backgroundObject);
		for (const layer of orderedLayers) {
			const object = this.objectByLayerID.get(layer.id);
			if (object) desired.push(object);
			for (const decoration of this.decorationsByLayerID.get(layer.id) ?? []) {
				desired.push(decoration);
			}
		}
		const current = this.canvas.getObjects();
		let alreadyOrdered = current.length >= desired.length;
		if (alreadyOrdered) {
			for (let index = 0; index < desired.length; index++) {
				if (current[index] !== desired[index]) {
					alreadyOrdered = false;
					break;
				}
			}
		}
		if (!alreadyOrdered) {
			this.perfCounters.orderSyncs += 1;
			if (this.backgroundObject) this.canvas.sendObjectToBack(this.backgroundObject);
			let index = this.backgroundObject ? 1 : 0;
			for (const layer of orderedLayers) {
				const object = this.objectByLayerID.get(layer.id);
				if (object) this.canvas.moveObjectTo(object, index++);
				for (const decoration of this.decorationsByLayerID.get(layer.id) ?? []) {
					this.canvas.moveObjectTo(decoration, index++);
				}
			}
		}
		if (this.altOriginGhost && this.canvas.getObjects().includes(this.altOriginGhost)) {
			this.canvas.remove(this.altOriginGhost);
			const anchorIndex = this.altOriginAnchorIndex(this.altOriginGhostLayerIDs);
			if (anchorIndex === null) {
				this.altOriginGhost = null;
				this.altOriginGhostLayerIDs = [];
			} else {
				this.canvas.insertAt(anchorIndex, this.altOriginGhost);
			}
		}
	}

	private layerIsVisible(layer: ImageEditorLayer): boolean {
		return layerIsVisibleIn(layer, this.layerByID);
	}

	private layerIsLocked(layer: ImageEditorLayer): boolean {
		return layerIsLockedIn(layer, this.layerByID);
	}

	private usesAreaSelection(): boolean {
		return (
			this.interactionTool === 'crop' ||
			this.interactionTool === 'eyedropper' ||
			isPixelTool(this.interactionTool)
		);
	}

	private layerCanBeSelected(layer: ImageEditorLayer): boolean {
		return this.layerIsVisible(layer) && !this.layerIsLocked(layer);
	}

	private selectionRoots(): ImageEditorLayer[] {
		return this.page.layers.filter((layer) => !layer.parent_id && this.layerCanBeSelected(layer));
	}

	private selectionRootID(layer: ImageEditorLayer): string {
		let current = layer;
		const visited = new Set<string>();
		while (current.parent_id && !visited.has(current.parent_id)) {
			visited.add(current.parent_id);
			const parent = this.layerByID.get(current.parent_id);
			if (!parent) break;
			current = parent;
		}
		return current.id;
	}

	private layerFlatColor(layer: ImageEditorLayer): string | null {
		if (layer.type === 'shape') return layer.shape?.fill ?? null;
		if (layer.type === 'text') return layer.text?.color ?? null;
		if (layer.type === 'paint') return layer.paint?.color ?? null;
		return null;
	}

	private objectBounds(object: FabricObject): SelectionBounds {
		const bounds = object.getBoundingRect();
		return {
			x: bounds.left,
			y: bounds.top,
			width: bounds.width,
			height: bounds.height
		};
	}

	private objectContainsPoint(object: FabricObject, point: SelectionPoint): boolean {
		const bounds = this.objectBounds(object);
		return (
			point.x >= bounds.x &&
			point.x <= bounds.x + bounds.width &&
			point.y >= bounds.y &&
			point.y <= bounds.y + bounds.height
		);
	}

	private layerHasVisiblePixelAtPoint(layer: ImageEditorLayer, point: SelectionPoint): boolean {
		if (layer.type !== 'image' && layer.type !== 'paint') return true;
		if (layer.opacity * 255 < 8) return false;
		const geometry = this.layerLocalGeometry(layer.id, point);
		if (!geometry) return false;
		const mask = this.alphaHitMask(layer.id);
		if (!mask) return true;
		const x = Math.max(
			0,
			Math.min(mask.width - 1, Math.floor((geometry.point.x / geometry.width) * mask.width))
		);
		const y = Math.max(
			0,
			Math.min(mask.height - 1, Math.floor((geometry.point.y / geometry.height) * mask.height))
		);
		return (mask.alpha[y * mask.width + x] ?? 0) * layer.opacity >= 8;
	}

	private alphaHitMask(id: string): ImageEditorAlphaHitMask | null {
		this.ensureFullResolutionPreview();
		const cached = this.alphaHitMasks.get(id);
		if (cached) return cached;
		const object = this.objectByLayerID.get(id);
		if (!object) return null;
		const sourceWidth = Math.max(1, Math.ceil(object.width ?? 1));
		const sourceHeight = Math.max(1, Math.ceil(object.height ?? 1));
		const scale = Math.min(
			1,
			Math.sqrt(MAXIMUM_ALPHA_HIT_MASK_PIXELS / Math.max(1, sourceWidth * sourceHeight))
		);
		const result = this.rasterizedObjectAlpha(object, scale);
		if (result) this.alphaHitMasks.set(id, result);
		return result;
	}

	private rasterizedObjectAlpha(
		object: FabricObject,
		multiplier: number
	): ImageEditorAlphaHitMask | null {
		const canvas = object.toCanvasElement({
			withoutTransform: true,
			withoutShadow: true,
			enableRetinaScaling: false,
			multiplier
		});
		const context = canvas.getContext('2d', { willReadFrequently: true });
		if (!context || canvas.width <= 0 || canvas.height <= 0) return null;
		try {
			const rgba = context.getImageData(0, 0, canvas.width, canvas.height).data;
			const alpha = new Uint8Array(canvas.width * canvas.height);
			for (let index = 0; index < alpha.length; index++) alpha[index] = rgba[index * 4 + 3] ?? 0;
			return { width: canvas.width, height: canvas.height, alpha };
		} catch {
			return null;
		}
	}

	private baseObjectOptions(layer: ImageEditorLayer) {
		return {
			left: layer.transform.x,
			top: layer.transform.y,
			angle: layer.transform.rotation,
			flipX: layer.transform.flip_x,
			flipY: layer.transform.flip_y,
			opacity: layer.opacity,
			originX: 'left' as const,
			originY: 'top' as const,
			transparentCorners: false,
			cornerColor: this.selectionColor,
			cornerStrokeColor: this.handleColor,
			borderColor: this.selectionColor,
			cornerSize: 12,
			touchCornerSize: 44,
			padding: 1,
			perPixelTargetFind: layer.type === 'image' || layer.type === 'paint'
		};
	}

	private applyImageFilters(image: FabricImageObject, layer: ImageEditorLayer): void {
		if (!this.fabric || !layer.image) return;
		const filterKey = JSON.stringify([
			this.layerGradeBefore(layer.id),
			image.__imageEditorGradeApplied,
			layer.image.adjustments
		]);
		if (image.__imageEditorFilterKey === filterKey) return;
		if (this.layerGradeBefore(layer.id)) {
			if ((image.filters?.length ?? 0) > 0) {
				image.filters = [];
				image.applyFilters();
			}
			image.__imageEditorFilterKey = filterKey;
			return;
		}
		const adjustment = layer.image.adjustments;
		const filters: InstanceType<FabricModule['filters']['BaseFilter']>[] = [];
		const gradeApplied = image.__imageEditorGradeApplied === true;
		if (!gradeApplied && (adjustment.brightness || adjustment.exposure)) {
			filters.push(
				new this.fabric.filters.Brightness({
					brightness: clamp(adjustment.brightness + adjustment.exposure * 0.6, -1, 1)
				})
			);
		}
		if (!gradeApplied && adjustment.contrast) {
			filters.push(
				new this.fabric.filters.Contrast({
					contrast: clamp(adjustment.contrast, -1, 1)
				})
			);
		}
		const vibrance = adjustment.vibrance ?? 0;
		const hue = adjustment.hue ?? 0;
		const temperature = adjustment.temperature ?? 0;
		const tintAdjustment = adjustment.tint ?? 0;
		if (!gradeApplied && vibrance) {
			filters.push(new this.fabric.filters.Vibrance({ vibrance: clamp(vibrance, -1, 1) }));
		}
		if (!gradeApplied && adjustment.saturation) {
			filters.push(
				new this.fabric.filters.Saturation({
					saturation: clamp(adjustment.saturation, -1, 1)
				})
			);
		}
		if (!gradeApplied && hue) {
			filters.push(new this.fabric.filters.HueRotation({ rotation: clamp(hue, -1, 1) }));
		}
		if (!gradeApplied && (temperature || tintAdjustment)) {
			const warm = clamp(temperature * 0.18, -0.18, 0.18);
			const tint = clamp(tintAdjustment * 0.14, -0.14, 0.14);
			filters.push(
				new this.fabric.filters.ColorMatrix({
					matrix: [
						1 + warm + tint * 0.35,
						0,
						0,
						0,
						0,
						0,
						1 - tint,
						0,
						0,
						0,
						0,
						0,
						1 - warm + tint * 0.35,
						0,
						0,
						0,
						0,
						0,
						1,
						0
					]
				})
			);
		}
		if (!gradeApplied && (adjustment.highlights || adjustment.shadows)) {
			const shadowLift = clamp(adjustment.shadows * 0.3, -0.3, 0.3);
			const highlightShift = clamp(adjustment.highlights * 0.25, -0.25, 0.25);
			filters.push(
				new this.fabric.filters.Gamma({
					gamma: [
						clamp(1 - shadowLift + highlightShift, 0.2, 2.2),
						clamp(1 - shadowLift + highlightShift, 0.2, 2.2),
						clamp(1 - shadowLift + highlightShift, 0.2, 2.2)
					]
				})
			);
		}
		if (adjustment.blur) {
			filters.push(new this.fabric.filters.Blur({ blur: clamp(adjustment.blur, 0, 1) }));
		}
		if (filters.length === 0 && (image.filters?.length ?? 0) === 0) {
			image.__imageEditorFilterKey = filterKey;
			return;
		}
		image.filters = filters;
		image.applyFilters();
		image.__imageEditorFilterKey = filterKey;
	}

	private applyImageGeometry(object: FabricObject, layer: ImageEditorLayer): void {
		if (!layer.image) return;
		// SAFETY: This branch only receives objects created for image layers.
		const image = object as FabricImageObject;
		const sourceWidth = Math.max(
			1,
			image.__imageEditorRenderWidth ??
				object.__imageEditorSourceWidth ??
				layer.image.source_width ??
				object.width ??
				1
		);
		const sourceHeight = Math.max(
			1,
			image.__imageEditorRenderHeight ??
				object.__imageEditorSourceHeight ??
				layer.image.source_height ??
				object.height ??
				1
		);
		object.set(
			image.__imageEditorGradeGeometry ?? computeImageGeometry(layer, sourceWidth, sourceHeight)
		);
	}

	private gradeRenderPlan(
		layer: ImageEditorLayer,
		sourceWidth: number,
		sourceHeight: number
	): ImageGradeRenderPlan {
		// Interactive pixels feed selection/erase tools when settled; exports retain full source detail.
		// Thumbnails (staticMode && renderScale < 1) and active Color slider drags (interactivePreview,
		// when selection/erase tools are inactive) downsample to display bounds and restore exact full
		// resolution immediately on release.
		const downsampleForThumbnail = this.staticMode && this.renderScale < 1;
		const downsampleForColorDrag = !this.staticMode && this.interactivePreview;
		if ((!downsampleForThumbnail && !downsampleForColorDrag) || layer.image?.lens_effect)
			return { width: sourceWidth, height: sourceHeight };
		const geometry = computeImageGeometry(layer, sourceWidth, sourceHeight);
		let scale: number;
		if (downsampleForThumbnail) {
			scale = Math.min(
				1,
				Math.max(Math.abs(geometry.scaleX), Math.abs(geometry.scaleY)) * this.renderScale
			);
		} else {
			const maxSource = Math.max(sourceWidth, sourceHeight);
			const maxGeometry = Math.max(geometry.width, geometry.height);
			const baseDimension = layer.image?.adjustments.blur ? maxSource : maxGeometry;
			if (baseDimension <= MAX_INTERACTIVE_GRADE_DIMENSION) {
				return { width: sourceWidth, height: sourceHeight };
			}
			scale = MAX_INTERACTIVE_GRADE_DIMENSION / baseDimension;
		}
		if (scale >= 1) return { width: sourceWidth, height: sourceHeight };
		// Blur uses neighboring source pixels and a radius relative to the whole image.
		if (layer.image?.adjustments.blur) {
			return {
				width: Math.max(1, Math.ceil(sourceWidth * scale)),
				height: Math.max(1, Math.ceil(sourceHeight * scale))
			};
		}
		const width = Math.max(1, Math.ceil(geometry.width * scale));
		const height = Math.max(1, Math.ceil(geometry.height * scale));
		return {
			width,
			height,
			sourceBounds: {
				x: geometry.cropX,
				y: geometry.cropY,
				width: geometry.width,
				height: geometry.height
			},
			geometry: {
				...geometry,
				cropX: 0,
				cropY: 0,
				width,
				height,
				scaleX: (geometry.width * geometry.scaleX) / width,
				scaleY: (geometry.height * geometry.scaleY) / height
			}
		};
	}

	private applyImageGrade(
		image: FabricImageObject,
		layer: ImageEditorLayer,
		size: ImageGradeRenderPlan
	): void {
		if (!image.__imageEditorGradeSource || !layer.image) return;
		const adjustments = this.layerGradeBefore(layer.id)
			? defaultImageAdjustments()
			: layer.image.adjustments;
		const hasGrade = hasEditorColorGrade(adjustments);
		const source = image.__imageEditorGradeSource;
		const sourceWidth =
			'naturalWidth' in source
				? source.naturalWidth
				: 'videoWidth' in source
					? source.videoWidth
					: source.width;
		const sourceHeight =
			'naturalHeight' in source
				? source.naturalHeight
				: 'videoHeight' in source
					? source.videoHeight
					: source.height;
		const key = JSON.stringify([
			size.width,
			size.height,
			size.sourceBounds,
			hasGrade ? adjustments : null
		]);
		image.__imageEditorGradeGeometry = size.geometry;
		if (image.__imageEditorGradeKey === key) return;
		// Skip GPU upload, CPU readback, and 24MP offscreen canvas allocation when no color grade is active.
		if (
			!hasGrade &&
			!size.sourceBounds &&
			size.width === sourceWidth &&
			size.height === sourceHeight
		) {
			if (image.getElement() !== source) {
				image.filters = [];
				image.__imageEditorFilterKey = undefined;
				image.setElement(source);
			}
			if (image.__imageEditorGradeCanvas) {
				image.__imageEditorGradeCanvas.width = image.__imageEditorGradeCanvas.height = 0;
				image.__imageEditorGradeCanvas = undefined;
			}
			image.__imageEditorGradeBackend = undefined;
			image.__imageEditorRenderWidth = sourceWidth;
			image.__imageEditorRenderHeight = sourceHeight;
			image.__imageEditorGradeKey = key;
			return;
		}
		const graded = this.renderLayerGrade(source, size, adjustments, image.__imageEditorGradeCanvas);
		if (!graded) {
			this.callbacks.onRenderError?.(layer.id);
			if (this.staticMode) throw new Error(`Color grading failed for layer ${layer.id}.`);
			return;
		}
		image.filters = [];
		image.__imageEditorFilterKey = undefined;
		image.setElement(graded.canvas);
		image.__imageEditorGradeCanvas = graded.canvas;
		image.__imageEditorGradeBackend = graded.backend;
		image.__imageEditorRenderWidth = size.width;
		image.__imageEditorRenderHeight = size.height;
		image.__imageEditorGradeKey = key;
	}

	private layerGradeBefore(layerID: string): boolean {
		return this.colorGradeComparisonLayerIDs.has(layerID);
	}

	private renderLayerGrade(
		source: ReturnType<FabricImageObject['getElement']>,
		plan: ImageGradeRenderPlan,
		adjustments: ImageEditorImageAdjustments,
		target?: HTMLCanvasElement
	): { canvas: HTMLCanvasElement; backend: ImageGradeBackend } | null {
		const { width, height, sourceBounds } = plan;
		const sourceWidth =
			'naturalWidth' in source
				? source.naturalWidth
				: 'videoWidth' in source
					? source.videoWidth
					: source.width;
		const sourceHeight =
			'naturalHeight' in source
				? source.naturalHeight
				: 'videoHeight' in source
					? source.videoHeight
					: source.height;
		let input = source;
		if (sourceBounds || width < sourceWidth || height < sourceHeight) {
			// Resize before GPU upload, not only its output framebuffer.
			const resized = (this.gradeInputCanvas ??= document.createElement('canvas'));
			resized.width = width;
			resized.height = height;
			const context = resized.getContext('2d');
			if (!context) return null;
			const region = sourceBounds ?? {
				x: 0,
				y: 0,
				width: sourceWidth,
				height: sourceHeight
			};
			context.drawImage(
				source,
				region.x,
				region.y,
				region.width,
				region.height,
				0,
				0,
				width,
				height
			);
			input = resized;
		}
		const rendered = this.gradeRenderer?.render(input, width, height, adjustments);
		if (!rendered) return null;
		const canvas = target ?? document.createElement('canvas');
		canvas.width = width;
		canvas.height = height;
		const context = canvas.getContext('2d');
		if (!context) return null;
		context.clearRect(0, 0, width, height);
		context.drawImage(rendered.canvas, 0, 0, width, height);
		return { canvas, backend: rendered.backend };
	}

	private applyPageColorGrade = (): void => {
		if (
			this.applyingPageGrade ||
			this.colorGradeComparisonPage ||
			this.page.color_grade_version !== IMAGE_COLOR_GRADE_VERSION ||
			!this.page.color_grade ||
			!hasEditorColorGrade(this.page.color_grade)
		)
			return;
		const rendered = this.gradeRenderer?.render(
			this.element,
			this.element.width,
			this.element.height,
			this.page.color_grade
		);
		if (!rendered) {
			this.callbacks.onRenderError?.(this.page.id);
			if (this.staticMode) throw new Error(`Color grading failed for page ${this.page.id}.`);
			return;
		}
		const context = this.element.getContext('2d');
		if (!context) return;
		this.applyingPageGrade = true;
		try {
			context.clearRect(0, 0, this.element.width, this.element.height);
			context.drawImage(rendered.canvas, 0, 0, this.element.width, this.element.height);
		} finally {
			this.applyingPageGrade = false;
		}
	};

	private restoreSelection(ids: string[]): void {
		const canvas = this.interactiveCanvas();
		if (!canvas || !this.fabric) return;
		const objects = ids
			.map((id) => this.objectByLayerID.get(id))
			.filter((object): object is FabricObject => Boolean(object));
		const active = canvas.getActiveObjects();
		if (
			active.length === objects.length &&
			active.every((object, index) => object === objects[index])
		)
			return;
		const wasSyncing = this.syncing;
		this.syncing = true;
		canvas.discardActiveObject();
		if (objects.length === 1) {
			canvas.setActiveObject(objects[0]);
		} else if (objects.length > 1) {
			canvas.setActiveObject(new this.fabric.ActiveSelection(objects, { canvas }));
		}
		canvas.requestRenderAll();
		this.syncing = wasSyncing;
	}

	private revokeObjectURLs(): void {
		for (const url of this.objectURLs) URL.revokeObjectURL(url);
		this.objectURLs.clear();
	}

	private removeLayerObjects(id: string, object: FabricObject): void {
		this.canvas?.remove(object);
		for (const decoration of this.decorationsByLayerID.get(id) ?? []) {
			this.canvas?.remove(decoration);
		}
		this.decorationsByLayerID.delete(id);
		this.releaseObjectURL(object);
		object.dispose();
	}

	private releaseObjectURL(object: FabricObject): void {
		if (!object.__imageEditorObjectURL) return;
		this.revokeObjectURL(object.__imageEditorObjectURL);
		delete object.__imageEditorObjectURL;
	}

	private revokeObjectURL(url: string): void {
		URL.revokeObjectURL(url);
		this.objectURLs.delete(url);
	}
}

interface ImageEditorRenderMask {
	shape: 'rectangle' | 'rounded_rectangle' | 'circle' | 'ellipse' | 'diamond';
	insetX: number;
	insetY: number;
	radius: number;
}

function decorationTransform(target: FabricObject) {
	return {
		left: target.left,
		top: target.top,
		width: target.width,
		height: target.height,
		scaleX: target.scaleX,
		scaleY: target.scaleY,
		angle: target.angle,
		flipX: target.flipX,
		flipY: target.flipY,
		originX: target.originX,
		originY: target.originY
	};
}

function effectiveMask(layer: ImageEditorLayer, object: FabricObject): ImageEditorRenderMask {
	const scaleX = Math.max(0.01, Math.abs(object.scaleX ?? 1));
	const scaleY = Math.max(0.01, Math.abs(object.scaleY ?? 1));
	if (layer.mask) {
		return {
			shape: layer.mask.shape,
			insetX: layer.mask.inset / scaleX,
			insetY: layer.mask.inset / scaleY,
			radius: layer.mask.radius / Math.max(scaleX, scaleY)
		};
	}
	if (layer.shape?.kind === 'ellipse') {
		return { shape: 'ellipse', insetX: 0, insetY: 0, radius: 0 };
	}
	if (layer.shape?.kind === 'rounded_rectangle') {
		return {
			shape: 'rounded_rectangle',
			insetX: 0,
			insetY: 0,
			radius: layer.shape.radius / Math.max(scaleX, scaleY)
		};
	}
	return { shape: 'rectangle', insetX: 0, insetY: 0, radius: 0 };
}

function appendMaskPath(
	context: CanvasRenderingContext2D,
	width: number,
	height: number,
	mask: ImageEditorRenderMask
): void {
	const maskedWidth = Math.max(1, width - mask.insetX * 2);
	const maskedHeight = Math.max(1, height - mask.insetY * 2);
	const left = -maskedWidth / 2;
	const top = -maskedHeight / 2;
	if (mask.shape === 'circle') {
		context.arc(0, 0, Math.min(maskedWidth, maskedHeight) / 2, 0, Math.PI * 2);
		return;
	}
	if (mask.shape === 'ellipse') {
		context.ellipse(0, 0, maskedWidth / 2, maskedHeight / 2, 0, 0, Math.PI * 2);
		return;
	}
	if (mask.shape === 'diamond') {
		context.moveTo(0, top);
		context.lineTo(maskedWidth / 2, 0);
		context.lineTo(0, maskedHeight / 2);
		context.lineTo(left, 0);
		context.closePath();
		return;
	}
	const radius =
		mask.shape === 'rounded_rectangle'
			? Math.min(mask.radius, maskedWidth / 2, maskedHeight / 2)
			: 0;
	if (radius <= 0) {
		context.rect(left, top, maskedWidth, maskedHeight);
		return;
	}
	context.moveTo(left + radius, top);
	context.lineTo(left + maskedWidth - radius, top);
	context.quadraticCurveTo(left + maskedWidth, top, left + maskedWidth, top + radius);
	context.lineTo(left + maskedWidth, top + maskedHeight - radius);
	context.quadraticCurveTo(
		left + maskedWidth,
		top + maskedHeight,
		left + maskedWidth - radius,
		top + maskedHeight
	);
	context.lineTo(left + radius, top + maskedHeight);
	context.quadraticCurveTo(left, top + maskedHeight, left, top + maskedHeight - radius);
	context.lineTo(left, top + radius);
	context.quadraticCurveTo(left, top, left + radius, top);
	context.closePath();
}

function drawPaintArtwork(
	context: CanvasRenderingContext2D,
	paint: NonNullable<ImageEditorLayer['paint']>
): void {
	context.fillStyle = paint.color;
	context.strokeStyle = paint.color;
	if (paint.kind === 'fill') {
		context.beginPath();
		for (const span of paint.spans) {
			context.rect(span.x, span.y, span.width, 1);
		}
		context.fill();
	} else if (paint.points.length === 1) {
		const point = paint.points[0];
		context.beginPath();
		context.arc(point.x, point.y, paint.size / 2, 0, Math.PI * 2);
		context.fill();
	} else if (paint.points.length > 1) {
		context.lineWidth = paint.size;
		context.lineCap = 'round';
		context.lineJoin = 'round';
		context.beginPath();
		context.moveTo(paint.points[0].x, paint.points[0].y);
		for (let index = 1; index < paint.points.length; index++) {
			context.lineTo(paint.points[index].x, paint.points[index].y);
		}
		context.stroke();
	}
}

function drawEraseMaskClip(
	context: CanvasRenderingContext2D,
	objectWidth: number,
	objectHeight: number,
	renderMask: ImageEditorRenderMask,
	eraseMask: NonNullable<ImageEditorLayer['erase_mask']>
): void {
	context.save();
	context.fillStyle = '#000000';
	context.beginPath();
	appendMaskPath(context, objectWidth, objectHeight, renderMask);
	context.fill();
	context.globalCompositeOperation = 'destination-out';
	context.fillStyle = '#000000';
	context.strokeStyle = '#000000';
	context.translate(-objectWidth / 2, -objectHeight / 2);
	context.scale(
		objectWidth / Math.max(1, eraseMask.source_width),
		objectHeight / Math.max(1, eraseMask.source_height)
	);
	for (const span of eraseMask.spans) {
		context.fillRect(span.x, span.y, span.width, 1);
	}
	context.lineCap = 'round';
	context.lineJoin = 'round';
	for (const stroke of eraseMask.strokes) {
		if (stroke.points.length === 0) continue;
		context.lineWidth = stroke.size;
		context.beginPath();
		if (stroke.points.length === 1) {
			context.arc(stroke.points[0].x, stroke.points[0].y, stroke.size / 2, 0, Math.PI * 2);
			context.fill();
			continue;
		}
		context.moveTo(stroke.points[0].x, stroke.points[0].y);
		for (let index = 1; index < stroke.points.length; index++) {
			context.lineTo(stroke.points[index].x, stroke.points[index].y);
		}
		context.stroke();
	}
	context.restore();
}

function drawVectorStroke(
	context: CanvasRenderingContext2D,
	width: number,
	height: number,
	mask: ImageEditorRenderMask,
	effect: NonNullable<NonNullable<ImageEditorLayer['effects']>['stroke']>
): void {
	context.save();
	if (effect.position === 'inside') {
		context.beginPath();
		appendMaskPath(context, width, height, mask);
		context.clip();
	} else if (effect.position === 'outside') {
		context.beginPath();
		context.rect(-width * 2, -height * 2, width * 4, height * 4);
		appendMaskPath(context, width, height, mask);
		context.clip('evenodd');
	}
	context.strokeStyle = effect.color;
	context.lineWidth = effect.position === 'center' ? effect.width : effect.width * 2;
	context.lineJoin = 'round';
	context.beginPath();
	appendMaskPath(context, width, height, mask);
	context.stroke();
	context.restore();
}

function drawInnerShadow(
	context: CanvasRenderingContext2D,
	width: number,
	height: number,
	mask: ImageEditorRenderMask,
	color: string,
	blur: number,
	offset: { x: number; y: number }
): void {
	context.save();
	context.beginPath();
	appendMaskPath(context, width, height, mask);
	context.clip();
	context.shadowColor = color;
	context.shadowBlur = blur;
	context.shadowOffsetX = offset.x;
	context.shadowOffsetY = offset.y;
	context.fillStyle = color;
	context.beginPath();
	context.rect(-width * 2, -height * 2, width * 4, height * 4);
	appendMaskPath(context, width, height, mask);
	context.fill('evenodd');
	context.restore();
}

function createAlphaStrokeBitmap(
	source: HTMLCanvasElement,
	width: number,
	position: 'inside' | 'center' | 'outside',
	color: string
): HTMLCanvasElement {
	const radius = Math.max(1, position === 'center' ? width / 2 : width);
	const padding = Math.ceil(radius) + 2;
	const canvas = globalThis.document.createElement('canvas');
	canvas.width = Math.max(1, source.width + padding * 2);
	canvas.height = Math.max(1, source.height + padding * 2);
	const context = canvas.getContext('2d');
	if (!context) return canvas;

	const samples = Math.max(16, Math.min(64, Math.ceil(radius * 2)));
	const drawDilated = (target: CanvasRenderingContext2D): void => {
		target.globalCompositeOperation = 'source-over';
		target.drawImage(source, padding, padding);
		for (let index = 0; index < samples; index++) {
			const angle = (index / samples) * Math.PI * 2;
			target.drawImage(
				source,
				padding + Math.cos(angle) * radius,
				padding + Math.sin(angle) * radius
			);
		}
	};

	let eroded: HTMLCanvasElement | null = null;
	if (position !== 'outside') {
		eroded = globalThis.document.createElement('canvas');
		eroded.width = canvas.width;
		eroded.height = canvas.height;
		const erodedContext = eroded.getContext('2d');
		if (erodedContext) {
			erodedContext.drawImage(source, padding, padding);
			for (let index = 0; index < samples; index++) {
				const angle = (index / samples) * Math.PI * 2;
				erodedContext.globalCompositeOperation = 'destination-in';
				erodedContext.drawImage(
					source,
					padding + Math.cos(angle) * radius,
					padding + Math.sin(angle) * radius
				);
			}
		}
	}

	if (position === 'inside') {
		context.drawImage(source, padding, padding);
		context.globalCompositeOperation = 'destination-out';
		if (eroded) context.drawImage(eroded, 0, 0);
	} else {
		drawDilated(context);
		context.globalCompositeOperation = 'destination-out';
		if (position === 'outside') context.drawImage(source, padding, padding);
		else if (eroded) context.drawImage(eroded, 0, 0);
	}
	if (eroded) eroded.width = eroded.height = 0;
	context.globalCompositeOperation = 'source-in';
	context.fillStyle = color;
	context.fillRect(0, 0, canvas.width, canvas.height);
	return canvas;
}

function createGradientBitmap(
	paint: NonNullable<ImageEditorLayer['paint']>
): HTMLCanvasElement | null {
	if (!paint.gradient || !globalThis.document) return null;
	const width = Math.max(1, Math.ceil(paint.source_width));
	const height = Math.max(1, Math.ceil(paint.source_height));
	const canvas = globalThis.document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	const context = canvas.getContext('2d');
	if (!context) return null;
	if (paint.gradient.type !== 'diamond') {
		context.fillStyle = createImageEditorCanvasGradient(context, paint.gradient);
		for (const span of paint.spans) context.fillRect(span.x, span.y, span.width, 1);
		return canvas;
	}

	const sampleStep = Math.max(1, Math.ceil(Math.max(width, height) / 1024));
	for (const span of paint.spans) {
		for (let x = span.x; x < span.x + span.width; x += sampleStep) {
			context.fillStyle = gradientColorAt(paint.gradient, {
				x: x + sampleStep / 2,
				y: span.y + 0.5
			});
			context.fillRect(x, span.y, Math.min(sampleStep, span.x + span.width - x), 1);
		}
	}
	return canvas;
}

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}

function colorWithOpacity(color: string, opacity: number): string {
	const match = /^#([\da-f]{6})([\da-f]{2})?$/i.exec(color.trim());
	if (!match) return color;
	const red = Number.parseInt(match[1].slice(0, 2), 16);
	const green = Number.parseInt(match[1].slice(2, 4), 16);
	const blue = Number.parseInt(match[1].slice(4, 6), 16);
	const colorOpacity = match[2] ? Number.parseInt(match[2], 16) / 255 : 1;
	return `rgba(${red}, ${green}, ${blue}, ${clamp(opacity * colorOpacity, 0, 1)})`;
}

function textStyle(text: ImageEditorTextValue) {
	return {
		fontFamily: imageEditorTextFontFamily(text),
		fontWeight: text.font_weight,
		fontStyle: text.font_style,
		underline: text.underline,
		linethrough: text.strike,
		splitByGrapheme: text.wrap === 'character',
		fontSize: text.font_size,
		fill: text.color,
		textAlign: text.align,
		lineHeight: text.line_height,
		charSpacing: text.letter_spacing * 10,
		stroke: text.stroke_color,
		strokeWidth: text.stroke_width,
		backgroundColor: text.highlight_color
	};
}

function applyTextRuns(target: EditableFabricText, value: ImageEditorTextValue): void {
	// Refresh Fabric's unwrapped lines before translating grapheme offsets to style positions.
	if (value.runs?.length) target.initDimensions();
	const styles: EditableFabricText['styles'] = {};
	const graphemes = textGraphemes(value.text);
	for (const run of value.runs ?? []) {
		for (let index = run.start; index < run.end && index < graphemes.length; index++) {
			if (graphemes[index] === '\n' || graphemes[index] === '\r\n') continue;
			const { lineIndex, charIndex } = target.get2DCursorLocation(index, true);
			const style = (styles[lineIndex] ??= {});
			const characterStyle: EditableFabricText['styles'][number][number] = {};
			if (run.font_weight !== undefined) characterStyle.fontWeight = run.font_weight;
			if (run.font_style !== undefined) characterStyle.fontStyle = run.font_style;
			if (run.underline !== undefined) characterStyle.underline = run.underline;
			if (run.color !== undefined) characterStyle.fill = run.color;
			style[charIndex] = characterStyle;
		}
	}
	target.styles = styles;
	target.initDimensions();
}

/** Lays text out as the canvas does. `width` grows when one word is wider than the box. */
export function measureImageEditorText(
	fabric: Pick<FabricModule, 'Textbox'>,
	text: ImageEditorTextValue,
	width: number
) {
	const box = new fabric.Textbox(text.text, { width, ...textStyle(text) });
	if (isEditableFabricText(box)) applyTextRuns(box, text);
	const lines = box.textLines.map((_, index) => box.getLineWidth(index));
	return { width: box.width, height: box.calcTextHeight(), ink: Math.max(0, ...lines) };
}

function curvedTextContent(text: string): string {
	return text.replace(/\r\n?|\n/g, ' ');
}

export function computeImageGeometry(
	layer: Pick<ImageEditorLayer, 'transform' | 'image'>,
	sourceWidth: number,
	sourceHeight: number
): ImageEditorImageGeometry {
	if (!layer.image) throw new Error('Image geometry requires image data.');
	const crop = layer.image.crop;
	let cropX = clamp(crop.x, 0, 0.99) * sourceWidth;
	let cropY = clamp(crop.y, 0, 0.99) * sourceHeight;
	let cropWidth = clamp(crop.width, 0.01, 1 - crop.x) * sourceWidth;
	let cropHeight = clamp(crop.height, 0.01, 1 - crop.y) * sourceHeight;
	let left = layer.transform.x;
	let top = layer.transform.y;
	let scaleX = layer.transform.width / cropWidth;
	let scaleY = layer.transform.height / cropHeight;
	if (layer.image.fit === 'cover') {
		const targetRatio = layer.transform.width / Math.max(1, layer.transform.height);
		const sourceRatio = cropWidth / cropHeight;
		if (sourceRatio > targetRatio) {
			const nextWidth = cropHeight * targetRatio;
			cropX += (cropWidth - nextWidth) / 2;
			cropWidth = nextWidth;
		} else {
			const nextHeight = cropWidth / targetRatio;
			cropY += (cropHeight - nextHeight) / 2;
			cropHeight = nextHeight;
		}
		scaleX = layer.transform.width / cropWidth;
		scaleY = layer.transform.height / cropHeight;
	}
	if (layer.image.fit === 'contain') {
		const scale = Math.min(scaleX, scaleY);
		left += (layer.transform.width - cropWidth * scale) / 2;
		top += (layer.transform.height - cropHeight * scale) / 2;
		scaleX = scale;
		scaleY = scale;
	}
	return {
		left,
		top,
		cropX,
		cropY,
		width: cropWidth,
		height: cropHeight,
		scaleX,
		scaleY
	};
}
