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
			pan: 0.42,
			icon: '/assets/brand/features/compose.svg',
			lightSrc: '/assets/screenshots/main-light.webp',
			darkSrc: '/assets/screenshots/main-dark.webp',
			lightSrcset:
				'/assets/screenshots/main-light-768.webp 768w, /assets/screenshots/main-light-1536.webp 1536w, /assets/screenshots/main-light.webp 2880w',
			darkSrcset:
				'/assets/screenshots/main-dark-768.webp 768w, /assets/screenshots/main-dark-1536.webp 1536w, /assets/screenshots/main-dark.webp 2880w',
			sizes: '(max-width: 600px) calc(240vw - 80px), (max-width: 800px) calc(100vw - 32px), 1248px',
			alt: 'OpenPost composer with a draft, six social destinations, and scheduling controls',
			caption: 'Turn your next idea into a post.'
		},
		{
			name: 'Image Editor',
			pan: 0.45,
			icon: '/assets/brand/features/image-editor.svg',
			lightSrc: '/assets/screenshots/image-editor-light.webp',
			darkSrc: '/assets/screenshots/image-editor-dark.webp',
			alt: 'OpenPost Image Editor with a tram photo, editable layers, and color controls',
			caption: 'Build an image from editable layers.'
		},
		{
			name: 'Video Editor',
			pan: 0.5,
			icon: '/assets/brand/features/video-editor.svg',
			lightSrc: '/assets/screenshots/video-editor-light.webp',
			darkSrc: '/assets/screenshots/video-editor-dark.webp',
			alt: 'OpenPost Video Editor with a video preview and multitrack timeline',
			caption: 'Cut, caption, and finish your video.'
		},
		{
			name: 'Calendar',
			pan: 0.35,
			icon: '/assets/brand/features/calendar.svg',
			lightSrc: '/assets/screenshots/calendar-light.webp',
			darkSrc: '/assets/screenshots/calendar-dark.webp',
			alt: 'OpenPost monthly calendar with scheduled publications',
			caption: 'Keep the week in view.'
		},
		{
			name: 'Analytics',
			pan: 0.3,
			icon: '/assets/brand/features/analytics.svg',
			lightSrc: '/assets/screenshots/analytics-light.webp',
			darkSrc: '/assets/screenshots/analytics-dark.webp',
			alt: 'OpenPost analytics with account growth and publication results',
			caption: 'Check the results from your connected accounts.'
		},
		{
			name: 'Media',
			pan: 0.3,
			icon: '/assets/brand/features/media.svg',
			lightSrc: '/assets/screenshots/media-light.webp',
			darkSrc: '/assets/screenshots/media-dark.webp',
			alt: 'OpenPost media library with saved photos and reusable brand assets',
			caption: 'Keep your photos, clips, and brand assets together.'
		},
		{
			name: 'Workflows',
			pan: 0.3,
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
	let picker: HTMLDivElement;
	let pickerStart = $state(true);
	let pickerEnd = $state(false);
	const view = $derived(views[selected]);

	function updatePickerEdges() {
		pickerStart = picker.scrollLeft <= 1;
		pickerEnd = picker.scrollLeft + picker.clientWidth >= picker.scrollWidth - 1;
	}

	// On phones the picker scrolls sideways: keep the selected view in it without
	// moving the page.
	$effect(() => {
		const button = picker.children[selected] as HTMLElement | undefined;
		if (!button || picker.scrollWidth <= picker.clientWidth) return;
		const offset = button.getBoundingClientRect().left - picker.getBoundingClientRect().left;
		const left = picker.scrollLeft + offset - (picker.clientWidth - button.offsetWidth) / 2;
		picker.scrollTo({ left, behavior: reducedMotion ? 'auto' : 'smooth' });
	});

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
		updatePickerEdges();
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
	<div
		class="view-picker"
		role="group"
		aria-label="Explore OpenPost"
		bind:this={picker}
		onscroll={updatePickerEdges}
		data-fade-start={pickerStart ? undefined : ''}
		data-fade-end={pickerEnd ? undefined : ''}
	>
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
	<!-- Panning or pressing the screenshot is interaction: stop the autoplay. -->
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div class="preview" onpointerdown={() => (paused = true)}>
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
				pan={view.pan}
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
		gap: 0;
		padding: 0;
	}
	.view-picker button {
		position: relative;
		flex-direction: column;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 8px;
		min-height: 44px;
		padding: 16px 4px;
		border-radius: 0;
		font-size: 13px;
		color: var(--muted-foreground);
		cursor: pointer;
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
		font-size: 12px;
		cursor: pointer;
		border-radius: 5px;
		padding-inline: 8px;
	}
	.tour-footer p {
		flex: 1;
	}
	@media (max-width: 600px) {
		/* One sideways row of views; the edges fade where more views wait. */
		.view-picker {
			display: flex;
			gap: 4px;
			padding: 8px;
			overflow-x: auto;
			overscroll-behavior-x: contain;
			scroll-snap-type: x proximity;
			scroll-padding-inline: 8px;
			scrollbar-width: none;
			--fade-start: 0px;
			--fade-end: 0px;
			mask-image: linear-gradient(
				to right,
				transparent,
				#000 var(--fade-start),
				#000 calc(100% - var(--fade-end)),
				transparent
			);
		}
		.view-picker::-webkit-scrollbar {
			display: none;
		}
		.view-picker[data-fade-start] {
			--fade-start: 32px;
		}
		.view-picker[data-fade-end] {
			--fade-end: 32px;
		}
		.view-picker button {
			flex: none;
			min-width: 84px;
			padding: 10px 12px 12px;
			border-radius: 8px;
			font-size: 12px;
			white-space: nowrap;
			scroll-snap-align: start;
		}
		.view-picker img {
			width: 20px;
			height: 20px;
		}
		.progress-track {
			inset: auto 12px 4px;
			height: 2px;
			border-radius: 2px;
			overflow: hidden;
		}
		.preview {
			aspect-ratio: auto;
		}
		.tour-footer p {
			flex-basis: 100%;
		}
		.tour-footer {
			padding: 12px;
		}
	}
</style>
