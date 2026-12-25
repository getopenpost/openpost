import {
	imageEditorFabricObjects,
	isFabricObjectCollection,
	type FabricCanvas,
	type FabricModule,
	type FabricObject
} from './fabric-types';
import {
	imageEditorScreenZoom,
	nearestSnap,
	SNAP_SCREEN_PX,
	snapImageEditorPoint,
	snapImageEditorResize,
	type ImageEditorPointSnap
} from './snapping';
import { equalSpacing, type SpacingBox, type SpacingGap } from './equal-spacing';
import type { SelectionPoint } from './selection';

interface SnapPage {
	fabric: FabricModule | null;
	canvas: FabricCanvas | null;
	width: number;
	height: number;
}

interface GuideLines {
	x: FabricObject | null;
	y: FabricObject | null;
}

interface Guides {
	horizontal: number[];
	vertical: number[];
}

interface Candidates {
	x: number[];
	y: number[];
	/** The other layers, for equal gaps. */
	boxes: LayerBox[];
	threshold: number;
}

interface LayerBox {
	left: number;
	top: number;
	width: number;
	height: number;
}

/** Pulls moved, resized and drawn points to the page, guides, grid and other layers. */
export class SnapGuides {
	private enabled = true;
	private guides: Guides = { horizontal: [], vertical: [] };
	private gridSize = 0;
	private gesture: { target: FabricObject; candidates: Candidates } | null = null;
	private lines: GuideLines = { x: null, y: null };
	private spacing: { object: FabricObject; path: string } | null = null;

	constructor(private readonly page: () => SnapPage) {}

	setEnabled(enabled: boolean): void {
		this.enabled = enabled;
		if (!enabled) this.hide();
	}

	get isEnabled(): boolean {
		return this.enabled;
	}

	setSources(guides: Guides | undefined, gridSize: number): void {
		this.guides = guides ?? { horizontal: [], vertical: [] };
		this.gridSize = Number.isFinite(gridSize) ? Math.max(0, gridSize) : 0;
		this.gesture = null;
	}

	/** The page was drawn again, so the lines and the layers around a gesture are gone. */
	reset(): void {
		this.gesture = null;
		this.lines = { x: null, y: null };
		this.spacing = null;
	}

	endGesture(): void {
		this.gesture = null;
	}

	hide(): void {
		this.show(null, null);
	}

	snapPoint(
		point: SelectionPoint,
		options: {
			axes?: 'both' | 'x' | 'y';
			bypass?: boolean;
			excludeLayerIDs?: readonly string[];
			excludeX?: number;
			excludeY?: number;
		} = {}
	): ImageEditorPointSnap {
		if (!this.enabled || options.bypass || !this.page().canvas) {
			this.hide();
			return { point, guideX: null, guideY: null };
		}
		const excluded = new Set(options.excludeLayerIDs ?? []);
		const { x, y, threshold } = this.candidates(
			(object) => object.visible !== false && !excluded.has(object.__imageEditorLayerID!)
		);
		const snapped = snapImageEditorPoint(
			point,
			without(x, options.excludeX),
			without(y, options.excludeY),
			threshold,
			options.axes
		);
		this.show(snapped.guideX, snapped.guideY);
		return snapped;
	}

	snapMove(target: FabricObject, bypass: boolean): void {
		if (!this.enabled || bypass) return this.hide();
		const { x, y, boxes, threshold } = this.gestureCandidates(target);
		const layer = layerBox(target);
		const horizontal = nearestEdge(layer.left, layer.width, x, threshold);
		const vertical = nearestEdge(layer.top, layer.height, y, threshold);
		// An edge or centre line wins; equal gaps fill in where there is none.
		const across = horizontal
			? null
			: equalSpacing(columnSpan(layer), boxes.map(columnSpan), threshold);
		const down = vertical ? null : equalSpacing(rowSpan(layer), boxes.map(rowSpan), threshold);
		target.left = horizontal?.start ?? across?.start ?? layer.left;
		target.top = vertical?.start ?? down?.start ?? layer.top;
		this.show(horizontal?.guide ?? null, vertical?.guide ?? null);
		this.showSpacing(across?.gaps ?? [], down?.gaps ?? []);
	}

	snapResize(target: FabricObject, corner: string, bypass: boolean): void {
		if (!this.enabled || bypass || !corner || Math.abs(target.angle ?? 0) > 0.01)
			return this.hide();
		const { x, y, threshold } = this.gestureCandidates(target);
		const current = {
			left: target.left ?? 0,
			top: target.top ?? 0,
			width: Math.max(1, target.getScaledWidth()),
			height: Math.max(1, target.getScaledHeight())
		};
		const { bounds, guideX, guideY } = snapImageEditorResize(current, corner, x, y, threshold);
		if (guideX !== null || guideY !== null) {
			target.left = bounds.left;
			target.top = bounds.top;
			target.scaleX = (target.scaleX ?? 1) * (bounds.width / current.width);
			target.scaleY = (target.scaleY ?? 1) * (bounds.height / current.height);
			target.setCoords();
		}
		this.show(guideX, guideY);
	}

	private gestureCandidates(target: FabricObject): Candidates {
		if (this.gesture?.target === target) return this.gesture.candidates;
		const members = new Set(
			!target.__imageEditorLayerID && isFabricObjectCollection(target) ? target.getObjects() : []
		);
		const candidates = this.candidates((object) => object !== target && !members.has(object));
		this.gesture = { target, candidates };
		return candidates;
	}

	private candidates(includes: (object: FabricObject) => boolean): Candidates {
		const { canvas, width, height } = this.page();
		const x = [0, width / 2, width, ...this.guides.vertical];
		const y = [0, height / 2, height, ...this.guides.horizontal];
		const boxes: LayerBox[] = [];
		if (this.gridSize > 0) {
			for (let line = this.gridSize; line < width; line += this.gridSize) x.push(line);
			for (let line = this.gridSize; line < height; line += this.gridSize) y.push(line);
		}
		for (const object of imageEditorFabricObjects(canvas?.getObjects() ?? [])) {
			if (!object.__imageEditorLayerID || !includes(object)) continue;
			const box = layerBox(object);
			boxes.push(box);
			x.push(box.left, box.left + box.width / 2, box.left + box.width);
			y.push(box.top, box.top + box.height / 2, box.top + box.height);
		}
		return { x, y, boxes, threshold: SNAP_SCREEN_PX / this.screenZoom() };
	}

	private screenZoom(): number {
		const { canvas } = this.page();
		if (!canvas) return 1;
		const { width } = canvas.getElement().getBoundingClientRect();
		return imageEditorScreenZoom(canvas.getZoom(), width, canvas.getWidth());
	}

	private show(guideX: number | null, guideY: number | null): void {
		this.showLine('x', guideX);
		this.showLine('y', guideY);
		this.showSpacing([], []);
	}

	/** Draws a line with end ticks across every equal gap. */
	private showSpacing(across: readonly SpacingGap[], down: readonly SpacingGap[]): void {
		const { canvas, fabric } = this.page();
		const pixel = 1 / this.screenZoom();
		const tick = 5 * pixel;
		const path = [
			...across.map(
				({ from, to, cross }) =>
					`M ${from} ${cross - tick} V ${cross + tick} M ${from} ${cross} H ${to} M ${to} ${cross - tick} V ${cross + tick}`
			),
			...down.map(
				({ from, to, cross }) =>
					`M ${cross - tick} ${from} H ${cross + tick} M ${cross} ${from} V ${to} M ${cross - tick} ${to} H ${cross + tick}`
			)
		].join(' ');
		if (path === (this.spacing?.path ?? '')) return;
		if (this.spacing) canvas?.remove(this.spacing.object);
		this.spacing = null;
		if (!path || !canvas || !fabric) return;
		const object: FabricObject = new fabric.Path(path, {
			fill: '',
			stroke: '#f97316',
			strokeWidth: 1.5 * pixel,
			selectable: false,
			evented: false,
			excludeFromExport: true
		});
		this.spacing = { object, path };
		canvas.add(object);
	}

	private showLine(axis: 'x' | 'y', at: number | null): void {
		const { canvas, fabric, width, height } = this.page();
		const line = this.lines[axis];
		if (at === null) {
			if (line) line.visible = false;
			return;
		}
		if (!canvas || !fabric) return;
		const [x1, y1, x2, y2] = axis === 'x' ? [at, 0, at, height] : [0, at, width, at];
		const pixel = 1 / this.screenZoom();
		const look = { strokeWidth: pixel, strokeDashArray: [6 * pixel, 5 * pixel], visible: true };
		if (line) {
			line.set({ x1, y1, x2, y2, ...look });
			line.setCoords();
			canvas.bringObjectToFront(line);
			return;
		}
		const created: FabricObject = new fabric.Line([x1, y1, x2, y2], {
			...look,
			stroke: '#f97316',
			selectable: false,
			evented: false,
			excludeFromExport: true
		});
		this.lines[axis] = created;
		canvas.add(created);
	}
}

function layerBox(object: FabricObject): LayerBox {
	return {
		left: object.left ?? 0,
		top: object.top ?? 0,
		width: object.getScaledWidth(),
		height: object.getScaledHeight()
	};
}

function columnSpan(box: LayerBox): SpacingBox {
	return {
		start: box.left,
		end: box.left + box.width,
		crossStart: box.top,
		crossEnd: box.top + box.height
	};
}

function rowSpan(box: LayerBox): SpacingBox {
	return {
		start: box.top,
		end: box.top + box.height,
		crossStart: box.left,
		crossEnd: box.left + box.width
	};
}

/** Where the start, middle or end of a span would land on the closest candidate. */
function nearestEdge(start: number, size: number, candidates: readonly number[], limit: number) {
	let nearest: { start: number; guide: number } | null = null;
	let distance = limit + Number.EPSILON;
	for (const offset of [0, size / 2, size]) {
		const guide = nearestSnap(start + offset, candidates, limit);
		if (guide === null || Math.abs(guide - start - offset) >= distance) continue;
		distance = Math.abs(guide - start - offset);
		nearest = { start: guide - offset, guide };
	}
	return nearest;
}

function without(candidates: number[], excluded: number | undefined): number[] {
	if (excluded === undefined) return candidates;
	return candidates.filter((candidate) => Math.abs(candidate - excluded) > 0.001);
}
