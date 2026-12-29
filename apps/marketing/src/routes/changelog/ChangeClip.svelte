<script lang="ts">
	import { untrack } from 'svelte';
	import { ChevronLeft, ChevronRight, ExternalLink, RotateCw, X } from '@lucide/svelte';
	import { prefersReducedMotion } from '@openpost/dither/engine';
	import type { PageData } from './$types';

	let {
		demos,
		start,
		onclose
	}: {
		demos: PageData['sections'][number]['demos'];
		start: number;
		onclose: () => void;
	} = $props();

	let track: HTMLDivElement;
	let current = $state(untrack(() => start));
	let failed = $state(false);
	const demo = $derived(demos[current]);

	function open(dialog: HTMLDialogElement) {
		dialog.showModal();
		track.scrollLeft = start * track.clientWidth;
	}

	function select(index: number) {
		if (current === index || !demos[index]) return;
		failed = false;
		current = index;
	}

	function step(delta: number) {
		const next = (current + delta + demos.length) % demos.length;
		// Jump directly so moving from the last clip to the first never plays the ones in between.
		track.scrollLeft = next * track.clientWidth;
		select(next);
	}

	function keys(event: KeyboardEvent) {
		if (event.target instanceof HTMLVideoElement || event.altKey || event.metaKey || event.ctrlKey)
			return;
		if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
			event.preventDefault();
			step(event.key === 'ArrowLeft' ? -1 : 1);
		}
	}
</script>

<svelte:window onkeydown={keys} />
<dialog class="demo-viewer" closedby="any" {@attach open} aria-label="Release demos" {onclose}>
	<div class="toolbar">
		{#if demos.length > 1}
			<button class="focus-ring" type="button" aria-label="Previous demo" onclick={() => step(-1)}
				><ChevronLeft size={20} aria-hidden="true" /></button
			>
			<span class="position">{current + 1}/{demos.length}</span>
			<button class="focus-ring" type="button" aria-label="Next demo" onclick={() => step(1)}
				><ChevronRight size={20} aria-hidden="true" /></button
			>
		{/if}
		<a
			class="focus-ring"
			href={demo.src}
			target="_blank"
			rel="noopener noreferrer"
			aria-label="Open demo in a new tab"
			title="Open demo in a new tab"><ExternalLink size={18} aria-hidden="true" /></a
		>
		<form method="dialog">
			<button class="focus-ring" aria-label="Close demo"><X size={20} aria-hidden="true" /></button>
		</form>
	</div>
	<!-- Use the browser's native pan and seek handling. Only the selected slide mounts a player. -->
	<div
		class="track"
		dir="ltr"
		bind:this={track}
		onscroll={() => select(Math.round(track.scrollLeft / track.clientWidth))}
	>
		{#each demos as item, i (item.src)}
			<div class="slide">
				{#if i === current && failed}
					<div class="error">
						<p role="status">Couldn’t load demo.</p>
						<button type="button" class="focus-ring" onclick={() => (failed = false)}
							><RotateCw size={16} aria-hidden="true" />Retry demo</button
						>
					</div>
				{:else if i === current}
					<video
						src={item.src}
						poster={item.src.replace(/\.mp4$/, '.webp')}
						controls
						autoplay
						muted
						playsinline
						loop={!prefersReducedMotion()}
						aria-label={item.title + ' demo with sample data'}
						onerror={() => (failed = true)}
					></video>
				{:else if Math.abs(current - i) === 1}
					<img src={item.src.replace(/\.mp4$/, '.webp')} alt="" loading="lazy" decoding="async" />
				{/if}
			</div>
		{/each}
	</div>
	<div class="caption" aria-live="polite" aria-atomic="true">
		<strong>{demo.title}</strong>
		{#if demo.description}<p>{demo.description}</p>{/if}
	</div>
</dialog>

<style>
	dialog {
		position: fixed;
		margin: auto;
		padding: 0;
		width: min(94vw, 52rem, max(24rem, 86dvh));
		max-width: 96vw;
		max-height: 96dvh;
		border: 1px solid var(--border);
		border-radius: 1rem;
		background: var(--background);
		color: var(--foreground);
		overscroll-behavior: contain;
	}
	dialog::backdrop {
		background: rgb(10 8 6 / 75%);
	}
	:global(html:has(dialog.demo-viewer[open])) {
		overflow: hidden;
	}
	.toolbar {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		position: sticky;
		inset-block-start: 0;
		z-index: 1;
		background: var(--background);
		gap: 2px;
		padding: 4px;
	}
	button,
	a {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 44px;
		min-height: 44px;
		border-radius: var(--radius);
		cursor: pointer;
	}
	a {
		margin-inline-start: auto;
	}
	.position {
		font-size: 0.875rem;
		font-weight: 550;
		font-variant-numeric: tabular-nums;
	}
	.track {
		display: flex;
		overflow-x: auto;
		scroll-snap-type: x mandatory;
		overscroll-behavior-x: contain;
		scrollbar-width: none;
		aspect-ratio: 10 / 9;
		max-height: 68dvh;
		width: 100%;
		background: var(--muted);
	}
	.slide {
		scroll-snap-align: start;
		scroll-snap-stop: always;
		flex: none;
		width: 100%;
		display: grid;
		place-items: center;
		grid-template-rows: minmax(0, 1fr);
	}
	video,
	img {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: contain;
	}
	.caption {
		padding: min(1rem, 4vw) min(1.25rem, 5vw);
		line-height: 1.45;
		overflow-wrap: anywhere;
	}
	.caption strong {
		font-weight: 650;
	}
	.caption p {
		margin-top: 0.2rem;
		color: var(--muted-foreground);
		font-size: 0.9375rem;
	}
	.error {
		display: grid;
		gap: 0.5rem;
		text-align: center;
	}
	.error button {
		gap: 0.5rem;
		background: var(--background);
	}
	@media (hover: hover) and (pointer: fine) {
		button:hover,
		a:hover {
			background: var(--muted);
		}
	}
</style>
