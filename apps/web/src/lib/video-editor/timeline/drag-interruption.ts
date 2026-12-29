import { onDestroy } from 'svelte';

/** Browsers can drop the release when focus moves to another window or a native menu. */
export function watchDragInterruption(onCancel: () => void, onEscape = onCancel): () => void {
	const cancel = () => onCancel();
	const controller = new AbortController();
	const { signal } = controller;
	window.addEventListener('blur', cancel, { signal });
	window.addEventListener('pagehide', cancel, { signal });
	window.addEventListener('contextmenu', cancel, { signal, capture: true });
	document.addEventListener(
		'visibilitychange',
		() => {
			if (document.hidden) cancel();
		},
		{ signal, capture: true }
	);
	window.addEventListener(
		'keydown',
		(event) => {
			if (event.key !== 'Escape' || event.isComposing) return;
			event.preventDefault();
			event.stopImmediatePropagation();
			onEscape();
		},
		{ signal, capture: true }
	);
	return () => controller.abort();
}

interface DragHandlers {
	target?: Element;
	move(event: PointerEvent): void;
	commit?(event: PointerEvent): void;
	cancel?(): void;
}

/** One pointer per control. Remove listeners before releasing capture or calling the owner. */
export function createPointerDrag() {
	let interrupt: (() => void) | undefined;
	onDestroy(() => interrupt?.());
	return {
		cancel: () => interrupt?.(),
		start(event: PointerEvent, handlers: DragHandlers) {
			interrupt?.();
			const { pointerId } = event;
			const target =
				handlers.target ?? (event.currentTarget instanceof Element ? event.currentTarget : null);
			const controller = new AbortController();
			const { signal } = controller;
			function finish(release?: PointerEvent) {
				if (signal.aborted) return;
				controller.abort();
				stopWatching();
				interrupt = undefined;
				if (target?.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
				if (release) handlers.commit?.(release);
				else handlers.cancel?.();
			}
			interrupt = () => finish();
			const stopWatching = watchDragInterruption(interrupt);
			const cancelPointer = (next: PointerEvent) => {
				if (next.pointerId === pointerId) finish();
			};
			window.addEventListener(
				'pointermove',
				(next) => {
					if (next.pointerId === pointerId) handlers.move(next);
				},
				{ signal, capture: true }
			);
			window.addEventListener(
				'pointerup',
				(next) => {
					if (next.pointerId === pointerId) finish(next);
				},
				{ signal, capture: true }
			);
			window.addEventListener('pointercancel', cancelPointer, { signal, capture: true });
			target?.addEventListener(
				'lostpointercapture',
				(next) => {
					if (next instanceof PointerEvent) cancelPointer(next);
				},
				{ signal }
			);
			try {
				target?.setPointerCapture(pointerId);
			} catch {
				// Window listeners still own an interrupted or synthetic pointer.
			}
		}
	};
}
