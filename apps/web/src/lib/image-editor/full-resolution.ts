import type { FabricObject } from './fabric-types';
import { pointInObject } from './layer-hit-test';
import { PageScene } from './page-scene';
import { imageEditorPixelGrid, type ImageEditorPixelGrid } from './pixel-grid';
import type { SelectionPoint } from './selection';
import type { ImageEditorDocument, ImageEditorPage } from './types';

/**
 * The page at its own size, for tools that read pixels. The live canvas only has what the screen
 * shows, so it can never answer for a color, a wand selection or an erase mask.
 */
export class FullResolutionPage extends PageScene {
	private shown: { document: ImageEditorDocument; page: ImageEditorPage } | null = null;
	private settling: Promise<void> = Promise.resolve();
	private ready = false;
	/** Whether the canvas shows some layers alone instead of the whole page. */
	private isolated = false;

	constructor(document: ImageEditorDocument, page: ImageEditorPage) {
		const canvas = globalThis.document.createElement('canvas');
		canvas.getContext('2d', { willReadFrequently: true });
		super({ canvas, document, page });
	}

	/** Resolves once the canvas shows this version of the page. */
	async show(document: ImageEditorDocument, page: ImageEditorPage): Promise<void> {
		if (!this.isShowing(document, page)) {
			const first = !this.shown;
			this.shown = { document, page };
			this.ready = false;
			this.settling = first
				? this.mount()
				: this.settling.catch(() => undefined).then(() => this.sync(document, page));
		}
		let waiting: Promise<void>;
		do {
			waiting = this.settling;
			await waiting;
		} while (waiting !== this.settling);
		this.ready = true;
	}

	isReady(document: ImageEditorDocument, page: ImageEditorPage): boolean {
		return this.ready && this.isShowing(document, page);
	}

	override dispose(): void {
		super.dispose();
		this.element.width = this.element.height = 0;
	}

	/** The pixels of some layers alone, with everything inside them. */
	rasterizeLayers(ids: readonly string[]): ImageData | null {
		if (!this.canvas || ids.length === 0) return null;
		const wanted = new Set<FabricObject>();
		for (const id of this.tree.withDescendants(ids)) {
			const object = this.objects.get(id);
			if (object) wanted.add(object);
			for (const decoration of this.decorations.get(id) ?? []) wanted.add(decoration);
		}
		const objects = this.canvas.getObjects();
		const visibility = objects.map((object) => object.visible);
		const background = this.canvas.backgroundColor;
		try {
			this.canvas.backgroundColor = 'rgba(0,0,0,0)';
			for (const object of objects) object.visible = wanted.has(object);
			this.canvas.renderAll();
			this.isolated = true;
			const { width, height } = this.element;
			return this.canvas.getContext().getImageData(0, 0, width, height);
		} finally {
			this.canvas.backgroundColor = background;
			for (const [index, object] of objects.entries()) object.visible = visibility[index];
		}
	}

	/** One for every page pixel the layer covers. */
	layerAlphaMask(id: string): Uint8Array | null {
		const rendered = this.rasterizeLayers([id]);
		if (!rendered) return null;
		const mask = new Uint8Array(rendered.width * rendered.height);
		for (let index = 0; index < mask.length; index++)
			if (rendered.data[index * 4 + 3]) mask[index] = 1;
		return mask;
	}

	samplePage(point: SelectionPoint, radius = 4): ImageEditorPixelGrid | null {
		if (!this.canvas) return null;
		if (this.isolated) this.canvas.renderAll();
		const region = this.sampleRegion(point, radius);
		return region && pixelsAround(this.canvas.getContext(), region, region.x, region.y);
	}

	sampleLayer(id: string, point: SelectionPoint, radius = 4): ImageEditorPixelGrid | null {
		const object = this.objects.get(id);
		if (!object) return null;
		const region = this.sampleRegion(point, radius);
		if (!region) return null;
		const canvas = globalThis.document.createElement('canvas');
		canvas.width = region.width;
		canvas.height = region.height;
		const context = canvas.getContext('2d', { willReadFrequently: true });
		if (!context) return null;
		context.translate(-region.x, -region.y);
		object.render(context);
		return pixelsAround(context, region, 0, 0);
	}

	/** A layer's own pixels, unrotated, and where a page point falls in them. */
	rasterizeLayerAt(
		id: string,
		point: SelectionPoint
	): { image: ImageData; point: SelectionPoint } | null {
		const object = this.objects.get(id);
		if (!object || !this.fabric) return null;
		const local = pointInObject(this.fabric, object, point);
		const paint = this.tree.get(id)?.paint;
		const { width, height } = object;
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
					x: (local.point.x / local.width) * canvas.width,
					y: (local.point.y / local.height) * canvas.height
				}
			};
		} finally {
			if (paint) {
				object.set({ width, height });
				object.setCoords();
			}
		}
	}

	protected override didRenderFrame(): void {
		this.isolated = false;
	}

	private isShowing(document: ImageEditorDocument, page: ImageEditorPage): boolean {
		return this.shown?.document === document && this.shown.page === page;
	}

	private sampleRegion(point: SelectionPoint, wantedRadius: number): SampleRegion | null {
		const page = this.pageDimensions;
		const centerX = Math.floor(point.x);
		const centerY = Math.floor(point.y);
		if (centerX < 0 || centerY < 0 || centerX >= page.width || centerY >= page.height) return null;
		const radius = Math.max(1, Math.min(16, Math.floor(wantedRadius)));
		const x = Math.max(0, centerX - radius);
		const y = Math.max(0, centerY - radius);
		const width = Math.min(page.width, centerX + radius + 1) - x;
		const height = Math.min(page.height, centerY + radius + 1) - y;
		return { x, y, width, height, centerX, centerY, radius };
	}
}

interface SampleRegion {
	x: number;
	y: number;
	width: number;
	height: number;
	centerX: number;
	centerY: number;
	radius: number;
}

function pixelsAround(
	context: CanvasRenderingContext2D,
	region: SampleRegion,
	x: number,
	y: number
): ImageEditorPixelGrid {
	return imageEditorPixelGrid(
		context.getImageData(x, y, region.width, region.height),
		{ x: region.centerX - region.x, y: region.centerY - region.y },
		region.radius
	);
}
