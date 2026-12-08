<script lang="ts">
	import { mode } from 'mode-watcher';

	let {
		lightSrc,
		darkSrc,
		lightSrcset,
		darkSrcset,
		sizes,
		alt,
		width,
		height,
		loading = 'lazy',
		decoding = 'async',
		fetchpriority,
		class: className
	}: {
		lightSrc: string;
		darkSrc: string;
		lightSrcset?: string;
		darkSrcset?: string;
		sizes?: string;
		alt: string;
		width: number;
		height: number;
		loading?: 'eager' | 'lazy';
		decoding?: 'async' | 'auto' | 'sync';
		/** Set to 'high' on the one image that is the page's largest paint. */
		fetchpriority?: 'high' | 'low' | 'auto';
		class?: string;
	} = $props();

	const darkMedia = $derived(
		mode.current === undefined
			? '(prefers-color-scheme: dark)'
			: mode.current === 'dark'
				? 'all'
				: 'not all'
	);
</script>

<picture>
	<source media={darkMedia} srcset={darkSrcset ?? darkSrc} {sizes} />
	<img
		src={lightSrc}
		srcset={lightSrcset}
		{sizes}
		{alt}
		{width}
		{height}
		{loading}
		{decoding}
		{fetchpriority}
		class={className}
	/>
</picture>

<style>
	picture {
		display: contents;
	}
</style>
