<script lang="ts" module>
	import { ditherMask } from '@openpost/dither/engine';

	const maskOf = (cells: number) => ditherMask(cells / 16, { cell: 2 });
	/** From the faint back wave to the dense front one, drawn once for every wave on the page. */
	const MASKS = [maskOf(1), maskOf(2), maskOf(4), maskOf(8)] as const;
</script>

<script lang="ts">
	let { class: className = '' }: { class?: string } = $props();
</script>

<!-- Mask each viewport so the curves stretch but the Bayer cells stay square. -->
{#snippet band(mask: string, d: string)}
	<svg
		viewBox="0 0 1000 100"
		preserveAspectRatio="none"
		style:mask-image={mask}
	>
		<path {d} />
	</svg>
{/snippet}

<div class="dither-wave {className}" aria-hidden="true">
	{@render band(
		MASKS[0],
		'M0 35C88 114 155 2 240 8S398 82 524 45S672 5 756 25S926 107 1000 36V68C881 109 788 19 715 44S531 115 412 82S296 39 218 56S69 98 0 49Z'
	)}
	{@render band(
		MASKS[1],
		'M0 42C103 108 157 6 258 14S384 91 509 60S665 5 749 16S889 94 1000 41V61C894 96 817 35 742 34S564 102 460 87S338 42 246 39S72 110 0 53Z'
	)}
	{@render band(
		MASKS[2],
		'M0 55C104 106 151 15 245 18S377 82 492 65S681 2 762 18S896 92 1000 43V58C896 98 831 41 752 29S584 94 474 81S333 38 245 36S95 102 0 64Z'
	)}
	{@render band(
		MASKS[3],
		'M0 62C99 93 131 15 215 19S368 85 497 68S645 7 749 25S899 86 1000 46V53C896 93 837 45 747 31S588 77 487 78S298 23 215 26S106 98 0 65Z'
	)}
</div>

<style>
	.dither-wave,
	svg {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		pointer-events: none;
		fill: currentColor;
		shape-rendering: crispEdges;
	}

	@media (forced-colors: active) {
		.dither-wave {
			display: none;
		}
	}
</style>
