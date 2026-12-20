<script lang="ts">
	import { ChevronLeft, ChevronRight, Play } from '@lucide/svelte';
	import type { PageData } from './$types';

	let {
		demos,
		label,
		onplay
	}: {
		demos: PageData['sections'][number]['demos'];
		label: string;
		onplay: (event: MouseEvent, index: number) => void;
	} = $props();

	let track: HTMLDivElement;
	let before = $state(false);
	let after = $state(false);

	function update() {
		const x = Math.abs(track.scrollLeft);
		before = x > 1;
		after = track.scrollWidth - track.clientWidth - x > 1;
	}

	function observe(node: HTMLDivElement) {
		const observer = new ResizeObserver(update);
		observer.observe(node);
		return () => observer.disconnect();
	}

	function move(direction: number) {
		const sign = getComputedStyle(track).direction === 'rtl' ? -1 : 1;
		track.scrollBy({ left: sign * direction * track.clientWidth * 0.8 });
	}
</script>

<section class="gallery" aria-label={label + ' release demos'} class:before class:after>
	<div class="track" bind:this={track} {@attach observe} onscroll={update}>
		{#each demos as demo, i (demo.src)}
			<a
				href={demo.src}
				class="preview focus-ring"
				aria-haspopup="dialog"
				aria-label={'Play demo: ' + demo.title}
				onclick={(event) => onplay(event, i)}
			>
				<span class="still">
					<img
						src={demo.src.replace(/\.mp4$/, '.webp')}
						width="800"
						height="720"
						loading="lazy"
						decoding="async"
						alt=""
					/>
					<span class="play"><Play size={14} fill="currentColor" aria-hidden="true" /></span>
				</span>
				{demo.title}
			</a>
		{/each}
	</div>
	{#if before || after}
		<button
			class="back focus-ring"
			type="button"
			aria-label="Earlier demos"
			disabled={!before}
			onclick={() => move(-1)}><ChevronLeft aria-hidden="true" /></button
		>
		<button
			class="forward focus-ring"
			type="button"
			aria-label="More demos"
			disabled={!after}
			onclick={() => move(1)}><ChevronRight aria-hidden="true" /></button
		>
	{/if}
</section>

<style>
	.gallery {
		position: relative;
		--tile: min(11rem, 66%);
		--start-fade: 0px;
		--end-fade: 0px;
		--to-end: to right;
	}
	.gallery:dir(rtl) {
		--to-end: to left;
	}
	.before {
		--start-fade: 3rem;
	}
	.after {
		--end-fade: 3rem;
	}
	.track {
		display: flex;
		gap: 0.875rem;
		padding: 4px;
		scroll-padding: 4px;
		overflow-x: auto;
		overscroll-behavior-x: contain;
		scrollbar-width: none;
		scroll-snap-type: x proximity;
		mask-image: linear-gradient(
			var(--to-end),
			transparent,
			black var(--start-fade),
			black calc(100% - var(--end-fade)),
			transparent
		);
	}
	.track:focus-within {
		mask-image: none;
	}
	.preview {
		flex: 0 0 var(--tile);
		min-width: 0;
		scroll-snap-align: start;
		border-radius: var(--radius);
		color: var(--foreground);
		font-size: 0.875rem;
		font-weight: 580;
		line-height: 1.35;
	}
	.still {
		position: relative;
		display: block;
		margin-bottom: 0.5rem;
		border-radius: var(--radius);
		border: 1px solid var(--border);
		background: var(--muted);
		overflow: hidden;
	}
	img {
		display: block;
		width: 100%;
		height: auto;
		aspect-ratio: 10 / 9;
		object-fit: contain;
	}
	.play,
	button {
		position: absolute;
		display: grid;
		place-items: center;
		border-radius: 50%;
	}
	.play {
		background: rgb(20 16 12 / 85%);
		color: white;
		inset-block-end: 0.5rem;
		inset-inline-start: 0.5rem;
		width: 2rem;
		height: 2rem;
	}
	button {
		inset-block-start: calc(50% - 1rem);
		transform: translateY(-50%);
		width: 44px;
		height: 44px;
		border: 1px solid var(--border);
		background: var(--background);
		box-shadow: 0 2px 6px #0002;
		cursor: pointer;
	}
	button:dir(rtl) {
		scale: -1 1;
	}
	button:disabled {
		visibility: hidden;
	}
	.back {
		inset-inline-start: 4px;
	}
	.forward {
		inset-inline-end: 4px;
	}
	@media (hover: hover) and (pointer: fine) {
		.preview:hover .still {
			border-color: var(--primary);
		}
		.preview:hover .play {
			background: var(--primary);
			color: var(--primary-foreground);
		}
		button:hover {
			background: var(--muted);
		}
	}
	@media (prefers-reduced-motion: no-preference) {
		.track {
			scroll-behavior: smooth;
		}
		.play,
		.still {
			transition:
				background-color 150ms ease,
				border-color 150ms ease;
		}
	}
</style>
