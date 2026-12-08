<script lang="ts">
	import { ditherThreshold } from '@openpost/dither/paint';
	import { onMount } from 'svelte';
	import { annotate } from 'rough-notation';
	let { children } = $props();
	let element: HTMLSpanElement;
	let defs: SVGSVGElement;
	// A word shares the phrase's line unless a line break or the heading's edge comes first.
	function hasWord(node: Node | null, direction: 'next' | 'previous'): boolean {
		for (
			let current = node;
			current;
			current = direction === 'next' ? current.nextSibling : current.previousSibling
		) {
			if (current.nodeType === Node.TEXT_NODE && current.textContent?.trim()) return true;
			if (current.nodeType !== Node.ELEMENT_NODE) continue;
			// The sketch itself is an svg placed beside the phrase.
			if (current instanceof SVGElement) continue;
			return (current as Element).tagName !== 'BR';
		}
		return false;
	}
	const MIN_RING_PADDING = 14;
	const RING_PADDING_RATIO = 0.085;
	// Below this size a word space is too tight for a ring to pass between two words.
	const MIN_RING_FONT_SIZE_BESIDE_WORD = 48;
	const CELL = 2;
	// Bayer coverage for the sketched stroke. Dense enough to read as a line, open enough to show pixels.
	const COVERAGE = 0.56;
	const uid = $props.id();
	const patternId = `accent-dither-${uid}`;
	const cells = Array.from({ length: 16 }, (_, index) => ({
		x: index % 4,
		y: Math.floor(index / 4)
	}))
		.filter(({ x, y }) => COVERAGE > ditherThreshold(x, y))
		.map(({ x, y }) => ({ x: x * CELL, y: y * CELL }));

	onMount(() => {
		type Sketch = { type: 'circle' | 'underline'; padding: [number, number, number, number] };
		let annotation: ReturnType<typeof annotate> | undefined;
		let drawn: Sketch['type'] | undefined;
		let disposed = false;
		// A ring needs breathing room in proportion to the phrase: a rough ellipse cuts the
		// corners of its box. Where the page gutter or a neighbouring word leaves no room for
		// that, the phrase is underlined instead, so the sketch never crosses text or the margin.
		const plan = (): Sketch => {
			const box = element.getBoundingClientRect();
			const fontSize = Number.parseFloat(getComputedStyle(element).fontSize);
			const wanted = Math.max(MIN_RING_PADDING, box.width * RING_PADDING_RATIO);
			const sides = [
				{ gutter: box.left, word: hasWord(defs.previousSibling, 'previous') },
				{
					gutter: document.documentElement.clientWidth - box.right,
					word: hasWord(element.nextSibling, 'next')
				}
			];
			const ringFits = sides.every(({ gutter, word }) =>
				word ? fontSize >= MIN_RING_FONT_SIZE_BESIDE_WORD : gutter - 8 >= wanted
			);
			if (!ringFits) return { type: 'underline', padding: [0, 0, 2, 0] };
			// Half the stroke and its wobble land outside the padded box, so a neighbouring
			// word leaves room for well under one word space.
			const [left, right] = sides.map(({ word }) => (word ? fontSize * 0.09 : wanted));
			return { type: 'circle', padding: [4, right, 7, left] };
		};
		const sketch = (animate: boolean) => {
			const next = plan();
			if (annotation && drawn === next.type) {
				annotation.padding = next.padding;
				return;
			}
			annotation?.remove();
			drawn = next.type;
			annotation = annotate(element, {
				type: next.type,
				// rough-notation writes this into each path's stroke, so the sketch paints with the Bayer tile.
				color: `url(#${patternId})`,
				strokeWidth: next.type === 'circle' ? 7 : 6,
				padding: next.padding,
				iterations: 2,
				multiline: false,
				animate,
				animationDuration: 700
			});
			annotation.show();
		};
		// The phrase's own box and the page width both decide which sketch fits.
		const resizeObserver = new ResizeObserver(() => {
			if (annotation) sketch(false);
		});
		// Sketch the stroke when the phrase is on screen: the draw-in is seen, and pages
		// do not pay for accents far below the fold while they load.
		const viewObserver = new IntersectionObserver(([entry]) => {
			if (!entry.isIntersecting) return;
			viewObserver.disconnect();
			void document.fonts.ready.then(() => {
				if (disposed) return;
				sketch(!matchMedia('(prefers-reduced-motion: reduce)').matches);
				resizeObserver.observe(element);
				resizeObserver.observe(document.documentElement);
			});
		});
		viewObserver.observe(element);
		return () => {
			disposed = true;
			viewObserver.disconnect();
			resizeObserver.disconnect();
			annotation?.remove();
		};
	});
</script>

<svg bind:this={defs} class="accent-defs" width="0" height="0" aria-hidden="true" focusable="false">
	<pattern
		id={patternId}
		width={CELL * 4}
		height={CELL * 4}
		patternUnits="userSpaceOnUse"
		shape-rendering="crispEdges"
	>
		{#each cells as cell (`${cell.x}:${cell.y}`)}
			<rect x={cell.x} y={cell.y} width={CELL} height={CELL} />
		{/each}
	</pattern>
</svg><span bind:this={element}>{@render children()}</span>

<style>
	span {
		display: inline-block;
		/* Room for the stroke between this line and the descenders of the line above. */
		margin-block-start: 0.07em;
		white-space: nowrap;
	}
	.accent-defs {
		position: absolute;
		width: 0;
		height: 0;
		overflow: hidden;
	}
	.accent-defs rect {
		fill: var(--marketing-soft-ink);
	}
	@media (forced-colors: active) {
		.accent-defs rect {
			fill: CanvasText;
		}
	}
</style>
