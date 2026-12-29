/**
 * XYFlow tracks marquee selection with pointer events, but listens for mouseup
 * or touchend for dragging, panning and connecting. Finish those listeners if
 * the browser never delivers the release, without treating it as a drop.
 */
export function watchCanvasGesture(canvas: HTMLElement, cancel: (release: () => void) => void) {
	let interrupt: (() => void) | undefined;

	function begin(event: PointerEvent) {
		const target = event.target;
		if (!event.isPrimary || !(target instanceof Element) || !target.closest('.svelte-flow__pane'))
			return;
		if (target.closest('.nodrag:not(.svelte-flow__handle), .svelte-flow__panel')) return;
		interrupt?.();
		const controller = new AbortController();
		const capture = { capture: true, signal: controller.signal };
		let touches: Touch[] = [];
		const finish = () => {
			controller.abort();
			interrupt = undefined;
		};
		interrupt = () => {
			finish();
			cancel(() => {
				if (event.shiftKey || target.hasPointerCapture(event.pointerId)) {
					target.dispatchEvent(
						new PointerEvent('pointerup', { bubbles: true, pointerId: event.pointerId })
					);
				}
				if (touches.length) {
					target.dispatchEvent(
						Object.assign(new Event('touchend', { bubbles: true }), {
							changedTouches: touches,
							touches: []
						})
					);
				} else {
					canvas.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, view: window }));
				}
			});
		};
		window.addEventListener(
			'pointerup',
			(up) => {
				if (up.pointerId === event.pointerId) finish();
			},
			capture
		);
		window.addEventListener(
			'pointercancel',
			(stop) => {
				if (stop.pointerId === event.pointerId) interrupt?.();
			},
			capture
		);
		window.addEventListener(
			'touchstart',
			(start) => {
				touches = Array.from(start.touches);
			},
			capture
		);
		window.addEventListener('blur', interrupt, { signal: controller.signal });
		document.addEventListener(
			'visibilitychange',
			() => {
				if (document.hidden) interrupt?.();
			},
			capture
		);
		window.addEventListener(
			'keydown',
			(key) => {
				if (key.key !== 'Escape') return;
				key.preventDefault();
				interrupt?.();
			},
			capture
		);
	}

	canvas.addEventListener('pointerdown', begin, true);
	return () => {
		canvas.removeEventListener('pointerdown', begin, true);
		interrupt?.();
	};
}
