import type { TPointerEvent } from 'fabric';
import type { FabricCanvas, FabricModule, FabricObject } from './fabric-types';
import { imageEditorFabricObjects } from './fabric-types';
import type { FrameChanges, LayerPictures, ScreenRect } from './layer-pictures';

interface LiveCanvasDrawing {
	pictures: LayerPictures;
	draws(object: FabricObject): boolean;
	hasPageGrade(): boolean;
	onError(object: FabricObject): void;
}

/** The canvas people edit on: it draws from layer pictures and decides what a click grabs. */
export function createLiveCanvas(
	fabric: FabricModule,
	element: HTMLCanvasElement,
	drawing: LiveCanvasDrawing
): FabricCanvas {
	class LiveCanvas extends fabric.Canvas {
		/** Set while a frame draws only what changed since the one before. */
		private changes: FrameChanges | null = null;
		/** Where the selection's frame and handles were last drawn. */
		private drawnSelection: ScreenRect | null = null;

		/**
		 * Every frame runs through all of Fabric's steps, the selection's frame and handles included.
		 * When only a part changed, the clip keeps the rest of the canvas as it is.
		 */
		override renderCanvas(
			ctx: CanvasRenderingContext2D,
			objects: Parameters<FabricCanvas['renderCanvas']>[1]
		): void {
			if (this.destroyed) return;
			this.changes = ctx === this.contextContainer ? this.planChanges(objects) : null;
			if (!this.changes) return super.renderCanvas(ctx, objects);
			const { x, y, width, height } = this.changes.rect;
			ctx.save();
			ctx.beginPath();
			ctx.rect(x, y, width, height);
			ctx.clip();
			try {
				super.renderCanvas(ctx, objects);
			} finally {
				ctx.restore();
				this.changes = null;
			}
		}

		private planChanges(objects: Parameters<FabricCanvas['renderCanvas']>[1]): FrameChanges | null {
			if (this.clipPath || this.overlayImage || this.overlayColor || drawing.hasPageGrade())
				return null;
			return drawing.pictures.planChanges(
				this.contextContainer,
				imageEditorFabricObjects(objects).filter((object) => drawing.draws(object)),
				this.viewportTransform,
				this.backgroundColor,
				this._currentTransform !== null,
				fabric.config.browserShadowBlurConstant,
				[this.drawnSelection, this.selectionRect()].filter((rect) => rect !== null)
			);
		}

		private selectionRect(): ScreenRect | null {
			const active = this.getActiveObject();
			if (!active) return null;
			const handles = Object.values(active.oCoords);
			const reach = active.cornerSize;
			const x = Math.min(...handles.map((handle) => handle.x)) - reach;
			const y = Math.min(...handles.map((handle) => handle.y)) - reach;
			return {
				x,
				y,
				width: Math.max(...handles.map((handle) => handle.x)) + reach - x,
				height: Math.max(...handles.map((handle) => handle.y)) + reach - y
			};
		}

		override drawControls(context: CanvasRenderingContext2D): void {
			super.drawControls(context);
			if (context === this.contextContainer) this.drawnSelection = this.selectionRect();
		}

		override _renderObjects(
			context: CanvasRenderingContext2D,
			objects: Parameters<FabricCanvas['_renderObjects']>[1]
		): void {
			// Hit tests and copies draw on contexts of their own, straight from the layers.
			if (context !== this.contextContainer) return super._renderObjects(context, objects);
			drawing.pictures.render(
				context,
				imageEditorFabricObjects(objects).filter((object) => drawing.draws(object)),
				this.viewportTransform,
				this._currentTransform !== null,
				(object) => drawing.onError(object),
				fabric.config.browserShadowBlurConstant,
				this.changes?.rect,
				drawing.hasPageGrade() ? undefined : this.backgroundColor,
				this.changes?.frame
			);
		}

		/** Tests per-pixel transparency from the cached layer picture instead of redrawing the layer. */
		override isTargetTransparent(
			target: Parameters<FabricCanvas['isTargetTransparent']>[0],
			x: number,
			y: number
		): boolean {
			const opaque = drawing.pictures.isOpaqueAt(
				imageEditorFabricObjects([target])[0],
				this.viewportTransform,
				x,
				y,
				Math.round(this.targetFindTolerance * this.getRetinaScaling())
			);
			if (opaque !== null) return !opaque;
			return super.isTargetTransparent(target, x, y);
		}

		/**
		 * Fabric picks image layers per pixel, so a click on a transparent pixel of the selected logo
		 * would grab the photo underneath. Inside its own box the selected layer wins unless a layer
		 * stacked above it is hit, or shift asks for a multi-selection.
		 */
		override findTarget(event: TPointerEvent): ReturnType<FabricCanvas['findTarget']> {
			const info = super.findTarget(event);
			const active = this.getActiveObject();
			if (!active || info.target === active || !active.evented || !active.selectable) return info;
			if (event.shiftKey || this.getActiveObjects().length > 1) return info;
			if (info.target?.isInFrontOf(active)) return info;
			if (!active.containsPoint(this.getScenePoint(event))) return info;
			return { ...info, target: active };
		}

		/** Shift-click groups although `selection` stays false: the editor draws its own marquee. */
		protected override handleMultiSelection(
			event: TPointerEvent,
			target?: InstanceType<FabricModule['FabricObject']>
		): boolean {
			const { selection } = this;
			this.selection = true;
			try {
				return super.handleMultiSelection(event, target);
			} finally {
				this.selection = selection;
			}
		}
	}
	return new LiveCanvas(element, {
		selection: false,
		preserveObjectStacking: true,
		renderOnAddRemove: false,
		stopContextMenu: false,
		enableRetinaScaling: false
	});
}
