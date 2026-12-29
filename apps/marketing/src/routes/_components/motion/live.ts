/**
 * Marks an element with `data-live` while it is on screen and motion is allowed. Looping
 * decoration runs only under that attribute, so nothing animates off screen.
 */
export function live(node: HTMLElement, onChange?: (live: boolean) => void) {
	let running = false;
	return observeVisibility(node, (visible, reduced) => {
		const next = visible && !reduced;
		if (next === running) return;
		running = next;
		onChange?.(running);
	});
}

/** Explicit playback can opt into motion while visible, even with reduced motion. */
export function observeVisibility(
	node: HTMLElement,
	onChange: (visible: boolean, reduced: boolean) => void
) {
	const reduced = matchMedia('(prefers-reduced-motion: reduce)');
	let onScreen = false;
	let current: boolean | undefined;
	let calm: boolean | undefined;
	const settle = () => {
		const next = onScreen && document.visibilityState === 'visible';
		if (next === current && calm === reduced.matches) return;
		calm = reduced.matches;
		current = next;
		node.toggleAttribute('data-live', next && !calm);
		onChange(next, calm);
	};
	const observer = new IntersectionObserver(
		([entry]) => {
			onScreen = entry?.isIntersecting ?? false;
			settle();
		},
		{ threshold: 0.25 }
	);
	observer.observe(node);
	reduced.addEventListener('change', settle);
	document.addEventListener('visibilitychange', settle);
	return {
		destroy() {
			observer.disconnect();
			reduced.removeEventListener('change', settle);
			document.removeEventListener('visibilitychange', settle);
			node.removeAttribute('data-live');
			if (current) onChange(false, reduced.matches);
		}
	};
}
