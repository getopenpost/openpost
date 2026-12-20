<script lang="ts">
	import { onMount } from 'svelte';
	import { ExternalLink, Pause, Play, RotateCw } from '@lucide/svelte';

	let { src, label }: { src: string; label: string } = $props();
	let video: HTMLVideoElement;
	let state = $state<'idle' | 'loading' | 'playing' | 'failed'>('idle');
	const action = $derived(
		state === 'failed' ? 'Retry' : state === 'playing' || state === 'loading' ? 'Pause' : 'Play'
	);
	let manualPause = false;
	let manualPlay = false;

	function play() {
		if (!video.paused && !video.error) return;
		if (video.error) video.load();
		if (!video.hasAttribute('src')) video.src = src;
		state = 'loading';
		void video.play().catch((error) => {
			// A visibility change can interrupt startup. Only media failures need a retry.
			if (error.name !== 'AbortError') state = video.error ? 'failed' : 'idle';
		});
	}
	function toggle() {
		manualPause = action === 'Pause';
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
			if (disposed || state === 'failed') return;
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
		onplaying={() => (state = 'playing')}
		onwaiting={() => {
			if (!video.paused) state = 'loading';
		}}
		onpause={() => {
			if (video.paused && !video.error) state = 'idle';
		}}
		onerror={() => (state = 'failed')}
	></video>
	<button
		type="button"
		class="focus-ring"
		aria-label={action + ' demo: ' + label}
		aria-busy={state === 'loading'}
		onclick={toggle}
	>
		<span class="control">
			{#if state === 'failed'}
				<RotateCw size={16} aria-hidden="true" />
			{:else if action === 'Pause'}
				<Pause size={16} aria-hidden="true" />
			{:else}
				<Play size={16} aria-hidden="true" />
			{/if}
		</span>
	</button>
	{#if state === 'loading' || state === 'failed'}
		<span class="status" role="status"
			>{state === 'failed' ? 'Couldn’t load demo. Retry' : 'Loading…'}</span
		>
	{/if}
	<a
		class="focus-ring control"
		href={src}
		target="_blank"
		rel="noopener noreferrer"
		aria-label={'Open demo in a new tab: ' + label}
		title="Open demo in a new tab"
	>
		<ExternalLink size={16} aria-hidden="true" />
	</a>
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
		inset: 0;
		border-radius: var(--radius);
		cursor: pointer;
	}
	.control,
	.status {
		position: absolute;
		inset-block-end: 8px;
		display: grid;
		place-items: center;
		min-height: 44px;
		border-radius: 22px;
		border: 1px solid var(--border);
		box-shadow: 0 2px 6px #0002;
		background: var(--background);
		color: var(--foreground);
	}
	.control {
		width: 44px;
	}
	button .control {
		inset-inline-start: 8px;
	}
	a.control {
		inset-inline-end: 8px;
	}
	.status {
		inset-inline: 56px;
		padding: 4px 8px;
		font-size: 0.875rem;
		text-align: center;
		line-height: 1.25;
		pointer-events: none;
		overflow-wrap: anywhere;
	}
</style>
