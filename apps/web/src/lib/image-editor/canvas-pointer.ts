import type { SelectionPoint } from './selection';

/** What controls drawn over the canvas need to follow a pointer in page coordinates. */
export interface CanvasPointerSurface {
	documentPoint(
		event: Pick<PointerEvent, 'clientX' | 'clientY'>,
		outside?: 'reject' | 'clamp' | 'allow'
	): SelectionPoint | null;
	capturePointer(target: EventTarget | null, pointerID: number): void;
}
