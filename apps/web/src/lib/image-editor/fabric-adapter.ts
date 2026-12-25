import { hasEditorColorGrade, IMAGE_COLOR_GRADE_VERSION } from '#lib/editor-color-grade/model.ts';
import type { TPointerEvent } from 'fabric';
import { isEmptyImageEditorPaintLayer } from './document';
import {
	imageEditorFabricObjects,
	isEditableFabricText,
	isFabricObjectCollection,
	type FabricCanvas,
	type FabricModule,
	type FabricObject
} from './fabric-types';
import { imageEditorTransformFromCenterDecomposition } from './collective-transform';
import { FullResolutionPage } from './full-resolution';
import { LayerHitTest, pointInObject } from './layer-hit-test';
import { syncEditedText } from './layer-objects';
import { LayerPictures, type LayerPictureCounters } from './layer-pictures';
import { createLiveCanvas } from './live-canvas';
import { LivePhotos } from './live-photos';
import { PageScene, type PageSceneCounters, type PageSceneOptions } from './page-scene';
import { imageEditorPixelGrid, type ImageEditorPixelGrid } from './pixel-grid';
import { peekPhoto, photoLevels, type PhotoSource } from './photo-source';
import {
	isPixelTool,
	pixelMaskToSpans,
	type SelectionBounds,
	type SelectionPoint
} from './selection';
import { SnapGuides } from './snap-guides';
import { TextInputCapture } from './text-input-capture';
import { applyTextRuns } from './text-layout';
import type { ImageEditorTextEdit } from './text-runs';
import type {
	ImageEditorDocument,
	ImageEditorLayer,
	ImageEditorPage,
	ImageEditorTextValue,
	ImageEditorTool
} from './types';

interface FabricAdapterOptions extends Omit<PageSceneOptions, 'scale'> {
	readOnly: boolean;
	/** How large the page shows on screen. The canvas gets that many pixels and never more. */
	zoom?: number;
	selectionColor?: string;
	handleColor?: string;
	onSelection(ids: string[]): void;
	onPointerActive?(active: boolean): void;
	onTransform(id: string, updates: Partial<ImageEditorLayer['transform']>): void;
	onAltDuplicate?(entries: TransformEntry[]): void;
	onTextChange(id: string, text: string, edit?: ImageEditorTextEdit): ImageEditorTextValue | void;
	onTextSelectionChange?(id: string, start: number, end: number): void;
	onTextEditingChange?(editing: boolean): void;
	onImageDimensions?(id: string, width: number, height: number): void;
	/** The image layer whose picture is being fetched, or null once every photo is drawn. */
	onImageLoading?(layerID: string | null): void;
	onRenderError?(layerID: string): void;
	onRender?(canvas: HTMLCanvasElement, pageID: string): void;
}

interface TransformEntry {
	id: string;
	transform: ImageEditorLayer['transform'];
}

const ROTATION_SNAP_ANGLE = 15;
/** A zoom gesture stretches the canvas; its pixels follow once the gesture rests. */
const ZOOM_SETTLE_MS = 120;
const PIXEL_IDLE_MS = 5_000;
const HANDLE_SIZE = 10;
const TOUCH_HANDLE_SIZE = 44;

function viewScale(zoom: number): number {
	return Math.max(0.01, Math.min(1, zoom * (globalThis.devicePixelRatio || 1)));
}

/** Tools that read the page's own pixels before they can do anything. */
function readsPixels(tool: ImageEditorTool): boolean {
	return ['eyedropper', 'magic_wand', 'magic_eraser', 'bucket'].includes(tool);
}

function bypassesSnapping(event: TPointerEvent): boolean {
	return event.ctrlKey || event.metaKey;
}

function constrainRotation(target: FabricObject, constrain: boolean): void {
	target.snapAngle = constrain ? ROTATION_SNAP_ANGLE : undefined;
	target.snapThreshold = constrain ? ROTATION_SNAP_ANGLE / 2 : undefined;
}

/** The open page: the scene everyone draws, plus selection, handles, text editing and snapping. */
export class OpenPostFabricAdapter extends PageScene {
	private readonly pictures = new LayerPictures(() => this.liveKernel);
	private readonly hits = new LayerHitTest(() => ({
		fabric: this.fabric,
		tree: this.tree,
		objects: this.objects
	}));
	private readonly snap = new SnapGuides(() => ({
		fabric: this.fabric,
		canvas: this.liveCanvas,
		...this.pageDimensions
	}));
	private readonly photos = new LivePhotos({
		load: (layer, level, signal) => this.loadLayerPhoto(layer, level, signal),
		onReady: (layerID, mediaID, photo) => this.receivePhoto(layerID, mediaID, photo),
		onChange: () => this.reportLoading()
	});
	private readonly textInput = new TextInputCapture();
	private readonly listeners = new AbortController();
	private pixelPage: FullResolutionPage | null = null;
	private pixelTimer?: ReturnType<typeof setTimeout>;
	private desiredSelectionIDs: string[] = [];
	private pendingTextEditingID = '';
	private restoringSelection = false;
	private comparison = { page: false, layerIDs: new Set<string>() };
	private readOnly: boolean;
	private tool: ImageEditorTool = 'select';
	private zoom: number;
	private zoomTimer?: ReturnType<typeof setTimeout>;
	private altDuplicatePending = false;
	private altGhost: { object: FabricObject; layerIDs: string[] } | null = null;

	constructor(private readonly live: FabricAdapterOptions) {
		super({ ...live, scale: viewScale(live.zoom ?? 1) });
		this.zoom = live.zoom ?? 1;
		this.readOnly = live.readOnly;
	}

	override async mount(): Promise<void> {
		this.element.addEventListener('contextrestored', this.restore, {
			signal: this.listeners.signal
		});
		await super.mount();
	}

	override dispose(): void {
		clearTimeout(this.zoomTimer);
		this.listeners.abort();
		this.photos.cancel();
		this.textInput.stop();
		this.releasePixels();
		super.dispose();
		this.pictures.clear();
	}

	override getPerformanceCounters(): PageSceneCounters & LayerPictureCounters {
		return { ...super.getPerformanceCounters(), ...this.pictures.counters };
	}

	override resetPerformanceCounters(): void {
		super.resetPerformanceCounters();
		this.pictures.resetCounters();
	}

	/** Resolves once every photo on the page is drawn. */
	whenPhotosReady(): Promise<void> {
		return this.photos.whenSettled();
	}

	// View

	setZoom(zoom: number): void {
		if (zoom === this.zoom) return;
		this.zoom = zoom;
		clearTimeout(this.zoomTimer);
		this.zoomTimer = setTimeout(() => this.applyZoom(), ZOOM_SETTLE_MS);
	}

	private applyZoom(): void {
		const scale = viewScale(this.zoom);
		if (!this.canvas) return;
		const resized = scale !== this.scale;
		this.scale = scale;
		if (resized) this.resizeCanvas();
		for (const object of this.objects.values()) object.set(this.objectStyle());
		this.liveCanvas?.getActiveObject()?.set(this.objectStyle());
		this.requestPhotos();
		// Draw now: a resized canvas is empty until it is drawn.
		this.canvas.renderAll();
	}

	/** Shows the page or some layers without their color grade, to compare. */
	setColorGradeComparisonBefore(options: { page: boolean; layerIDs: readonly string[] }): void {
		const before = this.comparison;
		this.comparison = {
			page: options.page,
			layerIDs: new Set(options.layerIDs)
		};
		for (const id of new Set([...before.layerIDs, ...this.comparison.layerIDs])) {
			if (before.layerIDs.has(id) === this.comparison.layerIDs.has(id)) continue;
			const object = this.objects.get(id);
			const layer = this.drawnLayers.get(id);
			if (!object || !layer) continue;
			object.__imageEditorPhoto?.update(layer, this.isUngraded(id));
			this.pictures.invalidate(object);
		}
		this.canvas?.requestRenderAll();
	}

	protected override isUngraded(layerID: string): boolean {
		return this.comparison.layerIDs.has(layerID);
	}

	protected override get pageUngraded(): boolean {
		return this.comparison.page;
	}

	private restore = (): void => {
		// Everything drawn from the lost graphics context is gone, decoded photos included.
		photoLevels.clear();
		this.pictures.clear();
		void this.render(this.document, this.page);
	};

	// Document

	/** Takes over a document whose change was made on this canvas, so there is nothing to draw. */
	accept(document: ImageEditorDocument, page: ImageEditorPage): void {
		this.setPage(document, page);
		this.drawnLayers = new Map(page.layers.map((layer) => [layer.id, layer]));
	}

	/** Shows a layer as it would be, without the document changing. */
	previewImageLayer(id: string, preview?: ImageEditorLayer): void {
		const object = this.objects.get(id);
		const target = preview ?? this.tree.get(id);
		const previous = this.drawnLayers.get(id);
		if (!object || !previous || !target?.image) return;
		void this.updateLayer(previous, target, object);
		this.syncObjectOrder();
		this.canvas?.requestRenderAll();
	}

	protected override createCanvas(fabric: FabricModule): FabricCanvas {
		const canvas = createLiveCanvas(fabric, this.element, {
			pictures: this.pictures,
			draws: (object) => this.tree.get(object.__imageEditorLayerID ?? '')?.type !== 'group',
			hasPageGrade: () =>
				Boolean(
					this.page.color_grade_version === IMAGE_COLOR_GRADE_VERSION &&
					this.page.color_grade &&
					!this.pageUngraded &&
					hasEditorColorGrade(this.page.color_grade)
				),
			onError: (object) => this.failed(object.__imageEditorLayerID ?? '')
		});
		this.bindEvents(canvas);
		return canvas;
	}

	private get liveCanvas(): FabricCanvas | null {
		// SAFETY: createCanvas above always makes an interactive canvas.
		return this.canvas as FabricCanvas | null;
	}

	protected override get exact(): boolean {
		return false;
	}

	protected override get drawsWithoutPhoto(): boolean {
		return true;
	}

	protected override layerPhoto(layer: ImageEditorLayer): PhotoSource | null {
		const level = this.photoLevel(layer);
		const ready = peekPhoto(layer.image!.media_id, level);
		this.photos.request(layer, ready, level);
		return ready;
	}

	private requestPhotos(): void {
		for (const [id, object] of this.objects) {
			const layer = this.drawnLayers.get(id);
			const photo = object.__imageEditorPhoto?.photo ?? null;
			if (layer?.image && !layer.image.animation)
				this.photos.request(layer, photo, this.photoLevel(layer));
		}
	}

	private receivePhoto(layerID: string, mediaID: string, photo: PhotoSource): void {
		const layer = this.drawnLayers.get(layerID);
		const object = this.objects.get(layerID);
		if (!layer || !object || layer.image?.media_id !== mediaID) return;
		this.showPhoto(layer, object, photo);
		this.syncObjectOrder();
		this.reportDimensions(layer, photo);
		this.canvas?.requestRenderAll();
	}

	private reportDimensions(layer: ImageEditorLayer, photo: PhotoSource): void {
		if (layer.image?.intrinsic_pending)
			this.live.onImageDimensions?.(layer.id, photo.width, photo.height);
	}

	private reportLoading(): void {
		if (this.disposed) return;
		const waiting = this.page.layers.find(
			({ id }) => this.photos.isPending(id) && !this.objects.get(id)?.__imageEditorPhoto?.photo
		);
		this.live.onImageLoading?.(waiting?.id ?? null);
	}

	protected override willDraw(reset: boolean): void {
		const canvas = this.liveCanvas;
		this.snap.endGesture();
		if (reset) {
			this.photos.cancel();
			this.pictures.clear();
			this.snap.reset();
			this.altGhost = null;
		}
		const active: FabricObject | undefined = canvas?.getActiveObject();
		// Layers inside a multiple selection are positioned relative to it. Let them go first.
		if (active && (reset || !active.__imageEditorLayerID)) canvas?.discardActiveObject();
	}

	protected override didDraw(): void {
		this.restoreSelection(this.desiredSelectionIDs);
		this.flushPendingTextEditing();
		// Layers can change size, and with it how sharp their photo has to be.
		this.requestPhotos();
		this.reportLoading();
		for (const [id, object] of this.objects) {
			const layer = this.drawnLayers.get(id);
			const photo = object.__imageEditorPhoto?.photo;
			if (layer?.image?.intrinsic_pending && photo)
				queueMicrotask(() => this.reportDimensions(layer, photo));
		}
		this.canvas?.requestRenderAll();
	}

	protected override didChangeArtwork(object: FabricObject): void {
		this.hits.forget(object);
		this.pictures.invalidate(object);
	}

	protected override didReplaceText(object: FabricObject): void {
		syncEditedText(object);
		this.textInput.forget(object);
	}

	protected override didRenderFrame(): void {
		this.live.onRender?.(this.element, this.page.id);
	}

	protected override failed(layerID: string): void {
		this.live.onRenderError?.(layerID);
	}

	protected override syncObjectOrder(): void {
		super.syncObjectOrder();
		if (!this.altGhost || !this.canvas) return;
		const { object, layerIDs } = this.altGhost;
		this.canvas.remove(object);
		const index = this.lowestIndex(layerIDs);
		if (index === null) this.altGhost = null;
		else this.canvas.insertAt(index, object);
	}

	// Interaction

	setReadOnly(readOnly: boolean): void {
		this.readOnly = readOnly;
		this.refreshInteractivity();
	}

	setInteractionTool(tool: ImageEditorTool): void {
		if (this.tool === tool) return;
		this.tool = tool;
		this.refreshInteractivity();
		if (readsPixels(tool)) void this.readPixels(() => undefined);
		else this.releasePixels();
	}

	setSnapping(enabled: boolean): void {
		this.snap.setEnabled(enabled);
	}

	setPrecisionSnapSources(
		guides: { horizontal: number[]; vertical: number[] } | undefined,
		gridSize: number
	): void {
		this.snap.setSources(guides, gridSize);
	}

	snapDocumentPoint(...args: Parameters<SnapGuides['snapPoint']>) {
		const snapped = this.snap.snapPoint(...args);
		this.canvas?.requestRenderAll();
		return snapped;
	}

	clearSnappingGuides(): void {
		this.snap.hide();
		this.canvas?.requestRenderAll();
	}

	protected override interaction(layer: ImageEditorLayer): Partial<FabricObject> {
		const locked = this.tree.isLocked(layer);
		const empty = isEmptyImageEditorPaintLayer(layer);
		const interactive = !this.readOnly && !this.selectsAreas() && !locked && !empty;
		return {
			visible: this.tree.isVisible(layer),
			selectable: interactive,
			evented: interactive,
			hasControls: !empty,
			hasBorders: !empty,
			lockMovementX: locked,
			lockMovementY: locked,
			lockRotation: locked,
			lockScalingX: locked,
			lockScalingY: locked
		};
	}

	/** Handles keep one size on screen, whatever the page's size and zoom. */
	protected override objectStyle(): Partial<FabricObject> {
		const pixel = this.scale / Math.max(0.01, this.zoom);
		const { selectionColor = '#f97316', handleColor = '#ffffff' } = this.live;
		return {
			transparentCorners: false,
			cornerColor: selectionColor || '#f97316',
			cornerStrokeColor: handleColor || '#ffffff',
			borderColor: selectionColor || '#f97316',
			borderScaleFactor: pixel,
			cornerSize: HANDLE_SIZE * pixel,
			touchCornerSize: TOUCH_HANDLE_SIZE * pixel,
			padding: pixel
		};
	}

	private selectsAreas(): boolean {
		return this.tool === 'crop' || this.tool === 'eyedropper' || isPixelTool(this.tool);
	}

	private refreshInteractivity(): void {
		const canvas = this.liveCanvas;
		if (!canvas) return;
		const areas = this.selectsAreas();
		const text = this.tool === 'text';
		canvas.defaultCursor = areas ? 'crosshair' : text ? 'text' : 'default';
		canvas.hoverCursor = areas ? 'crosshair' : text ? 'text' : 'move';
		for (const layer of this.page.layers) {
			const { selectable, evented } = this.interaction(layer);
			this.objects.get(layer.id)?.set({ selectable, evented });
		}
		canvas.requestRenderAll();
	}

	// Hit tests

	layerIDsInRectangle(bounds: SelectionBounds): string[] {
		return this.hits.rootsIn(bounds);
	}

	topmostLayerIDAtPoint(point: SelectionPoint): string | null {
		return this.hits.topRootAt(point);
	}

	layerIDsAtPoint(point: SelectionPoint): string[] {
		return this.hits.rootsAt(point);
	}

	lockedLayerIDAtPoint(point: SelectionPoint): string | null {
		const layer = this.hits.lockedLayerAt(point);
		return layer && this.tree.rootID(layer);
	}

	/** The topmost visible, locked, non-group layer painted at a point. */
	lockedLeafLayerIDAtPoint(point: SelectionPoint): string | null {
		return this.hits.lockedLayerAt(point)?.id ?? null;
	}

	magicLayerIDsAtPoint(point: SelectionPoint, tolerance: number): string[] {
		return this.hits.similarRootsAt(point, tolerance);
	}

	hasInteractiveTarget(event: PointerEvent): boolean {
		if (this.readOnly || this.tool !== 'select') return false;
		return Boolean(this.liveCanvas?.findTarget(event).target);
	}

	// Pixels

	/** Reads the page's own pixels as soon as they are drawn. Null when the page was closed. */
	async readPixels<Result>(read: (page: FullResolutionPage) => Result): Promise<Result | null> {
		if (this.disposed) return null;
		const page = (this.pixelPage ??= new FullResolutionPage(this.document, this.page));
		await page.show(this.document, this.page);
		if (this.pixelPage !== page) return null;
		// Alt samples a color from any brush, and moves on to the next one within moments.
		clearTimeout(this.pixelTimer);
		if (!readsPixels(this.tool))
			this.pixelTimer = setTimeout(() => this.releasePixels(), PIXEL_IDLE_MS);
		return read(page);
	}

	/** The same, for a pointer that cannot wait. Null while the pixels are being drawn. */
	readPixelsNow<Result>(read: (page: FullResolutionPage) => Result): Result | null {
		if (!this.pixelPage?.isReady(this.document, this.page)) return null;
		return read(this.pixelPage);
	}

	private releasePixels(): void {
		clearTimeout(this.pixelTimer);
		this.pixelPage?.dispose();
		this.pixelPage = null;
	}

	/** How tall a layer came out on the page. Text can be taller than its saved box. */
	drawnHeight(id: string): number | null {
		return this.objects.get(id)?.getScaledHeight() ?? null;
	}

	/** Roughly what the screen shows around a page point, at no cost. */
	sampleView(point: SelectionPoint, radius: number): ImageEditorPixelGrid | null {
		if (!this.canvas) return null;
		const size = radius * 2 + 1;
		const image = this.canvas
			.getContext()
			.getImageData(
				Math.floor(point.x * this.scale) - radius,
				Math.floor(point.y * this.scale) - radius,
				size,
				size
			);
		return imageEditorPixelGrid(image, { x: radius, y: radius }, radius);
	}

	projectPixelMaskToLayer(
		id: string,
		mask: Uint8Array,
		documentWidth: number,
		documentHeight: number
	): { width: number; height: number; data: Uint8Array } | null {
		const object = this.objects.get(id);
		if (!object || !this.fabric) return null;
		const width = Math.max(1, Math.round(object.width ?? 1));
		const height = Math.max(1, Math.round(object.height ?? 1));
		const canvas = globalThis.document.createElement('canvas');
		canvas.width = width;
		canvas.height = height;
		const context = canvas.getContext('2d', { willReadFrequently: true });
		if (!context) return null;
		const [a, b, c, d, e, f] = this.fabric.util.invertTransform(object.calcTransformMatrix());
		context.setTransform(a, b, c, d, e + width / 2, f + height / 2);
		context.fillStyle = '#ffffff';
		for (const span of pixelMaskToSpans(mask, documentWidth, documentHeight))
			context.fillRect(span.x, span.y, span.width, 1);
		const pixels = context.getImageData(0, 0, width, height).data;
		const data = new Uint8Array(width * height);
		for (let index = 0; index < data.length; index++)
			if (pixels[index * 4 + 3] >= 8) data[index] = 1;
		return { width, height, data };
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
		const object = this.objects.get(id);
		const { fabric } = this;
		if (!object || !fabric || points.length === 0) return null;
		const local = points.map((point) => pointInObject(fabric, object, point));
		return {
			sourceWidth: local[0].width,
			sourceHeight: local[0].height,
			points: local.map(({ point }) => point),
			size: size / Math.max(0.01, local[0].scale)
		};
	}

	// Selection

	setSelection(ids: string[]): void {
		this.desiredSelectionIDs = [...ids];
		if (!this.drawing) this.restoreSelection(ids);
	}

	private restoreSelection(ids: string[]): void {
		const canvas = this.liveCanvas;
		if (!canvas || !this.fabric) return;
		const wanted = ids.flatMap((id) => this.objects.get(id) ?? []);
		const active = canvas.getActiveObjects();
		if (active.length === wanted.length && active.every((object, i) => object === wanted[i]))
			return;
		this.restoringSelection = true;
		canvas.discardActiveObject();
		if (wanted.length === 1) canvas.setActiveObject(wanted[0]);
		else if (wanted.length > 1)
			canvas.setActiveObject(
				new this.fabric.ActiveSelection(wanted, {
					canvas,
					...this.objectStyle()
				})
			);
		canvas.requestRenderAll();
		this.restoringSelection = false;
	}

	private emitSelection(): void {
		if (this.drawing || this.restoringSelection) return;
		const active: FabricObject | undefined = this.liveCanvas?.getActiveObject();
		if (active && !active.__imageEditorLayerID) active.set(this.objectStyle());
		const objects = imageEditorFabricObjects(this.liveCanvas?.getActiveObjects() ?? []);
		this.desiredSelectionIDs = objects.flatMap((object) => object.__imageEditorLayerID ?? []);
		this.live.onSelection(this.desiredSelectionIDs);
	}

	// Transforms

	private bindEvents(canvas: FabricCanvas): void {
		canvas.on('mouse:down:before', ({ e, target }) => {
			this.live.onPointerActive?.(true);
			this.altDuplicatePending = this.startsDuplicate(e) && Boolean(target);
		});
		canvas.on('mouse:move:before', ({ e, transform }) => {
			if (transform?.action !== 'rotate') return;
			constrainRotation(
				transform.target,
				this.snap.isEnabled && !bypassesSnapping(e) && e.shiftKey
			);
		});
		canvas.on('mouse:down', ({ e, target }) => {
			if (!target || !this.startsDuplicate(e)) return;
			this.altDuplicatePending = true;
			this.createAltGhost(target);
		});
		canvas.on('mouse:up', () => {
			this.live.onPointerActive?.(false);
			this.snap.endGesture();
			const active = canvas.getActiveObject();
			if (active) constrainRotation(active, false);
			// Pictures stretched by the gesture are drawn again at their final place.
			canvas.requestRenderAll();
			queueMicrotask(() => {
				this.clearAltGhost();
				this.altDuplicatePending = false;
			});
		});
		canvas.on('selection:created', () => this.emitSelection());
		canvas.on('selection:updated', () => this.emitSelection());
		canvas.on('selection:cleared', () => this.emitSelection());
		canvas.on('object:moving', ({ e, target }) => {
			this.snap.snapMove(target, bypassesSnapping(e));
			this.followTarget(target);
		});
		canvas.on('object:scaling', ({ e, target, transform }) => {
			const corner = transform?.corner ?? target.__corner ?? '';
			this.snap.snapResize(target, corner, bypassesSnapping(e));
			this.followTarget(target);
		});
		canvas.on('object:rotating', ({ target }) => this.followTarget(target));
		canvas.on('object:modified', ({ e, target }) => {
			this.snap.endGesture();
			this.snap.hide();
			if (this.tool === 'select' && (this.altDuplicatePending || e?.altKey)) {
				this.clearAltGhost();
				this.altDuplicatePending = false;
				this.live.onAltDuplicate?.(this.transformEntries(target));
			} else if (!this.drawing) {
				for (const { id, transform } of this.transformEntries(target))
					this.live.onTransform(id, transform);
			}
		});
		canvas.on('text:changed', ({ target }) => this.emitTextChange(target));
		canvas.on('text:selection:changed', ({ target }) => this.emitTextRange(target));
		canvas.on('text:editing:entered', ({ target }) => {
			if (isEditableFabricText(target)) this.textInput.start(target);
			this.live.onTextEditingChange?.(true);
		});
		canvas.on('text:editing:exited', () => {
			this.textInput.stop();
			this.live.onTextEditingChange?.(false);
		});
	}

	private startsDuplicate(event: TPointerEvent): boolean {
		const primary = 'button' in event && event.button === 0;
		return this.tool === 'select' && primary && event.altKey;
	}

	/** Moves strokes and inner shadows along with the layers being dragged. */
	private followTarget(target: FabricObject): void {
		for (const object of targetObjects(target)) {
			const layer = this.tree.get(object.__imageEditorLayerID!);
			if (layer) this.placeDecorations(layer, object);
		}
	}

	private transformEntries(target: FabricObject): TransformEntry[] {
		if (!target.__imageEditorLayerID) {
			return targetObjects(target).map((object) => ({
				id: object.__imageEditorLayerID!,
				transform: imageEditorTransformFromCenterDecomposition(
					object.width ?? 1,
					object.height ?? 1,
					this.fabric!.util.qrDecompose(object.calcTransformMatrix()),
					object.strokeWidth ?? 0
				)
			}));
		}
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

	/** An alt-drag leaves the original visible where it was. */
	private createAltGhost(target: FabricObject): void {
		this.clearAltGhost();
		if (!this.fabric || !this.canvas) return;
		const layerIDs = targetObjects(target).map((object) => object.__imageEditorLayerID!);
		const index = this.lowestIndex(layerIDs);
		if (index === null) return;
		const { left, top } = target.getBoundingRect();
		const ghost: FabricObject = new this.fabric.FabricImage(
			target.toCanvasElement({
				multiplier: this.scale,
				enableRetinaScaling: false
			}),
			{
				left,
				top,
				scaleX: 1 / this.scale,
				scaleY: 1 / this.scale,
				originX: 'left',
				originY: 'top',
				selectable: false,
				evented: false,
				opacity: target.opacity,
				excludeFromExport: true
			}
		);
		this.canvas.insertAt(index, ghost);
		this.altGhost = { object: ghost, layerIDs };
		this.canvas.requestRenderAll();
	}

	private clearAltGhost(): void {
		if (!this.altGhost) return;
		this.canvas?.remove(this.altGhost.object);
		this.altGhost = null;
		this.canvas?.requestRenderAll();
	}

	private lowestIndex(layerIDs: readonly string[]): number | null {
		const stacked = this.canvas?.getObjects() ?? [];
		const indices = layerIDs.flatMap((id) => {
			const object = this.objects.get(id);
			const index = object ? stacked.indexOf(object) : -1;
			return index < 0 ? [] : [index];
		});
		return indices.length > 0 ? Math.min(...indices) : null;
	}

	// Text

	enterTextEditing(id: string): void {
		if (this.readOnly) return;
		this.pendingTextEditingID = id;
		this.flushPendingTextEditing();
	}

	/** The layer may still have to be drawn when editing is asked for. */
	private flushPendingTextEditing(): void {
		const canvas = this.liveCanvas;
		const object = this.objects.get(this.pendingTextEditingID);
		if (!canvas || !object || !isEditableFabricText(object)) return;
		this.pendingTextEditingID = '';
		canvas.setActiveObject(object);
		if (!object.isEditing) {
			object.enterEditing();
			object.selectAll?.();
		}
		canvas.requestRenderAll();
	}

	/**
	 * Text tool click on an existing text layer: start editing it with the caret at the
	 * pointer. Returns false when the pointer is not over an editable text layer.
	 */
	editTextAtPointer(event: PointerEvent): boolean {
		const canvas = this.liveCanvas;
		if (this.readOnly || !canvas) return false;
		const { target }: { target?: FabricObject } = canvas.findTarget(event);
		const layer = this.tree.get(target?.__imageEditorLayerID ?? '');
		if (!target || layer?.type !== 'text' || this.tree.isLocked(layer)) return false;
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

	private emitTextRange(target?: FabricObject): void {
		if (target && isEditableFabricText(target) && target.__imageEditorLayerID)
			this.live.onTextSelectionChange?.(
				target.__imageEditorLayerID,
				target.selectionStart,
				target.selectionEnd
			);
	}

	private emitTextChange(target?: FabricObject): void {
		const layerID = target?.__imageEditorLayerID;
		if (!layerID || this.drawing || !isEditableFabricText(target)) return;
		const value = this.live.onTextChange(layerID, target.text, this.textInput.take(target));
		const layer = this.tree.get(layerID);
		if (value) applyTextRuns(target, value);
		this.emitTextRange(target);
		if (!layer) return;
		if (value && layer.text?.curve) void this.redrawTypedCurve(target, { ...layer, text: value });
		else this.redrawDecorations(layer, target);
	}

	private async redrawTypedCurve(object: FabricObject, typed: ImageEditorLayer): Promise<void> {
		try {
			const drawn = await this.curvedText.refresh(object, typed, this.drawSignal);
			const layer = this.tree.get(typed.id);
			if (!drawn || this.disposed || !layer || this.objects.get(typed.id) !== object) return;
			this.redrawDecorations(layer, object);
			this.canvas?.requestRenderAll();
		} catch {
			this.failed(typed.id);
		}
	}

	/** Typing is accepted without drawing the document again, which keeps the caret in place. */
	private redrawDecorations(layer: ImageEditorLayer, object: FabricObject): void {
		if (!layer.effects?.stroke && !layer.effects?.inner_shadow) return;
		this.refreshDecorations(layer, object);
		this.syncObjectOrder();
		this.canvas?.requestRenderAll();
	}

	/**
	 * Fabric widens a word-wrapped text box to fit its longest word. Save that width,
	 * growing around the alignment edge, so selection, alignment and export match the canvas.
	 */
	protected override didMeasureText(object: FabricObject, layer: ImageEditorLayer): void {
		const { text, transform } = layer;
		if (this.readOnly || !text || text.wrap === 'character') return;
		if (text.curve && text.curve.type !== 'none') return;
		const width = object.width ?? 0;
		const extra = width - transform.width;
		if (extra <= 0.5) return;
		const shift =
			transform.rotation !== 0
				? 0
				: text.align === 'center'
					? extra / 2
					: text.align === 'right'
						? extra
						: 0;
		const x = transform.x - shift;
		const height = Math.max(transform.height, object.height ?? 0);
		// Report after the current sync finishes; the editor then syncs the saved size back.
		queueMicrotask(() => {
			if (!this.disposed) this.live.onTransform(layer.id, { x, width, height });
		});
	}
}

/** The layers a gesture moves: one, or everything in a multiple selection. */
function targetObjects(target: FabricObject): FabricObject[] {
	if (target.__imageEditorLayerID) return [target];
	if (!isFabricObjectCollection(target)) return [];
	return imageEditorFabricObjects(target.getObjects()).filter(
		(object) => object.__imageEditorLayerID
	);
}
