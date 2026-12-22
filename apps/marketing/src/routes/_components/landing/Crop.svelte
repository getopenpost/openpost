<script lang="ts">
	import ThemeImage from '../ThemeImage.svelte';
	import { screenshotSources, type CaptureName } from '../../_captures';

	/** A close look at a real product capture. Offsets and width are CSS pixels of the app itself. */
	let {
		capture,
		alt,
		x = 0,
		y = 0,
		width = 1440,
		ratio = 1.5,
		zoom = 1
	}: {
		capture: CaptureName;
		alt: string;
		x?: number;
		y?: number;
		/** The capture's own width in CSS pixels, and its width divided by its height. */
		width?: number;
		ratio?: number;
		zoom?: number;
	} = $props();
	const source = $derived(screenshotSources(capture, `${Math.round(width * zoom)}px`));
</script>

<div class="crop" style:--x="{-x * zoom}px" style:--y="{-y * zoom}px" style:--w="{width * zoom}px">
	<ThemeImage
		lightSrc={source.lightSrc}
		darkSrc={source.darkSrc}
		lightSrcset={source.lightSrcset}
		darkSrcset={source.darkSrcset}
		sizes={source.sizes}
		{alt}
		width={Math.round(width * 2)}
		height={Math.round((width * 2) / ratio)}
	/>
</div>

<style>
	.crop {
		position: relative;
		height: 100%;
		overflow: hidden;
		mask-image: linear-gradient(to right, #000 80%, transparent 99%);
	}
	.crop :global(img) {
		position: absolute;
		inset-block-start: 0;
		/* Product captures read left to right in every language. */
		left: 0;
		width: var(--w);
		max-width: none;
		height: auto;
		transform: translate(var(--x), var(--y));
		transform-origin: 50% 0;
		transition: scale 500ms var(--marketing-ease-out);
	}
	@media (prefers-reduced-motion: reduce) {
		.crop :global(img) {
			transition: none;
		}
	}
</style>
