import type { ImageEditorController } from './editor.svelte';
import { panForZoomAnchor } from './viewport';

interface ClientPoint {
	x: number;
	y: number;
}

interface Pinch {
	distance: number;
	center: ClientPoint;
	zoom: number;
	panX: number;
	panY: number;
}

const WHEEL_ZOOM_SPEED = 0.0025;

function between(first: ClientPoint, second: ClientPoint): ClientPoint {
	return { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
}

function apart(first: ClientPoint, second: ClientPoint): number {
	return Math.max(1, Math.hypot(second.x - first.x, second.y - first.y));
}

/** Zooms and pans the canvas from the wheel, a pinch or the zoom tool, around the pointer. */
export class ImageEditorCanvasZoom {
	private readonly touches = new Map<number, ClientPoint>();
	private pinch: Pinch | null = null;
	/** Wheels can turn many times in a frame. */
	private frame = 0;
	private panned = { x: 0, y: 0 };
	private zoomed = 0;
	private pointer: ClientPoint = { x: 0, y: 0 };

	constructor(
		private readonly editor: ImageEditorController,
		private readonly viewport: () => HTMLElement | undefined
	) {}

	dispose(): void {
		cancelAnimationFrame(this.frame);
	}

	readonly wheel = (event: WheelEvent): void => {
		event.preventDefault();
		if (event.ctrlKey || event.metaKey) {
			this.zoomed += Math.max(-60, Math.min(60, event.deltaY));
			this.pointer = { x: event.clientX, y: event.clientY };
		} else {
			this.panned.x += event.shiftKey && event.deltaX === 0 ? event.deltaY : event.deltaX;
			this.panned.y += event.shiftKey ? 0 : event.deltaY;
		}
		this.frame ||= requestAnimationFrame(() => this.applyWheel());
	};

	/** One step in, or out with Alt. */
	step(event: PointerEvent): void {
		const point = { x: event.clientX, y: event.clientY };
		this.zoomTo(this.editor.zoom + (event.altKey ? -0.1 : 0.1), point);
	}

	/** True once a second finger makes it a pinch. */
	touchStart(event: PointerEvent): boolean {
		if (event.pointerType !== 'touch') return false;
		this.touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
		if (this.touches.size < 2) return false;
		if (this.touches.size === 2) this.beginPinch();
		return true;
	}

	private beginPinch(): void {
		const [first, second] = this.touches.values();
		const { zoom, panX, panY } = this.editor;
		this.pinch = {
			distance: apart(first, second),
			center: between(first, second),
			zoom,
			panX,
			panY
		};
	}

	/** True while two fingers move the canvas. */
	touchMove(event: PointerEvent): boolean {
		if (!this.touches.has(event.pointerId)) return false;
		this.touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
		if (!this.pinch || this.touches.size < 2) return false;
		const [first, second] = this.touches.values();
		const { pinch } = this;
		const zoom = pinch.zoom * (apart(first, second) / pinch.distance);
		this.zoomTo(zoom, between(first, second), pinch);
		return true;
	}

	touchEnd(event: PointerEvent): void {
		if (!this.touches.delete(event.pointerId)) return;
		if (this.touches.size < 2) this.pinch = null;
		else this.beginPinch();
	}

	forgetTouches(): void {
		this.touches.clear();
		this.pinch = null;
	}

	private applyWheel(): void {
		const { editor, zoomed, panned } = this;
		this.frame = this.zoomed = 0;
		this.panned = { x: 0, y: 0 };
		if (zoomed) this.zoomTo(editor.zoom * Math.exp(-zoomed * WHEEL_ZOOM_SPEED), this.pointer);
		if (!panned.x && !panned.y) return;
		editor.panX -= panned.x;
		editor.panY -= panned.y;
	}

	/** Keeps what was under `from.center` under `point`. */
	private zoomTo(zoom: number, point: ClientPoint, from?: Pinch): void {
		const { editor } = this;
		const bounds = this.viewport()?.getBoundingClientRect();
		if (!bounds) return;
		const centerX = bounds.left + bounds.width / 2;
		const centerY = bounds.top + bounds.height / 2;
		const start = from ?? { zoom: editor.zoom, panX: editor.panX, panY: editor.panY };
		const anchor = from?.center ?? point;
		const nextZoom = Math.max(0.1, Math.min(4, zoom));
		const { panX, panY } = panForZoomAnchor({
			panX: start.panX,
			panY: start.panY,
			zoom: start.zoom,
			nextZoom,
			anchorX: anchor.x - centerX,
			anchorY: anchor.y - centerY,
			nextAnchorX: point.x - centerX,
			nextAnchorY: point.y - centerY
		});
		Object.assign(editor, { panX, panY, zoom: nextZoom });
	}
}
