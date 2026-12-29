<script lang="ts">
	import { onMount } from 'svelte';
	import ProductScreenshot from './ProductScreenshot.svelte';
	import { screenshotSources } from '../_captures';

	const views = [
		{
			name: 'Compose',
			icon: '/assets/brand/features/compose.svg',
			capture: 'main',
			alt: 'Two-post thread with a Lisbon tram photo and a live Threads preview'
		},
		{
			name: 'Image Editor',
			icon: '/assets/brand/features/image-editor.svg',
			capture: 'image-editor',
			alt: 'OpenPost Image Editor with a tram photo, editable layers, and color controls'
		},
		{
			name: 'Video Editor',
			icon: '/assets/brand/features/video-editor.svg',
			capture: 'video-editor',
			alt: 'OpenPost Video Editor with a video preview and multitrack timeline'
		},
		{
			name: 'Calendar',
			icon: '/assets/brand/features/calendar.svg',
			capture: 'calendar',
			alt: 'OpenPost monthly calendar with scheduled publications'
		},
		{
			name: 'Analytics',
			icon: '/assets/brand/features/analytics.svg',
			capture: 'analytics',
			alt: 'OpenPost analytics with account growth and publication results'
		},
		{
			name: 'Media',
			icon: '/assets/brand/features/media.svg',
			capture: 'media',
			alt: 'OpenPost media library with saved photos and reusable brand assets'
		},
		{
			name: 'Workflows',
			icon: '/assets/brand/features/workflows.svg',
			capture: 'workflows',
			alt: 'OpenPost Workflows sends breaking changes through AI writing, approval, and scheduling, while other releases become shortened drafts with tracking links'
		}
	] as const;
	let selected = $state(0);
	let ready = $state(false);
	const view = $derived(views[selected]);

	onMount(() => {
		ready = true;
	});
</script>

<div
	class="product-tour"
	role="region"
	aria-label="OpenPost screenshot tour"
	aria-roledescription="carousel"
>
	<div class="view-picker" role="group" aria-label="Explore OpenPost">
		{#each views as item, index (item.name)}
			<button
				type="button"
				disabled={!ready}
				class="focus-ring"
				aria-pressed={selected === index}
				onclick={() => (selected = index)}
			>
				<img src={item.icon} alt="" width="24" height="24" />
				<span>{item.name}</span>
			</button>
		{/each}
	</div>
	<div class="preview">
		{#key selected}
			<ProductScreenshot
				{...screenshotSources(
					view.capture,
					'(max-width: 500px) 256px, (max-width: 800px) calc(100vw - 32px), 1248px'
				)}
				alt={view.alt}
				label={view.name}
				priority={selected === 0}
			/>
		{/key}
	</div>
</div>

<style>
	.product-tour {
		overflow: hidden;
		border: 1px solid var(--border);
		border-radius: 16px;
		background: var(--card);
	}
	.view-picker {
		display: grid;
		grid-template-columns: repeat(7, minmax(0, 1fr));
	}
	.view-picker button {
		position: relative;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 8px;
		min-height: 44px;
		padding: 16px 2px;
		border-radius: 0;
		font-size: 13px;
		color: var(--muted-foreground);
		cursor: pointer;
	}
	.view-picker button:focus-visible {
		box-shadow: inset 0 0 0 2px var(--ring);
	}
	.view-picker button:hover,
	.view-picker button[aria-pressed='true'] {
		background: var(--muted);
		color: var(--foreground);
	}
	.view-picker button[aria-pressed='true']::after {
		content: '';
		position: absolute;
		inset: auto 0 0;
		height: 3px;
		background: var(--primary);
	}
	.preview {
		aspect-ratio: 3 / 2;
		display: grid;
		background: var(--muted);
	}
	@media (max-width: 960px) {
		.view-picker button {
			flex-direction: column;
			gap: 4px;
			padding-block: 10px;
			line-height: 1.3;
		}
	}
	@media (max-width: 600px) {
		.view-picker {
			display: flex;
			flex-wrap: nowrap;
			overflow-x: auto;
			overscroll-behavior-x: contain;
			scroll-snap-type: x proximity;
			scrollbar-width: none;
			border-bottom: 1px solid var(--border);
		}
		.view-picker::-webkit-scrollbar {
			display: none;
		}
		.view-picker button {
			flex: 0 0 auto;
			flex-direction: row;
			gap: 6px;
			min-width: 44px;
			min-height: 44px;
			padding: 10px 14px;
			white-space: nowrap;
			scroll-snap-align: start;
		}
		.view-picker img {
			width: 20px;
			height: 20px;
		}
	}
</style>
