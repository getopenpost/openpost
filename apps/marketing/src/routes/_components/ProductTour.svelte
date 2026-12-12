<script lang="ts">
	import { ditherSurface } from '@openpost/dither';
	import { onMount } from 'svelte';
	import ProductScreenshot from './ProductScreenshot.svelte';
	import Pause from '@lucide/svelte/icons/pause';
	import Play from '@lucide/svelte/icons/play';
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import { demoVideoUrl } from '../_marketing';

	const views = [
		{
			name: 'Compose',
			icon: '/assets/brand/features/compose.svg',
			lightSrc: '/assets/screenshots/main-light.webp',
			darkSrc: '/assets/screenshots/main-dark.webp',
			lightSrcset:
				'/assets/screenshots/main-light-768.webp 768w, /assets/screenshots/main-light-1536.webp 1536w, /assets/screenshots/main-light.webp 2880w',
			darkSrcset:
				'/assets/screenshots/main-dark-768.webp 768w, /assets/screenshots/main-dark-1536.webp 1536w, /assets/screenshots/main-dark.webp 2880w',
			sizes: '(max-width: 800px) calc(100vw - 32px), 1248px',
			alt: 'OpenPost composer with a draft, six social destinations, and scheduling controls',
			caption: 'Preview each account’s version before you post.'
		},
		{
			name: 'Image Editor',
			icon: '/assets/brand/features/image-editor.svg',
			lightSrc: '/assets/screenshots/image-editor-light.webp',
			darkSrc: '/assets/screenshots/image-editor-dark.webp',
			alt: 'OpenPost Image Editor with a tram photo, editable layers, and color controls',
			caption: 'Build an image from editable layers.'
		},
		{
			name: 'Video Editor',
			icon: '/assets/brand/features/video-editor.svg',
			lightSrc: '/assets/screenshots/video-editor-light.webp',
			darkSrc: '/assets/screenshots/video-editor-dark.webp',
			alt: 'OpenPost Video Editor with a video preview and multitrack timeline',
			caption: 'Cut, caption, and finish your video.'
		},
		{
			name: 'Calendar',
			icon: '/assets/brand/features/calendar.svg',
			lightSrc: '/assets/screenshots/calendar-light.webp',
			darkSrc: '/assets/screenshots/calendar-dark.webp',
			alt: 'OpenPost monthly calendar with scheduled publications',
			caption: 'See when each post goes out.'
		},
		{
			name: 'Analytics',
			icon: '/assets/brand/features/analytics.svg',
			lightSrc: '/assets/screenshots/analytics-light.webp',
			darkSrc: '/assets/screenshots/analytics-dark.webp',
			alt: 'OpenPost analytics with account growth and publication results',
			caption: 'Compare results across accounts.'
		},
		{
			name: 'Media',
			icon: '/assets/brand/features/media.svg',
			lightSrc: '/assets/screenshots/media-light.webp',
			darkSrc: '/assets/screenshots/media-dark.webp',
			alt: 'OpenPost media library with saved photos and reusable brand assets',
			caption: 'Keep your photos, clips, and brand assets together.'
		},
		{
			name: 'Workflows',
			icon: '/assets/brand/features/workflows.svg',
			lightSrc: '/assets/screenshots/workflows-light.webp',
			darkSrc: '/assets/screenshots/workflows-dark.webp',
			alt: 'OpenPost Workflows sends breaking changes through AI writing, approval, and scheduling, while other releases become shortened drafts with tracking links',
			caption: 'Announce breaking changes. Save smaller updates for later.'
		}
	];
	let selected = $state(0);
	const SLIDE_DURATION_MS = 5_000;
	let ready = $state(false);
	let paused = $state(false);
	let reducedMotion = $state(false);
	let hovered = $state(false);
	let visible = $state(false);
	let progress = $state(0);
	let container: HTMLDivElement;
	const view = $derived(views[selected]);

	function select(index: number) {
		selected = index;
		progress = 0;
	}

	onMount(() => {
		ready = true;
		const motion = matchMedia('(prefers-reduced-motion: reduce)');
		const updateMotion = () => {
			reducedMotion = motion.matches;
		};
		updateMotion();
		motion.addEventListener('change', updateMotion);
		const observer = new IntersectionObserver(([entry]) => {
			visible = entry.isIntersecting;
		});
		observer.observe(container);
		let lastTick = performance.now();
		const timer = window.setInterval(() => {
			const now = performance.now();
			const elapsed = now - lastTick;
			lastTick = now;
			if (paused || hovered || reducedMotion || !visible || document.hidden) return;
			progress += elapsed / SLIDE_DURATION_MS;
			if (progress >= 1) select((selected + 1) % views.length);
		}, 50);
		return () => {
			clearInterval(timer);
			observer.disconnect();
			motion.removeEventListener('change', updateMotion);
		};
	});
</script>

<div
	data-dither-panel
	use:ditherSurface
	class="product-tour"
	role="region"
	aria-label="OpenPost screenshot tour"
	aria-roledescription="carousel"
	bind:this={container}
	onpointerenter={() => (hovered = true)}
	onpointerleave={() => (hovered = false)}
	onfocusin={(event) => {
		if (!(event.target instanceof Element && event.target.closest('.tour-playback'))) paused = true;
	}}
>
	<div class="view-picker" role="group" aria-label="Explore OpenPost">
		{#each views as item, index (item.name)}
			<button
				type="button"
				disabled={!ready}
				class="focus-ring"
				aria-pressed={selected === index}
				onclick={() => select(index)}
				><img src={item.icon} alt="" width="24" height="24" /><span>{item.name}</span><span
					class="progress-track"
					aria-hidden="true"
					><span
						style:transform={`scaleX(${selected === index ? (paused || reducedMotion ? 1 : progress) : 0})`}
					></span></span
				></button
			>
		{/each}
	</div>
	<div class="preview">
		{#key selected}
			<ProductScreenshot
				lightSrc={view.lightSrc}
				darkSrc={view.darkSrc}
				lightSrcset={view.lightSrcset}
				darkSrcset={view.darkSrcset}
				sizes={view.sizes}
				alt={view.alt}
				label={view.name}
				priority={selected === 0}
			/>
		{/key}
	</div>
	<div class="tour-footer">
		<p aria-live={paused || reducedMotion ? 'polite' : 'off'} aria-atomic="true">{view.caption}</p>
		{#if ready && !reducedMotion}
			<button
				type="button"
				class="tour-playback focus-ring"
				aria-label={paused ? 'Play screenshot tour' : 'Pause screenshot tour'}
				onclick={() => (paused = !paused)}
			>
				{#if paused}<Play size={15} />{:else}<Pause size={15} />{/if}<span
					>{paused ? 'Play tour' : 'Pause tour'}</span
				>
			</button>
		{/if}
		<a href={demoVideoUrl} class="focus-ring" target="_blank" rel="noreferrer"
			><Play size={16} fill="currentColor" /> Watch the product tour <ArrowUpRight size={16} /></a
		>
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
	.preview {
		aspect-ratio: 3 / 2;
		display: grid;
		background: var(--muted);
	}
	.tour-footer {
		display: flex;
		justify-content: space-between;
		align-items: center;
		flex-wrap: wrap;
		gap: 8px 24px;
		padding: 12px 20px;
	}
	.tour-footer p {
		flex: 1;
		font-size: 14px;
		color: var(--muted-foreground);
	}
	.tour-footer a {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		min-height: 44px;
		border-radius: 4px;
		font-size: 14px;
		font-weight: 550;
	}
	.progress-track {
		position: absolute;
		inset: auto 0 0;
		height: 3px;
		background: var(--border);
	}
	.progress-track span {
		display: block;
		height: 100%;
		background: var(--primary);
		transform-origin: left;
	}
	.tour-playback {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-height: 44px;
		font-size: 13px;
		cursor: pointer;
		border-radius: 5px;
		padding-inline: 8px;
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
			flex-wrap: wrap;
		}
		.view-picker button {
			flex: 1 0 25%;
		}
		.view-picker img {
			width: 20px;
			height: 20px;
		}
		.tour-footer {
			gap: 4px 8px;
			padding: 12px 12px 4px;
		}
		.tour-footer p {
			flex-basis: 100%;
		}
		.tour-playback {
			min-width: 44px;
			justify-content: center;
		}
	}
	@media (max-width: 380px) {
		.tour-playback span {
			display: none;
		}
	}
</style>
