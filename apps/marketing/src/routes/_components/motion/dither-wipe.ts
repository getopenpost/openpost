import { gradientMask } from '@openpost/dither/paint';

/**
 * The page's own transition: content arrives through a Bayer edge instead of a fade. The edge moves
 * in whole pattern tiles, so cells switch on in place rather than sliding.
 */
const EDGE = 128;
const TILE = 8;
let edgeMask: string | undefined;

/** Shows the top `progress` share of `node`. 1 removes the mask, so settled content costs nothing. */
export function paintWipe(node: HTMLElement, progress: number, height = node.offsetHeight) {
	const style = node.style;
	if (progress >= 1) {
		if (style.maskImage) {
			for (const name of ['image', 'size', 'position', 'repeat'])
				style.removeProperty(`mask-${name}`);
		}
		return;
	}
	if (!style.maskImage) {
		edgeMask ??= gradientMask({ length: EDGE, direction: 'up', kind: 'button' });
		style.maskImage = `linear-gradient(#000 0 0), ${edgeMask}`;
		style.maskRepeat = 'no-repeat, repeat-x';
	}
	const y = Math.round((Math.max(0, progress) * (height + EDGE) - EDGE) / TILE) * TILE;
	style.maskSize = `100% ${Math.max(0, y)}px, ${TILE}px ${EDGE}px`;
	style.maskPosition = `0 0, 0 ${y}px`;
}

const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);

/** Wipes the element in once, when it first scrolls into view. */
export function ditherWipe(
	node: HTMLElement,
	{ delay = 0, duration = 1100 }: { delay?: number; duration?: number } = {}
) {
	if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
	if (node.getBoundingClientRect().top < innerHeight) return;
	paintWipe(node, 0);
	let frame = 0;
	const observer = new IntersectionObserver(
		([entry]) => {
			if (!entry?.isIntersecting) return;
			observer.disconnect();
			const start = performance.now() + delay;
			const tick = (now: number) => {
				const t = Math.min(1, Math.max(0, (now - start) / duration));
				paintWipe(node, ease(t));
				if (t < 1) frame = requestAnimationFrame(tick);
			};
			frame = requestAnimationFrame(tick);
		},
		// The root reaches far above the viewport, so a jump past the element still reveals it.
		{ rootMargin: '100000px 0px -14% 0px' }
	);
	observer.observe(node);
	return {
		destroy() {
			observer.disconnect();
			cancelAnimationFrame(frame);
		}
	};
}
