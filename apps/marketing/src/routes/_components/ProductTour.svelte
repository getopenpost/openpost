<script lang="ts">
	import { ditherSurface } from '@openpost/dither';
	import ThemeImage from './ThemeImage.svelte';
	import { captures, captureSrcset, type CaptureName } from '../_captures';

	/**
	 * Each capture is cropped to the region that tells its story, so its text stays readable.
	 * A crop is the top-left corner (x, y) and width (w) as fractions of the source image; the
	 * frame's aspect ratio sets the height. Desktop frames are 16:9, phone frames 4:5.
	 */
	type Crop = { x: number; y: number; w: number };
	type View = {
		name: string;
		file: CaptureName;
		width: number;
		height: number;
		desktop: Crop;
		mobile: Crop;
		alt: string;
		caption: string;
	};

	const views: View[] = [
		{
			name: 'Compose',
			file: 'main',
			width: 2880,
			height: 1920,
			desktop: { x: 0.17, y: 0, w: 0.83 },
			mobile: { x: 0.755, y: 0.08, w: 0.245 },
			alt: 'OpenPost composer with a draft, its channel versions, and a LinkedIn preview',
			caption: 'One draft, a version per channel, and a live preview.'
		},
		{
			name: 'Image Editor',
			file: 'image-editor',
			width: 2880,
			height: 1920,
			desktop: { x: 0.26, y: 0, w: 0.74 },
			mobile: { x: 0.78, y: 0.3, w: 0.22 },
			alt: 'OpenPost Image Editor with a tram photo, editable layers, and color controls',
			caption: 'Layers, crop, and color controls for posts, banners, and thumbnails.'
		},
		{
			name: 'Video Editor',
			file: 'video-editor',
			width: 2880,
			height: 1920,
			desktop: { x: 0.23, y: 0.04, w: 0.77 },
			mobile: { x: 0.752, y: 0.05, w: 0.248 },
			alt: 'OpenPost Video Editor with a video preview and multitrack timeline',
			caption: 'A preview, a multitrack timeline, and controls for each clip.'
		},
		{
			name: 'Calendar',
			file: 'calendar-detail',
			width: 2128,
			height: 1492,
			desktop: { x: 0, y: 0.1, w: 1 },
			mobile: { x: 0.29, y: 0.21, w: 0.35 },
			alt: 'OpenPost monthly calendar with scheduled publications',
			caption: 'Every scheduled post for the month, by day and time.'
		},
		{
			name: 'Analytics',
			file: 'analytics',
			width: 2880,
			height: 1920,
			desktop: { x: 0.2, y: 0.04, w: 0.75 },
			mobile: { x: 0.22, y: 0.02, w: 0.3 },
			alt: 'OpenPost analytics with account growth and publication results',
			caption: 'Visibility, engagement, and followers across your connected accounts.'
		},
		{
			name: 'Media',
			file: 'media',
			width: 2880,
			height: 1920,
			desktop: { x: 0.2, y: 0.06, w: 0.75 },
			mobile: { x: 0.22, y: 0.17, w: 0.3 },
			alt: 'OpenPost media library with saved photos and reusable brand assets',
			caption: 'Photos, clips, and brand assets in one searchable library.'
		},
		{
			name: 'Workflows',
			file: 'workflows',
			width: 2880,
			height: 1920,
			desktop: { x: 0.07, y: 0.25, w: 0.7 },
			mobile: { x: 0.23, y: 0.3, w: 0.24 },
			alt: 'OpenPost Workflows sends breaking changes through AI writing, approval, and scheduling, while other releases become shortened drafts with tracking links',
			caption: 'A GitHub release becomes a reviewed, scheduled announcement.'
		}
	];

	const source = (view: View, theme: 'light' | 'dark') => captures[view.file][theme];
	const sourceSet = (view: View, theme: 'light' | 'dark') =>
		captureSrcset(view.file, theme, view.width);
	// Rendered width is the frame width divided by the crop width (phones below 720px).
	const sizes = (view: View) =>
		`(max-width: 720px) calc((100vw - 2rem) / ${view.mobile.w}), calc(min(100vw - 3rem, 78rem) / ${view.desktop.w})`;
	const cropStyle = (view: View) =>
		`--x: ${view.desktop.x}; --y: ${view.desktop.y}; --w: ${view.desktop.w}; --mx: ${view.mobile.x}; --my: ${view.mobile.y}; --mw: ${view.mobile.w}`;

	let selected = $state(0);
	let tablist: HTMLDivElement;

	function select(index: number, focus = false) {
		selected = (index + views.length) % views.length;
		const tab = tablist.children[selected] as HTMLElement | undefined;
		if (!tab) return;
		if (focus) tab.focus({ preventScroll: true });
		// On phones the tabs scroll sideways: bring the chosen one into view without moving the page.
		if (tablist.scrollWidth > tablist.clientWidth) {
			const offset = tab.offsetLeft - tablist.offsetLeft;
			const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
			tablist.scrollTo({
				left: offset - (tablist.clientWidth - tab.offsetWidth) / 2,
				behavior: reduced ? 'auto' : 'smooth'
			});
		}
	}

	function onkeydown(event: KeyboardEvent) {
		const next = {
			ArrowRight: selected + 1,
			ArrowLeft: selected - 1,
			Home: 0,
			End: views.length - 1
		}[event.key];
		if (next === undefined) return;
		event.preventDefault();
		select(next, true);
	}
</script>

<div class="tour" data-dither-panel use:ditherSurface>
	<div
		class="tabs"
		role="tablist"
		aria-label="Explore OpenPost"
		tabindex="-1"
		bind:this={tablist}
		{onkeydown}
	>
		{#each views as view, index (view.name)}
			<button
				type="button"
				role="tab"
				id={`tour-tab-${index}`}
				aria-controls={`tour-panel-${index}`}
				aria-selected={selected === index}
				tabindex={selected === index ? 0 : -1}
				class="focus-ring"
				onclick={() => select(index)}>{view.name}</button
			>
		{/each}
	</div>
	{#each views as view, index (view.name)}
		<div
			class="panel"
			role="tabpanel"
			id={`tour-panel-${index}`}
			aria-labelledby={`tour-tab-${index}`}
			hidden={selected !== index}
		>
			<figure>
				<div class="frame" style={cropStyle(view)}>
					<ThemeImage
						class="shot"
						lightSrc={source(view, 'light')}
						darkSrc={source(view, 'dark')}
						lightSrcset={sourceSet(view, 'light')}
						darkSrcset={sourceSet(view, 'dark')}
						sizes={sizes(view)}
						alt={view.alt}
						width={view.width}
						height={view.height}
						loading={index === 0 ? 'eager' : 'lazy'}
					/>
				</div>
				<figcaption>{view.caption}</figcaption>
			</figure>
		</div>
	{/each}
</div>

<style>
	.tour {
		overflow: hidden;
		border: 1px solid var(--border);
		border-radius: 16px;
		background: var(--marketing-section);
		color: var(--foreground);
	}
	.tabs {
		display: flex;
		gap: 4px;
		padding: 8px;
		overflow-x: auto;
		overscroll-behavior-x: contain;
		scroll-snap-type: x proximity;
		scroll-padding-inline: 8px;
		scrollbar-width: none;
	}
	.tabs::-webkit-scrollbar {
		display: none;
	}
	.tabs button {
		flex: 1 0 auto;
		min-height: 44px;
		padding: 0 16px;
		border-radius: 10px;
		font-size: 15px;
		font-weight: 500;
		white-space: nowrap;
		color: var(--muted-foreground);
		cursor: pointer;
		scroll-snap-align: start;
		transition:
			background-color var(--theme-duration-normal, 160ms) var(--marketing-ease-out),
			color var(--theme-duration-normal, 160ms) var(--marketing-ease-out);
	}
	.tabs button[aria-selected='true'] {
		background: var(--background);
		color: var(--foreground);
		box-shadow: 0 0 0 1px var(--border);
	}
	.tabs button:active {
		transform: scale(0.97);
	}
	@media (hover: hover) and (pointer: fine) {
		.tabs button:hover {
			color: var(--foreground);
		}
	}
	figure {
		display: grid;
	}
	.frame {
		position: relative;
		overflow: hidden;
		aspect-ratio: 16 / 9;
		border-block: 1px solid var(--border);
		background: var(--muted);
	}
	.frame :global(.shot) {
		position: absolute;
		top: 0;
		left: 0;
		width: calc(100% / var(--w));
		max-width: none;
		height: auto;
		transform: translate(calc(var(--x) * -100%), calc(var(--y) * -100%));
	}
	.panel:not([hidden]) .frame :global(.shot) {
		animation: tour-in 240ms var(--marketing-ease-out);
	}
	@keyframes tour-in {
		from {
			opacity: 0;
		}
	}
	figcaption {
		padding: 14px 20px 16px;
		font-size: 16px;
		line-height: 1.5;
	}
	@media (max-width: 720px) {
		.tabs button {
			flex: none;
			padding: 0 14px;
		}
		.frame {
			aspect-ratio: 4 / 5;
		}
		.frame :global(.shot) {
			width: calc(100% / var(--mw));
			transform: translate(calc(var(--mx) * -100%), calc(var(--my) * -100%));
		}
		figcaption {
			padding: 12px 16px 14px;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.tabs button {
			transition: none;
		}
		.panel:not([hidden]) .frame :global(.shot) {
			animation-duration: 120ms;
		}
	}
</style>
