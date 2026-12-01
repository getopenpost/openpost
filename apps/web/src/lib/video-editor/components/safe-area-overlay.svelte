<!--
	Safe-area guide over the program preview. Vertical canvases show where TikTok, Reels and
	Shorts draw their own UI (top bar, action column, caption band), so captions and titles stay
	clear of it; other canvases show the 90% title-safe margin. Never exported.
-->
<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { isPortraitCanvas } from '../typography/caption-style-presets';

	let { canvasWidth, canvasHeight }: { canvasWidth: number; canvasHeight: number } = $props();

	const portrait = $derived(isPortraitCanvas(canvasWidth, canvasHeight));
	/** Platform UI zones as canvas percentages, the union of TikTok, Reels and Shorts layouts. */
	const ZONES = [
		{ id: 'top', top: 0, left: 0, width: 100, height: 10 },
		{ id: 'actions', top: 45, left: 86, width: 14, height: 33 },
		{ id: 'caption', top: 78, left: 0, width: 100, height: 22 }
	] as const;
</script>

<div
	class="pointer-events-none absolute inset-0 z-20 overflow-hidden"
	aria-hidden="true"
	data-safe-area
>
	{#if portrait}
		{#each ZONES as zone (zone.id)}
			<div
				class="safe-zone absolute"
				style:top="{zone.top}%"
				style:left="{zone.left}%"
				style:width="{zone.width}%"
				style:height="{zone.height}%"
			>
				{#if zone.id === 'caption'}
					<span class="safe-label">{m.video_editor_preview_safe_area_platform()}</span>
				{/if}
			</div>
		{/each}
	{:else}
		<div class="safe-frame absolute inset-[5%]"></div>
	{/if}
</div>

<style>
	.safe-zone {
		background: var(--video-editor-safe-zone);
		outline: 1px dashed var(--video-editor-safe-zone-border);
		outline-offset: -1px;
	}
	.safe-frame {
		border: 1px dashed var(--video-editor-safe-zone-border);
	}
	.safe-label {
		position: absolute;
		inset-inline-start: 4%;
		bottom: 8%;
		font-size: 0.75rem;
		color: var(--video-editor-overlay-text);
		background: var(--video-editor-overlay);
		border-radius: 0.25rem;
		padding: 0.05rem 0.35rem;
	}
</style>
