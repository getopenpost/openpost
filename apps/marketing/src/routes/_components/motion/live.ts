/**
 * Marks an element with `data-live` while it is on screen and motion is allowed. Looping
 * decoration runs only under that attribute, so nothing animates off screen.
 */
export function live(node: HTMLElement, onChange?: (live: boolean) => void) {
	const reduced = matchMedia('(prefers-reduced-motion: reduce)');
	let onScreen = false;
	let current = false;
	const settle = () => {
		const next = onScreen && !reduced.matches && document.visibilityState === 'visible';
		if (next === current) return;
		current = next;
		node.toggleAttribute('data-live', next);
		onChange?.(next);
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
			if (current) onChange?.(false);
		}
	};
}
