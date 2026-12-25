<!--
	One angle of the Cameras view. Plays a pooled video next to the program, or
	refreshes a still when it may not decode all the time. A paused picture shows
	the colour the program would have; grading every playing angle would cost frames.
-->
<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import {
		acquirePooledVideo,
		releasePooledVideo,
		type PooledVideoElement
	} from '#lib/video-editor/preview/video-pool.ts';
	import { drawGradedFrame } from '#lib/video-editor/effects/color-grade-tile-renderer.ts';
	import type { GpuRenderEffect } from '#lib/video-editor/effects/gpu/compositor.ts';
	import { getBrowserMediaPlaybackRate } from '#lib/video-editor/preview/shuttle.ts';

	let {
		number,
		name,
		url,
		fileTime,
		rate,
		transportRate,
		grade,
		playing,
		live,
		active,
		onpick,
		onbehind
	}: {
		number: number;
		name: string;
		url: string | undefined;
		/** Seconds in the file at the playhead, or null while this camera was off. */
		fileTime: number | null;
		/** File seconds per timeline second. */
		rate: number;
		transportRate: number;
		/** The colour effects this angle has in the program. */
		grade: readonly GpuRenderEffect[];
		playing: boolean;
		live: boolean;
		active: boolean;
		onpick: (whole: boolean) => void;
		onbehind: () => void;
	} = $props();

	/** Within this a playing angle counts as in step; correcting less would make it stutter. */
	const IN_STEP_SECONDS = 0.12;
	const LOST_SECONDS = 1;
	const STILL_EVERY_MS = 1000;

	let pooled = $state.raw<PooledVideoElement | null>(null);
	let handedOver = $state(false);
	let lastStillAt = 0;
	let losses = 0;

	let giveUp: (() => void) | null = null;

	/** Runs again for another file and after a cut. */
	function showVideo(host: HTMLElement): (() => void) | undefined {
		if (!url || handedOver) return;
		const entry = acquirePooledVideo(
			url,
			untrack(() => fileTime ?? 0)
		);
		entry.video.volume = 0;
		host.replaceChildren(entry.video);
		pooled = entry;
		// Once only: after a cut the program owns this element.
		let owned = true;
		const release = () => {
			if (!owned) return;
			owned = false;
			entry.video.remove();
			releasePooledVideo(entry);
		};
		giveUp = release;
		return () => {
			release();
			if (giveUp === release) giveUp = null;
			if (pooled === entry) pooled = null;
		};
	}

	/** Frees the running video for the program and opens another one after the cut is shown. */
	export async function handOver(): Promise<void> {
		pooled = null;
		giveUp?.();
		handedOver = true;
		await tick();
		handedOver = false;
	}

	$effect(() => {
		const video = pooled?.video;
		if (!video) return;
		if (fileTime === null) {
			if (!video.paused) video.pause();
			return;
		}
		if (playing && live) {
			video.playbackRate = getBrowserMediaPlaybackRate(rate, transportRate);
			const distance = Math.abs(video.currentTime - fileTime);
			if (video.paused) {
				if (distance > IN_STEP_SECONDS) video.currentTime = fileTime;
				void video.play().catch(() => undefined);
			} else if (distance > IN_STEP_SECONDS && !video.seeking) {
				video.currentTime = fileTime;
				losses = distance > LOST_SECONDS ? losses + 1 : losses;
				if (losses > 2) {
					losses = 0;
					onbehind();
				}
			}
			return;
		}
		if (!video.paused) video.pause();
		if (video.seeking || Math.abs(video.currentTime - fileTime) < 0.01) return;
		const now = performance.now();
		if (playing && now - lastStillAt < STILL_EVERY_MS) return;
		lastStillAt = now;
		video.currentTime = fileTime;
	});
	// A seek that ends after the playhead moved on needs one more while paused.
	$effect(() => {
		const video = pooled?.video;
		if (!video) return;
		const settle = () => {
			if (!playing && fileTime !== null && Math.abs(video.currentTime - fileTime) >= 0.01)
				video.currentTime = fileTime;
		};
		video.addEventListener('seeked', settle);
		return () => video.removeEventListener('seeked', settle);
	});

	let gradedCanvas = $state.raw<HTMLCanvasElement | null>(null);
	let gradeShown = $state(false);
	const gradeKey = $derived(JSON.stringify(grade));
	$effect(() => {
		const video = pooled?.video;
		const canvas = gradedCanvas;
		if (!video || !canvas || playing || gradeKey === '[]') {
			gradeShown = false;
			return;
		}
		const effects = untrack(() => grade);
		let current = true;
		const draw = async () => {
			if (video.seeking || video.readyState < video.HAVE_CURRENT_DATA) return;
			const drawn = await drawGradedFrame(canvas, video, effects);
			if (current) gradeShown = drawn;
		};
		void draw();
		video.addEventListener('seeked', draw);
		video.addEventListener('loadeddata', draw);
		return () => {
			current = false;
			video.removeEventListener('seeked', draw);
			video.removeEventListener('loadeddata', draw);
		};
	});
</script>

<button
	type="button"
	class="group relative aspect-video min-w-0 overflow-hidden rounded-[var(--editor-radius,5px)] bg-black text-white outline-offset-1 focus-visible:outline-2 focus-visible:outline-[var(--video-editor-accent)] disabled:cursor-default {active
		? 'ring-2 ring-[var(--video-editor-accent)]'
		: ''}"
	aria-pressed={active}
	disabled={fileTime === null}
	data-camera-tile={number}
	data-live={live}
	onclick={(event) => onpick(event.shiftKey)}
>
	<span
		{@attach showVideo}
		class="absolute inset-0 [&>video]:!object-contain"
		class:invisible={fileTime === null}
		aria-hidden="true"
	></span>
	<canvas
		bind:this={gradedCanvas}
		class="absolute inset-0 size-full object-contain"
		class:invisible={!gradeShown || fileTime === null}
		data-graded={gradeShown}
		aria-hidden="true"
	></canvas>
	{#if fileTime === null}
		<span class="absolute inset-0 grid place-items-center px-2 text-[11px] text-white/80">
			{m.video_editor_multicam_not_here()}
		</span>
	{/if}
	<span
		class="absolute inset-x-0 bottom-0 flex min-w-0 items-center gap-1.5 bg-black/70 px-1.5 py-0.5 text-start text-[11px] leading-4"
	>
		<kbd class="font-medium tabular-nums">{number}</kbd>
		<span class="min-w-0 flex-1 truncate" dir="auto">{name}</span>
	</span>
</button>
