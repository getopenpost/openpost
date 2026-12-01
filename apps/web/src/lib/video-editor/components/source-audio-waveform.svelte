<script lang="ts">
	import { onDestroy } from 'svelte';
	import { devicePixelRatio } from 'svelte/reactivity/window';
	import { m } from '#lib/paraglide/messages.js';
	import type { MediaMetadata } from '@openpost/editor-shared/media';
	import {
		getWaveform,
		subscribeWaveform,
		type WaveformData
	} from '#lib/video-editor/media/waveform-client.ts';
	import {
		sampleSourceWaveform,
		sourceWaveformDetailWindow,
		sourceWaveformSeekTime,
		formatSourceWaveformTime
	} from '#lib/video-editor/preview/source-audio-waveform.ts';

	let {
		media,
		durationSeconds,
		currentTimeSeconds,
		onseek
	}: {
		media: MediaMetadata;
		durationSeconds: number;
		currentTimeSeconds: number;
		onseek: (timeSeconds: number) => void;
	} = $props();

	let root = $state<HTMLDivElement>();
	let canvas = $state<HTMLCanvasElement>();
	let playheadCanvas = $state<HTMLCanvasElement>();
	let width = $state(0);
	let height = $state(0);
	let waveform = $state<WaveformData | null>(null);
	let failed = $state(false);
	const overviewHeight = 34;
	const detailWindow = $derived(sourceWaveformDetailWindow(durationSeconds, currentTimeSeconds));
	const detailStart = $derived(detailWindow.start);
	const detailEnd = $derived(detailWindow.end);
	const inset = 8;
	const sampleWidth = $derived(Math.max(1, width - inset * 2));
	const overview = $derived(
		waveform ? sampleSourceWaveform(waveform, 0, durationSeconds, sampleWidth) : null
	);
	const detail = $derived(
		waveform ? sampleSourceWaveform(waveform, detailStart, detailEnd, sampleWidth) : null
	);

	$effect(() => {
		const id = media.id;
		let active = true;
		failed = false;
		waveform = null;
		const unsubscribe = subscribeWaveform(id, (next) => (waveform = next));
		void getWaveform(media)
			.then((next) => {
				if (active) waveform = next;
			})
			.catch(() => {
				if (active) failed = true;
			});
		return () => {
			active = false;
			unsubscribe();
		};
	});

	$effect(() => {
		if (!root) return;
		const measure = () => {
			const nextWidth = Math.max(1, Math.round(root?.clientWidth ?? 1));
			const nextHeight = Math.max(1, Math.round(root?.clientHeight ?? 1));
			if (nextWidth !== width) width = nextWidth;
			if (nextHeight !== height) height = nextHeight;
		};
		measure();
		let frame = 0;
		const observer = new ResizeObserver(() => {
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(measure);
		});
		observer.observe(root);
		return () => {
			cancelAnimationFrame(frame);
			observer.disconnect();
		};
	});

	let playheadColor: string | null = null;

	/** Reads resolved theme colors for canvas drawing from the canvas's own scope. */
	function themeTokens(element: Element): (name: string) => string {
		const style = getComputedStyle(element);
		return (name) => style.getPropertyValue(name).trim();
	}

	function prepareCanvas(target: HTMLCanvasElement): CanvasRenderingContext2D | null {
		const dpr = devicePixelRatio.current || 1;
		const pixelWidth = Math.max(1, Math.round(width * dpr));
		const pixelHeight = Math.max(1, Math.round(height * dpr));
		if (target.width !== pixelWidth) target.width = pixelWidth;
		if (target.height !== pixelHeight) target.height = pixelHeight;
		if (target.style.width !== `${width}px`) target.style.width = `${width}px`;
		if (target.style.height !== `${height}px`) target.style.height = `${height}px`;
		const context = target.getContext('2d');
		context?.setTransform(dpr, 0, 0, dpr, 0, 0);
		return context;
	}

	$effect(() => {
		if (!canvas || !overview || !detail || width <= 0 || height <= 0) return;
		const context = prepareCanvas(canvas);
		if (!context) return;
		const token = themeTokens(canvas);
		context.clearRect(0, 0, width, height);
		context.fillStyle = token('--video-editor-canvas');
		context.fillRect(0, 0, width, height);
		context.fillStyle = token('--video-editor-panel');
		context.fillRect(0, 0, width, overviewHeight);

		const draw = (values: Float32Array, y: number, regionHeight: number, alpha: number) => {
			const center = y + regionHeight / 2;
			const maxHeight = Math.max(1, regionHeight / 2 - 5);
			context.fillStyle = token('--video-editor-waveform');
			context.globalAlpha = alpha;
			for (let x = 0; x < values.length; x += 1) {
				const bar = Math.max(1, Math.round((values[x] ?? 0) * maxHeight));
				context.fillRect(inset + x, Math.round(center - bar), 1, bar * 2);
			}
			context.globalAlpha = 1;
		};
		draw(overview, 0, overviewHeight, 0.82);
		const detailY = overviewHeight + 8;
		draw(detail, detailY, Math.max(1, height - detailY - 8), 0.94);

		const windowLeft = inset + (detailStart / durationSeconds) * sampleWidth;
		const windowWidth = Math.max(1, ((detailEnd - detailStart) / durationSeconds) * sampleWidth);
		context.fillStyle = token('--video-editor-text');
		context.globalAlpha = 0.1;
		context.fillRect(windowLeft, 1, windowWidth, overviewHeight - 2);
		context.strokeStyle = token('--video-editor-text');
		context.globalAlpha = 0.72;
		context.strokeRect(windowLeft + 0.5, 1.5, windowWidth, overviewHeight - 3);
		context.globalAlpha = 1;
	});

	// Playback moves two cursors; retain the sampled waveform and its bitmap.
	$effect(() => {
		if (!playheadCanvas || !waveform || width <= 0 || height <= 0) return;
		const context = prepareCanvas(playheadCanvas);
		if (!context) return;
		context.clearRect(0, 0, width, height);
		const detailY = overviewHeight + 8;

		const safeTime = Math.max(0, Math.min(durationSeconds, currentTimeSeconds));
		const overviewX = inset + (safeTime / durationSeconds) * sampleWidth;
		const detailProgress =
			detailEnd - detailStart > 0 ? (safeTime - detailStart) / (detailEnd - detailStart) : 0;
		const detailX = inset + Math.max(0, Math.min(1, detailProgress)) * sampleWidth;
		// Playback redraws every frame; resolve the color once instead of per frame.
		playheadColor ??= themeTokens(playheadCanvas)('--video-editor-playhead');
		context.strokeStyle = playheadColor;
		for (const [x, y, lineHeight] of [
			[overviewX, 0, overviewHeight],
			[detailX, detailY, height - detailY]
		] as const) {
			context.beginPath();
			context.moveTo(Math.round(x) + 0.5, y);
			context.lineTo(Math.round(x) + 0.5, y + lineHeight);
			context.stroke();
		}
	});

	function seekFromPointer(event: PointerEvent): void {
		if (!root) return;
		const time = sourceWaveformSeekTime({
			clientX: event.clientX,
			clientY: event.clientY,
			rect: root.getBoundingClientRect(),
			durationSeconds,
			detailStartSeconds: detailWindow.start,
			detailEndSeconds: detailWindow.end,
			overviewHeight
		});
		onseek(time);
	}

	function pointerDown(event: PointerEvent): void {
		if (!(event.currentTarget instanceof HTMLDivElement)) return;
		event.preventDefault();
		event.currentTarget.setPointerCapture(event.pointerId);
		seekFromPointer(event);
	}

	function pointerMove(event: PointerEvent): void {
		if (!(event.currentTarget instanceof HTMLDivElement)) return;
		if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
		event.preventDefault();
		seekFromPointer(event);
	}

	function keydown(event: KeyboardEvent): void {
		const step = event.shiftKey ? 5 : 1;
		if (event.key === 'ArrowLeft') onseek(Math.max(0, currentTimeSeconds - step));
		else if (event.key === 'ArrowRight')
			onseek(Math.min(durationSeconds, currentTimeSeconds + step));
		else if (event.key === 'PageUp') onseek(Math.min(durationSeconds, currentTimeSeconds + 10));
		else if (event.key === 'PageDown') onseek(Math.max(0, currentTimeSeconds - 10));
		else if (event.key === 'Home') onseek(0);
		else if (event.key === 'End') onseek(durationSeconds);
		else return;
		event.preventDefault();
	}

	onDestroy(() => {
		waveform = null;
	});
</script>

<div
	bind:this={root}
	class="focus-visible:outline-inset relative h-full w-full cursor-crosshair touch-none overflow-hidden bg-[var(--video-editor-canvas)] select-none focus-visible:outline-2 focus-visible:outline-[oklch(0.66_0.14_45)]"
	data-testid="source-audio-waveform"
	role="slider"
	tabindex="0"
	aria-label={m.video_editor_source_audio_waveform()}
	aria-valuemin="0"
	aria-valuemax={durationSeconds}
	aria-valuenow={Math.max(0, Math.min(durationSeconds, currentTimeSeconds))}
	aria-valuetext={formatSourceWaveformTime(currentTimeSeconds)}
	onpointerdown={pointerDown}
	onpointermove={pointerMove}
	onkeydown={keydown}
>
	{#if waveform}
		<canvas bind:this={canvas} class="block"></canvas>
		<canvas bind:this={playheadCanvas} class="pointer-events-none absolute inset-0 block"></canvas>
	{:else if failed}
		<div class="absolute inset-x-4 top-1/2 h-px bg-white/20" aria-hidden="true"></div>
	{:else}
		<div
			class="absolute inset-0 animate-pulse bg-[linear-gradient(90deg,transparent,color-mix(in_oklch,var(--video-editor-text)_4%,transparent),transparent)] motion-reduce:animate-none"
			aria-hidden="true"
		></div>
	{/if}
</div>
