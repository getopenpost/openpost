<!-- Audio media card poster: the clip's waveform from the shared peaks cache, drawn once visible. -->
<script lang="ts">
	import type { MediaMetadata } from '@openpost/editor-shared/media';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import {
		getWaveform,
		subscribeWaveform,
		type WaveformData
	} from '#lib/video-editor/media/waveform-client.ts';
	import { sampleSourceWaveform } from '#lib/video-editor/preview/source-audio-waveform.ts';

	let { media }: { media: MediaMetadata } = $props();

	const COLUMNS = 64;
	let host = $state<HTMLElement>();
	let visible = $state(false);
	let waveform = $state.raw<WaveformData | null>(null);
	const peaks = $derived(
		waveform && media.duration > 0
			? sampleSourceWaveform(waveform, 0, media.duration, COLUMNS)
			: null
	);
	const path = $derived.by(() => {
		if (!peaks) return '';
		let d = '';
		for (let column = 0; column < peaks.length; column += 1) {
			const height = Math.max(0.04, peaks[column] ?? 0) * 40;
			d += `M${column * 2 + 1} ${50 - height}V${50 + height}`;
		}
		return d;
	});

	$effect(() => {
		const element = host;
		if (!element) return;
		const observer = new IntersectionObserver(([entry]) => {
			if (entry?.isIntersecting) {
				visible = true;
				observer.disconnect();
			}
		});
		observer.observe(element);
		return () => observer.disconnect();
	});

	$effect(() => {
		if (!visible) return;
		const current = media;
		let active = true;
		const unsubscribe = subscribeWaveform(current.id, (next) => {
			if (active) waveform = next;
		});
		void getWaveform(current)
			.then((next) => {
				if (active) waveform = next;
			})
			.catch(() => undefined);
		return () => {
			active = false;
			unsubscribe();
		};
	});
</script>

<span bind:this={host} class="waveform-thumb" aria-hidden="true">
	{#if path}
		<svg viewBox={`0 0 ${COLUMNS * 2} 100`} preserveAspectRatio="none" class="size-full">
			<path d={path} />
		</svg>
	{:else}
		<ProtectedIcon icon="media-audio" class="size-4" />
	{/if}
</span>

<style>
	.waveform-thumb {
		display: grid;
		width: 100%;
		height: 100%;
		place-items: center;
		padding: 10% 6%;
		color: var(--video-editor-muted);
	}
	path {
		stroke: var(--video-editor-waveform, var(--video-editor-clip-audio));
		stroke-width: 1.2;
		stroke-linecap: round;
		vector-effect: non-scaling-stroke;
	}
</style>
