import type { Attachment } from 'svelte/attachments';
import { scrubValue, stepsFromPixels } from './scrub-math';

export interface ScrubGestureOptions {
	disabled?: boolean;
	/** Value at the press; null (mixed) scrubs from `fallback`. */
	value: number | null;
	fallback?: number;
	step: number;
	min?: number;
	max?: number;
	/** Presses that should not scrub (for example on a focused text input). */
	ignore?: (event: PointerEvent) => boolean;
	/** Each scrubbed value, counted from the press pixel with Shift x10 and Alt x0.1. */
	onscrub: (value: number) => void;
	/** Pointer released. `moved` is false for a plain click. */
	onrelease: (moved: boolean) => void;
	/** Pointer cancelled after it moved (system gesture, capture lost). */
	oncancel: () => void;
}

/**
 * Horizontal drag-to-scrub for any element: a field, its unit or a row label.
 * Use as `{@attach scrubGesture(() => options)}` and add `cursor-ew-resize
 * touch-none select-none` to the element.
 */
export function scrubGesture(read: () => ScrubGestureOptions): Attachment<HTMLElement> {
	return (node) => {
		let drag: { pointerId: number; startX: number; startValue: number; moved: boolean } | null =
			null;

		function capture(pointerId: number) {
			try {
				node.setPointerCapture(pointerId);
			} catch {
				// Capture is best-effort; moves inside the element still scrub.
			}
		}

		function down(event: PointerEvent): void {
			const options = read();
			if (drag || options.disabled || event.button !== 0 || !event.isPrimary) return;
			if (options.ignore?.(event)) return;
			event.preventDefault();
			capture(event.pointerId);
			drag = {
				pointerId: event.pointerId,
				startX: event.clientX,
				startValue: options.value ?? options.fallback ?? 0,
				moved: false
			};
		}

		function move(event: PointerEvent): void {
			if (!drag || drag.pointerId !== event.pointerId) return;
			const options = read();
			if (options.disabled) return cancel(event);
			const distance = event.clientX - drag.startX;
			const modifiers = { shift: event.shiftKey, alt: event.altKey };
			if (!drag.moved && stepsFromPixels(distance, modifiers) === 0) return;
			drag.moved = true;
			options.onscrub(
				scrubValue(drag.startValue, distance, options.step, modifiers, options.min, options.max)
			);
		}

		function up(event: PointerEvent): void {
			if (!drag || drag.pointerId !== event.pointerId) return;
			if (read().disabled) return cancel(event);
			const moved = drag.moved;
			drag = null;
			if (node.hasPointerCapture(event.pointerId)) node.releasePointerCapture(event.pointerId);
			read().onrelease(moved);
		}

		function cancel(event: PointerEvent): void {
			if (!drag || drag.pointerId !== event.pointerId) return;
			const moved = drag.moved;
			drag = null;
			if (moved) read().oncancel();
		}

		node.addEventListener('pointerdown', down);
		node.addEventListener('pointermove', move);
		node.addEventListener('pointerup', up);
		node.addEventListener('pointercancel', cancel);
		node.addEventListener('lostpointercapture', cancel);
		return () => {
			node.removeEventListener('pointerdown', down);
			node.removeEventListener('pointermove', move);
			node.removeEventListener('pointerup', up);
			node.removeEventListener('pointercancel', cancel);
			node.removeEventListener('lostpointercapture', cancel);
			if (drag?.moved) read().oncancel();
		};
	};
}
