import './publication-masonry.css';

// Keep the authored DOM and keyboard order while packing cards into shorter columns.
export function publicationMasonry(node: HTMLElement, enabled = true) {
	let stop = () => {};
	function configure(active: boolean) {
		stop();
		if (!active) return;
		const cards = new Map<HTMLElement, { x: number; y: number }>();
		const gapSize = () => Number.parseFloat(getComputedStyle(node).columnGap) || 0;
		const span = (card: HTMLElement, height: number, gap: number) => {
			card.style.gridRowEnd = `span ${Math.ceil(height + gap)}`;
		};
		const resize = new ResizeObserver((entries) => {
			const gap = gapSize();
			for (const entry of entries) {
				if (!(entry.target instanceof HTMLElement)) continue;
				const card = entry.target;
				if (!cards.has(card)) continue;
				const height = entry.borderBoxSize[0]?.blockSize ?? card.getBoundingClientRect().height;
				span(card, height, gap);
			}
			remember();
		});
		const remember = () => {
			for (const card of cards.keys()) cards.set(card, { x: card.offsetLeft, y: card.offsetTop });
		};
		// One card arriving or leaving moves its neighbours; let the eye follow them. A new filter
		// or page swaps many at once and stays instant. Adding the offsets keeps a second change
		// that comes mid-way smooth.
		const glide = () => {
			if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
			for (const [card, from] of cards) {
				const x = from.x - card.offsetLeft;
				const y = from.y - card.offsetTop;
				if (!x && !y) continue;
				card.animate(
					{ transform: [`translate(${x}px, ${y}px)`, 'translate(0px, 0px)'] },
					{ duration: 240, easing: 'cubic-bezier(0.23, 1, 0.32, 1)', composite: 'add' }
				);
			}
		};
		function reconcile() {
			let changed = 0;
			for (const card of cards.keys()) {
				if (card.parentElement === node) continue;
				resize.unobserve(card);
				cards.delete(card);
				changed += 1;
			}
			const added: HTMLElement[] = [];
			for (const child of node.children)
				if (child instanceof HTMLElement && !cards.has(child)) added.push(child);
			// The observer reports after a first frame that would stack every card on one row.
			const gap = gapSize();
			const heights = added.map((card) => card.getBoundingClientRect().height);
			for (const [index, card] of added.entries()) span(card, heights[index], gap);
			if (changed + added.length <= 2) glide();
			for (const card of added) {
				cards.set(card, { x: 0, y: 0 });
				resize.observe(card, { box: 'border-box' });
			}
			remember();
		}
		node.classList.add('publication-masonry-ready');
		const mutations = new MutationObserver(reconcile);
		mutations.observe(node, { childList: true });
		reconcile();
		stop = () => {
			resize.disconnect();
			mutations.disconnect();
			node.classList.remove('publication-masonry-ready');
			for (const card of cards.keys()) card.style.removeProperty('grid-row-end');
			cards.clear();
		};
	}
	configure(enabled);
	return { update: configure, destroy: () => stop() };
}
