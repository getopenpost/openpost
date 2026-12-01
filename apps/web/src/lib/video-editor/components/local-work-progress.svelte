<!--
	Progress for long local work (model downloads, transcription, generation).
	A known fraction shows a percentage; downloads show bytes; work that cannot
	measure itself sweeps and counts elapsed time, so it never sits at 0%.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import { onDestroy } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { formatBytes } from '#lib/byte-size.ts';
	import ProgressMeter from '#lib/components/progress-meter.svelte';

	let {
		label,
		fraction,
		receivedBytes,
		totalBytes,
		startedAt,
		phase,
		actions
	}: {
		label: string;
		/** 0–1 when the work can measure itself; null or 0 reads as running. */
		fraction: number | null;
		receivedBytes?: number;
		totalBytes?: number;
		/** `Date.now()` when the work started, for the elapsed time. */
		startedAt: number;
		/** Restarts the bar when the stage changes. */
		phase?: string;
		actions?: Snippet;
	} = $props();

	let now = $state(Date.now());
	const timer = setInterval(() => (now = Date.now()), 1000);
	onDestroy(() => clearInterval(timer));

	const measured = $derived(fraction !== null && fraction > 0 ? Math.min(1, fraction) : null);
	const bytes = (value: number) => formatBytes(value, { base: 'si' }) ?? '';
	const elapsed = $derived.by(() => {
		const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
		return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
	});
	const meta = $derived(
		receivedBytes
			? totalBytes
				? m.video_editor_progress_bytes_of({
						received: bytes(receivedBytes),
						total: bytes(totalBytes)
					})
				: bytes(receivedBytes)
			: measured !== null
				? `${Math.round(measured * 100)}%`
				: now - startedAt >= 2000
					? m.video_editor_progress_elapsed({ time: elapsed })
					: ''
	);
	const meterFraction = $derived(
		measured ?? (receivedBytes && totalBytes ? Math.min(0.99, receivedBytes / totalBytes) : null)
	);
</script>

<div class="flex flex-col gap-1" data-local-work-progress>
	<div class="flex min-h-6 items-center gap-2 text-xs">
		<!-- Only the stage is announced; the ticking time and bytes are not. -->
		<span class="min-w-0 flex-1 truncate text-[var(--video-editor-text)]" aria-live="polite"
			>{label}</span
		>
		{#if meta}
			<span class="shrink-0 text-[var(--video-editor-muted)] tabular-nums">{meta}</span>
		{/if}
		{@render actions?.()}
	</div>
	<ProgressMeter
		class="h-1 bg-[var(--video-editor-control)]"
		fillClass="bg-[var(--video-editor-primary)]"
		fraction={meterFraction}
		{label}
		{phase}
	/>
</div>
