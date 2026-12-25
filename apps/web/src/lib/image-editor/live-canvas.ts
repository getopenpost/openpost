import type { TPointerEvent } from 'fabric';
import type { FabricCanvas, FabricModule, FabricObject } from './fabric-types';
import { imageEditorFabricObjects } from './fabric-types';
import type { LayerPictures } from './layer-pictures';

interface LiveCanvasDrawing {
	pictures: LayerPictures;
	draws(object: FabricObject): boolean;
	onError(object: FabricObject): void;
}

/** The canvas people edit on: it draws from layer pictures and decides what a click grabs. */
export function createLiveCanvas(
	fabric: FabricModule,
	element: HTMLCanvasElement,
	drawing: LiveCanvasDrawing
): FabricCanvas {
	class LiveCanvas extends fabric.Canvas {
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
				(object) => drawing.onError(object)
			);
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
