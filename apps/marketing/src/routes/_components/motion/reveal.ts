/**
 * Scroll reveal for public pages. Content renders visible on the server; the
 * action hides only what is still below the viewport, then shows it once as it
 * scrolls in. Styles live in `layout.css` under `[data-reveal]`.
 */
export type RevealKind = 'rise' | 'fade' | 'zoom';

export interface RevealOptions {
	/** Milliseconds to wait after the element enters, for staggered groups. */
	delay?: number;
	kind?: RevealKind;
}

const CLEANUP_MARGIN_MS = 900;
let observer: IntersectionObserver | undefined;
const timers = new WeakMap<HTMLElement, number>();

function settle(node: HTMLElement) {
	window.clearTimeout(timers.get(node));
	timers.delete(node);
	delete node.dataset.reveal;
	delete node.dataset.revealKind;
	node.style.removeProperty('--reveal-delay');
}

function watch(entries: IntersectionObserverEntry[]) {
	for (const entry of entries) {
		const node = entry.target;
		if (!(node instanceof HTMLElement)) continue;
		if (node.dataset.reveal === undefined) {
			// First report. Anything already on screen or scrolled past stays as rendered.
			if (entry.isIntersecting || entry.boundingClientRect.top < window.innerHeight) {
				observer?.unobserve(node);
				settle(node);
			} else {
				node.dataset.reveal = 'pending';
			}
		} else if (entry.isIntersecting) {
			observer?.unobserve(node);
			node.dataset.reveal = 'in';
			const delay = Number.parseFloat(node.style.getPropertyValue('--reveal-delay')) || 0;
			// The reveal transition must not outlive the entrance: components own their hover motion.
			timers.set(
				node,
				window.setTimeout(() => settle(node), delay + CLEANUP_MARGIN_MS)
			);
		}
	}
}

export function reveal(node: HTMLElement, options: RevealOptions = {}) {
	if (
		typeof IntersectionObserver === 'undefined' ||
		matchMedia('(prefers-reduced-motion: reduce)').matches
	)
		return;
	// The root reaches far above the viewport, so an element that a jump scrolls past
	// (an anchor link, the End key) still counts as entered and never stays hidden.
	observer ??= new IntersectionObserver(watch, { rootMargin: '100000px 0px -8% 0px' });
	if (options.kind && options.kind !== 'rise') node.dataset.revealKind = options.kind;
	if (options.delay) node.style.setProperty('--reveal-delay', `${options.delay}ms`);
	observer.observe(node);
	return {
		destroy() {
			observer?.unobserve(node);
			settle(node);
		}
	};
}

/** Stagger step for groups that reveal together, inside the 30-80ms range. */
export const STAGGER_MS = 60;
