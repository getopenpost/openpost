import type { TPointerEvent } from 'fabric';
import type { FabricCanvas, FabricModule, FabricObject } from './fabric-types';
import { imageEditorFabricObjects } from './fabric-types';
import type { LayerPictures } from './layer-pictures';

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
		override renderCanvas(
			ctx: CanvasRenderingContext2D,
			objects: Parameters<FabricCanvas['renderCanvas']>[1]
		): void {
			if (this.destroyed) return;
			if (
				ctx === this.contextContainer &&
				!this.clipPath &&
				!this.overlayImage &&
				!this.overlayColor &&
				!drawing.hasPageGrade()
			) {
				const drawn = imageEditorFabricObjects(objects).filter((object) => drawing.draws(object));
				const moving = this._currentTransform !== null;
				const blurConstant = fabric.config.browserShadowBlurConstant;
				const plan = drawing.pictures.planDirtyRect(
					ctx,
					drawn,
					this.viewportTransform,
					this.backgroundColor,
					moving,
					blurConstant
				);
				if (plan.kind === 'none') {
					this.calcViewportBoundaries();
					this.fire('before:render', { ctx });
					drawing.pictures.commitFrame(plan.frame);
					this.fire('after:render', { ctx });
					return;
				}
				if (plan.kind === 'partial') {
					const { rect, frame } = plan;
					const v = this.viewportTransform;
					this.calcViewportBoundaries();
					ctx.imageSmoothingEnabled = this.imageSmoothingEnabled;
					this.fire('before:render', { ctx });
					ctx.save();
					ctx.beginPath();
					ctx.rect(rect.x, rect.y, rect.width, rect.height);
					ctx.clip();
					ctx.clearRect(rect.x, rect.y, rect.width, rect.height);
					this._renderBackground(ctx);
					ctx.save();
					ctx.transform(v[0], v[1], v[2], v[3], v[4], v[5]);
					drawing.pictures.render(
						ctx,
						drawn,
						v,
						moving,
						(object) => drawing.onError(object),
						blurConstant,
						rect,
						this.backgroundColor,
						frame
					);
					ctx.restore();
					ctx.restore();
					this.fire('after:render', { ctx });
					return;
				}
			}
			super.renderCanvas(ctx, objects);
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
				undefined,
				drawing.hasPageGrade() ? undefined : this.backgroundColor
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
