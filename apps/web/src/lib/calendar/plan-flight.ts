import { EASE_OUT, reducedMotion } from '@openpost/ui/motion';

const DURATION = 320;
const STEP = 22;
const MOST_DELAY = 160;

let flying: { stop: () => void }[] = [];

const ghosts = (root: HTMLElement) => [
	...root.querySelectorAll<HTMLElement>('[data-calendar-key^="plan:"]')
];
/** What a scroller hides does not take part. */
function inView(element: HTMLElement, root: HTMLElement) {
	const box = element.getBoundingClientRect();
	const view = root.getBoundingClientRect();
	return box.width > 0 && box.bottom > view.top && box.top < view.bottom ? box : null;
}

/** Where every ghost is now. */
export function placesOf(root: HTMLElement): Map<string, DOMRect> {
	return new Map(
		ghosts(root).map((ghost) => [ghost.dataset.calendarKey ?? '', ghost.getBoundingClientRect()])
	);
}

/**
 * Lets ghosts travel from where they were to where they are, new ones from the list they came
 * from. Copies travel above the page, because a day clips what leaves it. A new trip ends the last.
 */
export function travel(
	root: HTMLElement,
	from: ReadonlyMap<string, DOMRect>,
	origin: (key: string) => DOMRect | undefined
): void {
	land();
	if (reducedMotion()) return;
	let order = 0;
	for (const ghost of ghosts(root)) {
		const to = inView(ghost, root);
		const key = ghost.dataset.calendarKey ?? '';
		const before = from.get(key);
		const start = before ?? origin(key);
		if (!to || !start) continue;
		const x = start.left - to.left;
		const y = start.top - to.top;
		if (Math.abs(x) < 1 && Math.abs(y) < 1) continue;
		const copy = ghost.cloneNode(true);
		if (!(copy instanceof HTMLElement)) continue;
		copy.removeAttribute('data-calendar-key');
		copy.inert = true;
		copy.setAttribute('aria-hidden', 'true');
		Object.assign(copy.style, {
			position: 'fixed',
			left: `${to.left}px`,
			top: `${to.top}px`,
			width: `${to.width}px`,
			height: `${to.height}px`,
			zIndex: '40',
			pointerEvents: 'none'
		});
		document.body.append(copy);
		ghost.style.opacity = '0';
		const animation = copy.animate(
			[
				{ transform: `translate(${x}px, ${y}px)`, opacity: before ? 1 : 0 },
				{ opacity: 1, offset: 0.35 },
				{ transform: 'none', opacity: 1 }
			],
			{
				duration: DURATION,
				delay: Math.min(MOST_DELAY, order++ * STEP),
				easing: EASE_OUT,
				fill: 'both'
			}
		);
		const trip = {
			stop: () => {
				animation.onfinish = null;
				animation.cancel();
				copy.remove();
				ghost.style.opacity = '';
				flying = flying.filter((other) => other !== trip);
			}
		};
		animation.onfinish = trip.stop;
		flying.push(trip);
	}
}

/** Ends every trip at once, with the ghosts in their places. */
export function land(): void {
	for (const trip of flying) trip.stop();
}
