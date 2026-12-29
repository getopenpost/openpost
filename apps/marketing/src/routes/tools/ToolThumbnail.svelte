<script lang="ts">
	import {
		AtSign,
		CalendarClock,
		ClipboardPaste,
		Flower2,
		LetterText,
		Link,
		MessageSquareText,
		Scissors,
		Split,
		Type,
		WandSparkles
	} from '@lucide/svelte';
	import {
		browserExtensions,
		previewTools,
		mediaToolThumbnailTone
	} from '@openpost/social-images/marketing';
	import PlatformGlyph from '../_components/PlatformGlyph.svelte';
	import ThemeImage from '../_components/ThemeImage.svelte';
	import MediaToolThumbnail from './MediaToolThumbnail.svelte';
	import type { MarketingToolSlug } from '../_marketing';

	let { slug }: { slug: MarketingToolSlug } = $props();
	const extension = $derived(browserExtensions.find((item) => item.slug === slug));
	const platform = $derived(previewTools.find((tool) => tool.slug === slug)?.platform);
	const tone = $derived(mediaToolThumbnailTone(slug));
	const editor = $derived(
		slug === 'social-media-image-editor'
			? 'image-editor'
			: slug === 'social-media-video-editor'
				? 'video-editor'
				: undefined
	);
	const icons = new Map([
		['background-remover', WandSparkles],
		['paste-image', ClipboardPaste],
		['multi-platform-character-counter', LetterText],
		['thread-splitter', Split],
		['fediverse-handle-checker', AtSign],
		['linkedin-text-formatter', Type],
		['best-time-to-post-calculator', CalendarClock],
		['utm-link-builder', Link]
	]);
	const Icon = $derived(icons.get(slug) ?? MessageSquareText);
</script>

<div
	class="thumbnail"
	class:screenshot={editor || extension}
	class:checkerboard={slug === 'background-remover'}
	class:mint={slug === 'image-color-picker' || slug === 'logo-maker' || tone === 'mint'}
	class:extension
	class:blue={extension?.tone === 'blue' || slug === 'quick-cut' || tone === 'blue'}
	class:lilac={extension?.tone === 'lilac' || tone === 'lilac'}
	aria-hidden="true"
>
	{#if extension}
		<img
			src={extension.screenshot}
			alt=""
			width={1280}
			height={800}
			loading="lazy"
			decoding="async"
		/>
	{:else if editor}
		<ThemeImage
			lightSrc={`/assets/screenshots/${editor}-light.webp`}
			darkSrc={`/assets/screenshots/${editor}-dark.webp`}
			alt=""
			width={2880}
			height={1920}
		/>
	{:else if platform}
		<PlatformGlyph {platform} />
	{:else if tone}
		<MediaToolThumbnail {slug} />
	{:else if slug === 'image-color-picker'}
		<div class="palette">
			<img
				src="/assets/marketing/studio-cup-480.webp"
				alt=""
				width="480"
				height="320"
				loading="lazy"
				decoding="async"
			/>
			<div class="swatches"><i></i><i></i><i></i><i></i></div>
		</div>
	{:else if slug === 'logo-maker'}
		<div class="logo-example"><Flower2 /><span>Bloom</span></div>
	{:else if slug === 'quick-cut'}
		<div class="cut-example">
			<Scissors />
			<div><span></span><span></span><span></span></div>
		</div>
	{:else if slug === 'post-preview-generator'}
		<div class="networks">
			<PlatformGlyph platform="x" /><PlatformGlyph platform="instagram" /><PlatformGlyph
				platform="linkedin"
			/>
		</div>
	{:else}
		<Icon strokeWidth={1.5} />
	{/if}
</div>

<style>
	.thumbnail {
		position: relative;
		display: flex;
		align-items: center;
		justify-content: center;
		width: 100%;
		height: 100%;
		container-type: inline-size;
		overflow: hidden;
		background: var(--marketing-section);
		color: var(--foreground);
	}
	.thumbnail > :global(svg) {
		width: 42%;
		height: 42%;
		max-width: 52px;
		max-height: 52px;
	}
	.screenshot {
		background: var(--marketing-blue);
		padding: 16px 16px 0;
	}
	.screenshot :global(img) {
		width: 100%;
		height: 100%;
		object-fit: cover;
		object-position: top left;
		border-radius: 6px 6px 0 0;
	}
	.extension {
		padding: 0;
	}
	.extension :global(img) {
		object-fit: contain;
		object-position: center;
		border-radius: 0;
	}
	.checkerboard {
		background-color: var(--background);
		background-image: conic-gradient(
			var(--marketing-section) 25%,
			transparent 0 50%,
			var(--marketing-section) 0 75%,
			transparent 0
		);
		background-size: 24px 24px;
	}
	.mint {
		background: var(--marketing-mint);
		color: var(--marketing-mint-ink);
	}
	.blue {
		background: var(--marketing-blue);
		color: var(--marketing-blue-ink);
	}
	.lilac {
		background: var(--marketing-lilac);
		color: var(--marketing-lilac-ink);
	}
	.palette {
		width: 56%;
		max-width: 180px;
		border-radius: 6px;
		overflow: hidden;
	}
	.palette img {
		width: 100%;
		height: auto;
		aspect-ratio: 2;
		object-fit: cover;
	}
	.swatches {
		display: flex;
		height: 22px;
	}
	.swatches i {
		flex: 1;
		background: var(--marketing-swatch-1);
	}
	.swatches i:nth-child(2) {
		background: var(--marketing-swatch-2);
	}
	.swatches i:nth-child(3) {
		background: var(--marketing-swatch-3);
	}
	.swatches i:nth-child(4) {
		background: var(--marketing-swatch-4);
	}
	.logo-example {
		display: flex;
		align-items: center;
		gap: 10px;
		font-size: clamp(14px, 2vw, 28px);
		font-weight: 600;
		letter-spacing: -0.025em;
	}
	.logo-example :global(svg) {
		width: 40px;
		height: 40px;
		stroke-width: 1.5;
	}
	.cut-example {
		width: 65%;
		max-width: 240px;
		display: grid;
		gap: 16px;
		justify-items: center;
	}
	.cut-example > :global(svg) {
		width: 28px;
		height: 28px;
	}
	.cut-example > div {
		display: flex;
		gap: 8px;
		width: 100%;
		height: 32px;
	}
	.cut-example span {
		width: 40%;
		border: 1px solid currentColor;
		border-radius: 4px;
		background: color-mix(in oklch, currentColor 12%, transparent);
	}
	.cut-example span:nth-child(2) {
		width: 20%;
		border-style: dashed;
		background: transparent;
	}
	.networks {
		display: flex;
		gap: 8px;
	}
	.networks :global(svg) {
		width: 20px;
		height: 20px;
	}
	@media (max-width: 599px) {
		.screenshot {
			padding: 0;
		}
		.screenshot :global(img) {
			object-position: center;
			border-radius: 0;
		}
		.palette {
			width: 80%;
		}
		.swatches {
			height: 12px;
		}
		.logo-example {
			flex-direction: column;
			gap: 2px;
			font-size: 12px;
		}
		.logo-example :global(svg) {
			width: 28px;
			height: 28px;
		}
		.cut-example {
			gap: 8px;
		}
		.cut-example > div {
			height: 16px;
			gap: 3px;
		}
		.networks {
			flex-wrap: wrap;
			justify-content: center;
			max-width: 56px;
			gap: 6px;
		}
	}
</style>
