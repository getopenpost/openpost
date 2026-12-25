import { hasEditorColorGrade, IMAGE_COLOR_GRADE_VERSION } from '#lib/editor-color-grade/model.ts';
import { CurvedTextObjects } from './curved-text-objects';
import { imageEditorLayerRenderOrder, imageEditorPageBackground } from './document';
import type { FabricModule, FabricObject, FabricStaticCanvas } from './fabric-types';
import { GifFrames } from './gif-frames';
import { ImagePixelRenderer } from './image-pixels';
import type { LivePixelKernel } from './live-pixel-kernel';
import { createLayerDecorations, placeLayerDecorations } from './layer-decorations';
import { applyLayerCompositing, applyLayerMask } from './layer-effects';
import {
	animationEqual,
	layerArtworkEqual,
	layerDecorationNeedsRebuild,
	pageBackgroundEqual,
	paintEqual,
	textCurveEqual
} from './layer-equality';
import {
	createGradientBackground,
	createLayerObject,
	createPhotoBackground,
	pageBackgroundColor,
	photoFrame,
	updateLayerObject
} from './layer-objects';
import { LayerPhoto } from './layer-photo';
import { LayerTree } from './layer-tree';
import { imageEditorPageDimensions } from './page-dimensions';
import { loadPhoto, photoLevel, type PhotoSource } from './photo-source';
import { TextFontLoader } from './text-font-loader';
import type { ImageEditorDocument, ImageEditorLayer, ImageEditorPage } from './types';

export interface PageSceneOptions {
	canvas: HTMLCanvasElement;
	document: ImageEditorDocument;
	page: ImageEditorPage;
	/** Canvas pixels per page pixel. At 1 every photo keeps all its detail, as exports need. */
	scale?: number;
	signal?: AbortSignal;
	onMissingMedia?(mediaID: string, layerID?: string): void;
}

export interface PageSceneCounters {
	renders: number;
	objectRebuilds: number;
	objectUpdates: number;
	decorationRebuilds: number;
	orderSyncs: number;
}

function newCounters(): PageSceneCounters {
	return {
		renders: 0,
		objectRebuilds: 0,
		objectUpdates: 0,
		decorationRebuilds: 0,
		orderSyncs: 0
	};
}

/** Draws one page on a canvas and keeps it up to date. Exports, thumbnails and tools read it. */
export class PageScene {
	protected fabric: FabricModule | null = null;
	protected canvas: FabricStaticCanvas | null = null;
	protected readonly element: HTMLCanvasElement;
	protected document: ImageEditorDocument;
	protected page: ImageEditorPage;
	protected tree: LayerTree;
	protected scale: number;
	protected readonly objects = new Map<string, FabricObject>();
	protected readonly decorations = new Map<string, FabricObject[]>();
	/** Each layer as it was when its objects were last brought up to date. */
	protected drawnLayers = new Map<string, ImageEditorLayer>();
	protected readonly curvedText: CurvedTextObjects;
	protected drawing = false;
	protected disposed = false;
	private pixels: ImagePixelRenderer | null = null;
	private fonts: TextFontLoader | null = null;
	private readonly gifs = new GifFrames();
	private readonly gifFrames = new WeakMap<FabricObject, number>();
	private background: FabricObject | null = null;
	private drawnBackground: ReturnType<typeof imageEditorPageBackground> | null = null;
	private sequence = 0;
	private drawAbort = new AbortController();
	private signal?: AbortSignal;
	private counters = newCounters();

	constructor(private readonly options: PageSceneOptions) {
		this.element = options.canvas;
		this.document = options.document;
		this.page = options.page;
		this.tree = new LayerTree(options.page.layers);
		this.scale = Math.max(0.01, options.scale ?? 1);
		this.signal = options.signal;
		this.curvedText = new CurvedTextObjects((assetID, layerID) =>
			options.onMissingMedia?.(assetID, layerID)
		);
	}

	async mount(): Promise<void> {
		const fabric = await import('fabric');
		if (this.disposed || this.signal?.aborted) return;
		this.fabric = fabric;
		this.pixels = new ImagePixelRenderer(fabric);
		this.fonts = new TextFontLoader(fabric);
		this.canvas = this.createCanvas(fabric);
		this.canvas.on('after:render', this.finishFrame);
		await this.draw(this.document, this.page, true);
	}

	/** Draws the page again from nothing. */
	render(document: ImageEditorDocument, page: ImageEditorPage): Promise<void> {
		return this.draw(document, page, true);
	}

	async sync(
		document: ImageEditorDocument,
		page: ImageEditorPage,
		animation?: {
			timeMs: number;
			frameOverrides?: Readonly<Record<string, number>>;
		}
	): Promise<void> {
		if (animation) this.gifs.show(animation.timeMs, animation.frameOverrides);
		if (!this.canvas) return;
		const next = imageEditorPageDimensions(document, page);
		const { width, height } = this.pageDimensions;
		this.gifs.retainOnly(page);
		await this.draw(
			document,
			page,
			page.id !== this.page.id || next.width !== width || next.height !== height
		);
	}

	dispose(): void {
		this.disposed = true;
		this.sequence += 1;
		this.drawAbort.abort();
		this.gifs.clear();
		this.canvas?.off('after:render', this.finishFrame);
		this.forgetObjects();
		this.canvas?.dispose();
		this.pixels?.dispose();
		this.pixels = null;
		this.canvas = null;
		this.fabric = null;
	}

	setSignal(signal?: AbortSignal): void {
		this.signal = signal;
	}

	getPerformanceCounters(): PageSceneCounters {
		return { ...this.counters };
	}

	resetPerformanceCounters(): void {
		this.counters = newCounters();
	}

	protected get pageDimensions(): { width: number; height: number } {
		return imageEditorPageDimensions(this.document, this.page);
	}

	/** Whether photos draw from all their pixels. */
	protected get exact(): boolean {
		return this.scale === 1;
	}

	protected get liveKernel(): LivePixelKernel | null {
		return this.pixels?.liveKernel ?? null;
	}

	protected createCanvas(fabric: FabricModule): FabricStaticCanvas {
		return new fabric.StaticCanvas(this.element, {
			renderOnAddRemove: false,
			enableRetinaScaling: false
		});
	}

	protected resizeCanvas(): void {
		if (!this.canvas) return;
		const { width, height } = this.pageDimensions;
		this.canvas.setDimensions({
			width: Math.max(1, Math.round(width * this.scale)),
			height: Math.max(1, Math.round(height * this.scale))
		});
		// Resizing asks for a frame of its own, which would only show the page half drawn.
		this.canvas.cancelRequestedRender();
		this.canvas.setZoom(this.scale);
	}

	protected setPage(document: ImageEditorDocument, page: ImageEditorPage): void {
		this.document = document;
		this.page = page;
		this.tree = new LayerTree(page.layers);
	}

	/** The photo to draw now. A page that is only read waits for all of them. */
	protected layerPhoto(layer: ImageEditorLayer): Promise<PhotoSource | null> | PhotoSource | null {
		return this.loadLayerPhoto(layer, this.photoLevel(layer), this.drawSignal);
	}

	protected photoLevel(layer: ImageEditorLayer): number {
		const { image, transform } = layer;
		if (this.exact || !image || image.intrinsic_pending) return 0;
		const { source_width: width, source_height: height, crop } = image;
		if (!(width > 0 && height > 0)) return 0;
		const shown = Math.max(
			transform.width / (width * Math.max(0.01, crop.width)),
			transform.height / (height * Math.max(0.01, crop.height))
		);
		return photoLevel({ width, height }, shown * this.scale);
	}

	protected async loadLayerPhoto(
		layer: ImageEditorLayer,
		level: number,
		signal: AbortSignal
	): Promise<PhotoSource | null> {
		const mediaID = layer.image!.media_id;
		try {
			signal.throwIfAborted();
			return await loadPhoto(mediaID, level, signal);
		} catch {
			if (!signal.aborted) this.options.onMissingMedia?.(mediaID, layer.id);
			return null;
		}
	}

	/** What the pointer can do with a layer's object. */
	protected interaction(layer: ImageEditorLayer): Partial<FabricObject> {
		return {
			visible: this.tree.isVisible(layer),
			selectable: false,
			evented: false
		};
	}

	protected objectStyle(): Partial<FabricObject> {
		return {};
	}

	protected isUngraded(_layerID: string): boolean {
		return false;
	}

	protected get pageUngraded(): boolean {
		return false;
	}

	protected willDraw(_reset: boolean): void {}

	protected didDraw(): void {
		this.canvas?.renderAll();
	}

	protected didChangeArtwork(_object: FabricObject, _layer: ImageEditorLayer): void {}

	protected didMeasureText(_object: FabricObject, _layer: ImageEditorLayer): void {}

	protected didReplaceText(_object: FabricObject): void {}

	protected didRenderFrame(): void {}

	protected failed(layerID: string): void {
		throw new Error(`Drawing failed for ${layerID}.`);
	}

	/** Gives a layer's object the photo it was waiting for, or a sharper copy of it. */
	protected showPhoto(layer: ImageEditorLayer, object: FabricObject, photo: PhotoSource): void {
		const { __imageEditorPhoto: drawn } = object;
		if (!drawn || !this.fabric) return;
		drawn.setPhoto(photo);
		object.set(photoFrame(drawn.update(layer, this.isUngraded(layer.id))));
		applyLayerMask(this.fabric, object, layer);
		object.setCoords();
		this.didChangeArtwork(object, layer);
		this.refreshDecorations(layer, object);
	}

	protected refreshDecorations(layer: ImageEditorLayer, object: FabricObject): void {
		if (!this.canvas || !this.fabric) return;
		this.canvas.remove(...(this.decorations.get(layer.id) ?? []));
		this.decorations.delete(layer.id);
		const visible = this.tree.isVisible(layer);
		const decorations = createLayerDecorations(this.fabric, layer, object, visible);
		if (decorations.length === 0) return;
		this.counters.decorationRebuilds += 1;
		this.decorations.set(layer.id, decorations);
		this.canvas.add(...decorations);
	}

	protected placeDecorations(layer: ImageEditorLayer, object: FabricObject): void {
		const decorations = this.decorations.get(layer.id);
		if (decorations && this.fabric)
			placeLayerDecorations(this.fabric, decorations, layer, object, this.tree.isVisible(layer));
	}

	protected syncObjectOrder(): void {
		if (!this.canvas) return;
		const desired = this.background ? [this.background] : [];
		for (const layer of imageEditorLayerRenderOrder(this.page.layers)) {
			const object = this.objects.get(layer.id);
			if (object) desired.push(object, ...(this.decorations.get(layer.id) ?? []));
		}
		const current = this.canvas.getObjects();
		if (desired.every((object, index) => object === current[index])) return;
		this.counters.orderSyncs += 1;
		for (const [index, object] of desired.entries())
			if (this.canvas.item(index) !== object) this.canvas.moveObjectTo(object, index);
	}

	protected get drawSignal(): AbortSignal {
		return this.signal
			? AbortSignal.any([this.signal, this.drawAbort.signal])
			: this.drawAbort.signal;
	}

	private async draw(
		document: ImageEditorDocument,
		page: ImageEditorPage,
		reset: boolean
	): Promise<void> {
		if (!this.canvas || !this.fabric) return;
		const sequence = ++this.sequence;
		this.drawAbort.abort();
		this.drawAbort = new AbortController();
		this.setPage(document, page);
		this.drawing = true;
		try {
			this.willDraw(reset);
			if (reset) {
				this.forgetObjects();
				this.canvas.clear();
				this.resizeCanvas();
			}
			const assets = this.loadAssets(page);
			await this.drawBackground(page, sequence);
			if (sequence !== this.sequence) return;
			for (const id of this.objects.keys()) if (!this.tree.has(id)) this.removeLayer(id);
			for (const layer of imageEditorLayerRenderOrder(page.layers)) {
				const pending = this.drawLayer(layer, assets, sequence);
				if (pending) await pending;
				if (sequence !== this.sequence) return;
			}
			this.syncObjectOrder();
			this.didDraw();
		} finally {
			if (sequence === this.sequence) this.drawing = false;
		}
	}

	/** Starts everything new layers wait for at once; they are then drawn in order. */
	private loadAssets(page: ImageEditorPage): Map<string, Promise<PhotoSource | null>> {
		const photos = new Map<string, Promise<PhotoSource | null>>();
		for (const layer of page.layers) {
			const object = this.objects.get(layer.id);
			const previous = this.drawnLayers.get(layer.id);
			if (object && previous && !needsNewObject(previous, layer)) continue;
			if (layer.image && !layer.image.animation) {
				const photo = Promise.resolve(this.layerPhoto(layer));
				// Whoever draws the layer handles its failure; drawing can stop before reaching it.
				photo.catch(() => undefined);
				photos.set(layer.id, photo);
			} else if (layer.text) void this.fonts?.load(layer.text, this.drawSignal);
		}
		return photos;
	}

	private drawLayer(
		layer: ImageEditorLayer,
		photos: ReadonlyMap<string, Promise<PhotoSource | null>>,
		sequence: number
	): Promise<void> | void {
		const object = this.objects.get(layer.id);
		const previous = this.drawnLayers.get(layer.id);
		if (!object || !previous || needsNewObject(previous, layer))
			return this.replaceLayer(layer, photos.get(layer.id), sequence);
		if (layer.image?.animation && this.gifFrames.get(object) !== this.gifs.sourceIndex(layer))
			return this.showGifFrame(layer, object, sequence);
		if (previous !== layer) return this.updateLayer(previous, layer, object, sequence);
		if (this.curvedText.needsRefresh(object)) return this.refreshCurve(layer, object, sequence);
		// Ancestor edits change inherited flags without changing the child artwork.
		const interaction = this.interaction(layer);
		if (interactionChanged(object, interaction)) object.set(interaction);
		for (const decoration of this.decorations.get(layer.id) ?? [])
			if (decoration.visible !== interaction.visible)
				decoration.set({ visible: interaction.visible });
	}

	private async replaceLayer(
		layer: ImageEditorLayer,
		photo: Promise<PhotoSource | null> | undefined,
		sequence: number
	): Promise<void> {
		const replacement = await this.createObject(layer, photo);
		if (sequence !== this.sequence) return;
		this.removeLayer(layer.id);
		if (!replacement) return;
		this.counters.objectRebuilds += 1;
		this.objects.set(layer.id, replacement);
		this.drawnLayers.set(layer.id, layer);
		this.canvas!.add(replacement);
		this.refreshDecorations(layer, replacement);
	}

	private async createObject(
		layer: ImageEditorLayer,
		pendingPhoto: Promise<PhotoSource | null> | undefined
	): Promise<FabricObject | null> {
		const { fabric, pixels, drawSignal: signal } = this;
		if (!fabric || !pixels) return null;
		let photo: LayerPhoto | undefined;
		let frame: number | undefined;
		if (layer.image) {
			let source: PhotoSource | null;
			if (layer.image.animation) {
				frame = this.gifs.sourceIndex(layer);
				source = await this.gifs.load(layer, signal);
			} else source = (await pendingPhoto) ?? null;
			if (signal.aborted || (!source && !this.drawsWithoutPhoto)) return null;
			photo = new LayerPhoto(pixels, layer, this.exact);
			photo.setPhoto(source);
		}
		if (layer.text) {
			const found = await this.fonts!.load(layer.text, signal);
			if (signal.aborted) return null;
			const curved = layer.text.curve && layer.text.curve.type !== 'none';
			if (!found && layer.text.font_asset_id && !curved)
				this.options.onMissingMedia?.(layer.text.font_asset_id, layer.id);
		}
		const object = createLayerObject(fabric, layer, this.objectStyle(), photo);
		if (!object) return null;
		object.__imageEditorLayerID = layer.id;
		if (frame !== undefined) this.gifFrames.set(object, frame);
		if (photo) object.set(photoFrame(photo.update(layer, this.isUngraded(layer.id))));
		if (layer.text) {
			this.didMeasureText(object, layer);
			await this.curvedText.refresh(object, layer, signal);
			if (signal.aborted) return null;
		}
		applyLayerCompositing(fabric, object, layer);
		applyLayerMask(fabric, object, layer);
		object.set(this.interaction(layer));
		return object;
	}

	/** Pages that are edited show a layer's frame while its photo is on the way. */
	protected get drawsWithoutPhoto(): boolean {
		return false;
	}

	protected updateLayer(
		previous: ImageEditorLayer,
		layer: ImageEditorLayer,
		object: FabricObject,
		sequence = this.sequence
	): Promise<void> | void {
		if (!this.fabric) return;
		this.counters.objectUpdates += 1;
		const sameArtwork = layerArtworkEqual(previous, layer);
		const replacedText = updateLayerObject(object, layer, sameArtwork, this.isUngraded(layer.id));
		object.set(this.interaction(layer));
		applyLayerCompositing(this.fabric, object, layer);
		if (!sameArtwork) {
			applyLayerMask(this.fabric, object, layer);
			if (layer.text) this.didMeasureText(object, layer);
			if (replacedText) this.didReplaceText(object);
			this.didChangeArtwork(object, layer);
		}
		object.setCoords();
		if (layerDecorationNeedsRebuild(previous, layer)) this.refreshDecorations(layer, object);
		else this.placeDecorations(layer, object);
		this.drawnLayers.set(layer.id, layer);
		const curved = layer.text?.curve && layer.text.curve.type !== 'none';
		if (curved && (!sameArtwork || this.curvedText.needsRefresh(object)))
			return this.refreshCurve(layer, object, sequence);
	}

	private async refreshCurve(
		layer: ImageEditorLayer,
		object: FabricObject,
		sequence: number
	): Promise<void> {
		const refreshed = await this.curvedText.refresh(object, layer, this.drawSignal);
		if (!refreshed || sequence !== this.sequence) return;
		this.didChangeArtwork(object, layer);
		this.refreshDecorations(layer, object);
	}

	private async showGifFrame(
		layer: ImageEditorLayer,
		object: FabricObject,
		sequence: number
	): Promise<void> {
		const frame = this.gifs.sourceIndex(layer);
		const photo = await this.gifs.load(layer, this.drawSignal);
		if (sequence !== this.sequence) return;
		this.gifFrames.set(object, frame);
		const previous = this.drawnLayers.get(layer.id);
		if (previous && previous !== layer) void this.updateLayer(previous, layer, object, sequence);
		this.showPhoto(layer, object, photo);
	}

	private async drawBackground(page: ImageEditorPage, sequence: number): Promise<void> {
		const background = imageEditorPageBackground(page);
		if (!this.canvas || !this.fabric || pageBackgroundEqual(background, this.drawnBackground))
			return;
		let object: FabricObject | null = null;
		const size = this.pageDimensions;
		if (background.type === 'gradient' && background.gradient)
			object = createGradientBackground(this.fabric, background.gradient, size, background.opacity);
		else if (background.type === 'image' && background.image?.media_id) {
			const { media_id: mediaID, fit } = background.image;
			const photo = await this.loadBackgroundPhoto(mediaID);
			if (sequence !== this.sequence) return;
			if (photo) object = createPhotoBackground(this.fabric, photo, fit, size, background.opacity);
		}
		if (this.background) this.canvas.remove(this.background);
		this.canvas.backgroundColor = pageBackgroundColor(page);
		this.background = object;
		if (object) this.canvas.add(object);
		this.drawnBackground = background;
	}

	private async loadBackgroundPhoto(mediaID: string): Promise<PhotoSource | null> {
		const signal = this.drawSignal;
		try {
			return await loadPhoto(mediaID, 0, signal);
		} catch {
			if (!signal.aborted) this.options.onMissingMedia?.(mediaID);
			return null;
		}
	}

	protected removeLayer(id: string): void {
		const object = this.objects.get(id);
		if (!object) return;
		object.__imageEditorPhoto?.forget();
		this.canvas?.remove(object, ...(this.decorations.get(id) ?? []));
		object.dispose();
		this.objects.delete(id);
		this.decorations.delete(id);
		this.drawnLayers.delete(id);
	}

	protected forgetObjects(): void {
		for (const object of this.objects.values()) object.__imageEditorPhoto?.forget();
		this.objects.clear();
		this.decorations.clear();
		this.drawnLayers.clear();
		this.background = null;
		this.drawnBackground = null;
		this.pixels?.releaseLive();
	}

	private finishFrame = (): void => {
		this.counters.renders += 1;
		const { color_grade_version: version, color_grade: grade } = this.page;
		if (
			version === IMAGE_COLOR_GRADE_VERSION &&
			grade &&
			!this.pageUngraded &&
			hasEditorColorGrade(grade) &&
			!this.pixels?.gradeCanvas(this.element, grade, !this.exact)
		)
			this.failed(this.page.id);
		this.didRenderFrame();
	};
}

function interactionChanged(object: FabricObject, next: Partial<FabricObject>): boolean {
	return (
		(next.visible !== undefined && object.visible !== next.visible) ||
		(next.selectable !== undefined && object.selectable !== next.selectable) ||
		(next.evented !== undefined && object.evented !== next.evented) ||
		(next.hasControls !== undefined && object.hasControls !== next.hasControls) ||
		(next.hasBorders !== undefined && object.hasBorders !== next.hasBorders) ||
		(next.lockMovementX !== undefined && object.lockMovementX !== next.lockMovementX) ||
		(next.lockMovementY !== undefined && object.lockMovementY !== next.lockMovementY) ||
		(next.lockRotation !== undefined && object.lockRotation !== next.lockRotation) ||
		(next.lockScalingX !== undefined && object.lockScalingX !== next.lockScalingX) ||
		(next.lockScalingY !== undefined && object.lockScalingY !== next.lockScalingY)
	);
}

function needsNewObject(previous: ImageEditorLayer, next: ImageEditorLayer): boolean {
	if (previous.type !== next.type) return true;
	if (next.type === 'shape') return previous.shape?.kind !== next.shape?.kind;
	if (next.type === 'paint') return !paintEqual(previous.paint, next.paint);
	if (next.type === 'image')
		return (
			previous.image?.media_id !== next.image?.media_id ||
			!animationEqual(previous.image?.animation, next.image?.animation)
		);
	if (next.type !== 'text' || !next.text || !previous.text) return false;
	const before = previous.text;
	const after = next.text;
	if (!textCurveEqual(before.curve, after.curve) || before.font_asset_id !== after.font_asset_id)
		return true;
	const curveMoved =
		previous.transform.width !== next.transform.width ||
		previous.transform.height !== next.transform.height;
	if (after.curve && after.curve.type !== 'none' && curveMoved) return true;
	return (
		Boolean(after.font_asset_id) &&
		(before.font_family !== after.font_family ||
			before.font_weight !== after.font_weight ||
			before.font_style !== after.font_style)
	);
}
