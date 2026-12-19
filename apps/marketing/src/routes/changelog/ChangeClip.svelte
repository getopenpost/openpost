<script lang="ts">
	import { onMount } from 'svelte';
	import { Pause, Play } from '@lucide/svelte';

	let { src, label }: { src: string; label: string } = $props();
	let video: HTMLVideoElement;
	let playing = $state(false);
	let manualPause = false;
	let manualPlay = false;

	function play() {
		if (!video.hasAttribute('src')) video.src = src;
		void video.play().catch(() => {
			/* The play button remains available when autoplay is blocked. */
		});
	}
	function toggle() {
		manualPause = !video.paused;
		manualPlay = !manualPause;
		if (manualPause) video.pause();
		else play();
	}
	onMount(() => {
		const reduce = matchMedia('(prefers-reduced-motion: reduce)');
		const browser: Navigator & { connection?: { saveData?: boolean } } = navigator;
		const saveData = browser.connection?.saveData === true;
		let visible = false;
		let disposed = false;
		function refresh() {
			if (disposed) return;
			if (
				!visible ||
				document.hidden ||
				manualPause ||
				(!manualPlay && (reduce.matches || saveData))
			)
				video.pause();
			else play();
		}
		const observer = new IntersectionObserver(
			([entry]) => {
				visible = entry.isIntersecting && entry.intersectionRatio >= 0.35;
				refresh();
			},
			{ threshold: [0, 0.35] }
		);
		observer.observe(video);
		reduce.addEventListener('change', refresh);
		document.addEventListener('visibilitychange', refresh);
		return () => {
			disposed = true;
			observer.disconnect();
			reduce.removeEventListener('change', refresh);
			document.removeEventListener('visibilitychange', refresh);
		};
	});
</script>

<div class="clip">
	<video
		bind:this={video}
		muted
		loop
		playsinline
		preload="none"
		poster={src.replace(/\.mp4$/, '.webp')}
		aria-label={label + ' Demo with sample data.'}
		onplaying={() => (playing = true)}
		onpause={() => (playing = false)}
	></video>
	<button
		type="button"
		class="focus-ring"
		aria-label={(playing ? 'Pause' : 'Play') + ' demo: ' + label}
		onclick={toggle}
	>
		{#if playing}<Pause size={16} aria-hidden="true" />{:else}<Play
				size={16}
				aria-hidden="true"
			/>{/if}
	</button>
</div>

<style>
	.clip {
		position: relative;
		max-width: 32rem;
		margin-block: 0.75rem 1.25rem;
	}
	video {
		display: block;
		width: 100%;
		aspect-ratio: 10 / 9;
		object-fit: contain;
		background: var(--muted);
		border-radius: var(--radius);
		border: 1px solid var(--border);
	}
	button {
		position: absolute;
		inset-block-end: 0.5rem;
		inset-inline-start: 0.5rem;
		display: grid;
		place-items: center;
		width: 44px;
		height: 44px;
		border-radius: 50%;
		border: 1px solid var(--border);
		background: var(--background);
		color: var(--foreground);
		cursor: pointer;
	}
</style>
