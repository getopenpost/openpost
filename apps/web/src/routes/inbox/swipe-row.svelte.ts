import type { Attachment } from 'svelte/attachments';
import { EASE_OUT, reducedMotion } from '@openpost/ui/motion';

export type SwipeSide = 'done' | 'follow-up';

interface SwipeOptions {
	/** Read at the start of a gesture, so a row can gain or lose an action. */
	done: () => (() => void) | undefined;
	followUp: () => (() => void) | undefined;
	onmove: (side: SwipeSide | null, armed: boolean) => void;
}

/** How far a row travels before letting go acts, and how fast a flick has to be. */
const ARM = 88;
const FLICK = 0.5;
const SLOP = 10;

/**
 * Touch swipes on a row: toward the start finishes it, toward the end flags it. The page keeps
 * vertical scrolling, a row past its mark gives way slowly, and a cancelled gesture springs back.
 */
export function swipeRow({ done, followUp, onmove }: SwipeOptions): Attachment<HTMLElement> {
	return (row) => {
		let pointer = -1;
		let startX = 0;
		let startY = 0;
		let origin = 0;
		let offset = 0;
		let lastX = 0;
		let lastTime = 0;
		let velocity = 0;
		let dragging = false;
		let settling: Animation | undefined;
		let suppressClick = false;

		// In a right-to-left list the start is on the right.
		const forward = () => (getComputedStyle(row).direction === 'rtl' ? -1 : 1);
		const sideAt = (x: number): SwipeSide | null =>
			x === 0 ? null : x * forward() < 0 ? 'done' : 'follow-up';
		const action = (side: SwipeSide | null) =>
			side === 'done' ? done() : side === 'follow-up' ? followUp() : undefined;

		function place(x: number) {
			const side = sideAt(x);
			const distance = Math.abs(x);
			// Nothing on this side: the row resists from the first pixel.
			const limit = action(side) ? ARM : 0;
			const travelled =
				distance <= limit ? distance : limit + (distance - limit) * (limit ? 0.35 : 0.12);
			offset = Math.sign(x) * travelled;
			row.style.transform = offset ? `translateX(${offset}px)` : '';
			onmove(action(side) ? side : null, Boolean(action(side)) && distance >= ARM);
		}

		function settle(to: number, finished?: () => void) {
			const from = offset;
			offset = to;
			row.style.transform = to ? `translateX(${to}px)` : '';
			const end = () => {
				settling = undefined;
				if (!finished) onmove(null, false);
				finished?.();
			};
			if (reducedMotion() || from === to) return end();
			settling = row.animate(
				[{ transform: `translateX(${from}px)` }, { transform: `translateX(${to}px)` }],
				{ duration: finished ? 160 : 260, easing: EASE_OUT }
			);
			settling.onfinish = end;
		}

		function release(cancelled: boolean) {
			if (!dragging) return;
			dragging = false;
			const side = sideAt(offset);
			const run = action(side);
			const flicked = Math.abs(velocity) > FLICK && Math.sign(velocity) === Math.sign(offset);
			const acts =
				!cancelled && run && (Math.abs(offset) >= ARM || (flicked && Math.abs(offset) > 28));
			if (!acts) return settle(0);
			if (side === 'follow-up') {
				settle(0);
				run();
				return;
			}
			settle(Math.sign(offset) * row.offsetWidth, () => {
				run();
				// Still here when the view keeps finished rows.
				requestAnimationFrame(() => row.isConnected && settle(0));
			});
		}

		function down(event: PointerEvent) {
			suppressClick = false;
			if (event.pointerType === 'mouse' || !event.isPrimary || (!done() && !followUp())) return;
			pointer = event.pointerId;
			startX = lastX = event.clientX;
			startY = event.clientY;
			lastTime = event.timeStamp;
			velocity = 0;
			// Catch a row that is still moving where it is.
			origin = settling ? new DOMMatrix(getComputedStyle(row).transform).m41 : 0;
			settling?.cancel();
			settling = undefined;
			if (origin) place(origin);
		}
		function move(event: PointerEvent) {
			if (event.pointerId !== pointer) return;
			const x = event.clientX - startX;
			if (!dragging) {
				if (Math.abs(x) < SLOP || Math.abs(x) < Math.abs(event.clientY - startY) * 1.5) return;
				dragging = true;
				suppressClick = true;
				startX += Math.sign(x) * SLOP;
				row.setPointerCapture(pointer);
			}
			const elapsed = event.timeStamp - lastTime;
			if (elapsed > 0) velocity = (event.clientX - lastX) / elapsed;
			lastX = event.clientX;
			lastTime = event.timeStamp;
			place(origin + event.clientX - startX);
		}
		function up(event: PointerEvent) {
			if (event.pointerId !== pointer) return;
			pointer = -1;
			if (dragging) release(event.type === 'pointercancel');
			else if (origin) settle(0);
		}
		function click(event: MouseEvent) {
			if (!suppressClick) return;
			suppressClick = false;
			event.preventDefault();
			event.stopImmediatePropagation();
		}

		row.addEventListener('pointerdown', down);
		row.addEventListener('pointermove', move);
		row.addEventListener('pointerup', up);
		row.addEventListener('pointercancel', up);
		row.addEventListener('click', click, true);
		return () => {
			settling?.cancel();
			row.removeEventListener('pointerdown', down);
			row.removeEventListener('pointermove', move);
			row.removeEventListener('pointerup', up);
			row.removeEventListener('pointercancel', up);
			row.removeEventListener('click', click, true);
		};
	};
}
