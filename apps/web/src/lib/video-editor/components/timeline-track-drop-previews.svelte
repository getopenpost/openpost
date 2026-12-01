<!--
	Dashed drop placeholders for one timeline track: scenes, generated items,
	stickers, stock, Lottie, effect adjustment layers and media placement.
-->
<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import type {
		TimelineDropTargets,
		TimelineTrackDropPreview
	} from './timeline-drop-targets.svelte';

	let {
		drops,
		trackId,
		clipStyle,
		timelineX,
		frameToPx
	}: {
		drops: TimelineDropTargets;
		trackId: string;
		clipStyle: (item: { from: number; durationInFrames: number; type: string }) => string;
		timelineX: (frame: number) => number;
		frameToPx: (frame: number) => number;
	} = $props();

	const media = $derived(drops.mediaDropPreview);
	const placeholders = $derived(
		[
			{
				preview: drops.generatedItemDropPreview,
				type: 'text',
				marker: 'data-generated-item-drop-preview',
				tone: 'border-fuchsia-300 bg-fuchsia-950/80'
			},
			{
				preview: drops.stickerDropPreview,
				type: 'image',
				marker: 'data-sticker-drop-preview',
				tone: 'border-amber-300 bg-amber-950/80'
			},
			{
				preview: drops.stockDropPreview,
				type: 'video',
				marker: 'data-stock-drop-preview',
				tone: 'border-sky-300 bg-sky-950/80'
			},
			{
				preview: drops.lottieDropPreview,
				type: 'video',
				marker: 'data-lottie-drop-preview',
				tone: 'border-violet-300 bg-violet-950/80'
			},
			{
				preview: drops.effectAdjustmentDropPreview,
				type: 'adjustment',
				marker: 'data-effect-adjustment-drop-preview',
				tone: 'border-[var(--video-editor-accent-strong)] bg-[var(--video-editor-clip-adjustment)]'
			}
		].filter(
			(entry): entry is typeof entry & { preview: TimelineTrackDropPreview } =>
				entry.preview?.trackId === trackId
		)
	);
</script>

{#if drops.sceneDropPreview?.trackId === trackId}
	<div
		class="pointer-events-none absolute top-1 z-20 h-[calc(100%-8px)] overflow-hidden rounded-sm border border-dashed border-[var(--video-editor-accent-strong)] bg-[var(--video-editor-clip-video)] px-2 py-1 text-xs text-[var(--video-editor-clip-label)] shadow-lg"
		style={clipStyle({
			from: drops.sceneDropPreview.from,
			durationInFrames: drops.sceneDropPreview.durationInFrames,
			type: 'video'
		})}
		data-scene-drop-preview
	>
		<span class="block truncate">{drops.sceneDropPreview.label}</span>
		<span class="sr-only" role="status" aria-live="polite">
			{m.video_editor_scene_drop_ready()}
		</span>
	</div>
{/if}
{#each placeholders as { preview, type, marker, tone } (marker)}
	<div
		class="pointer-events-none absolute top-1 z-20 flex h-[calc(100%-8px)] items-center overflow-hidden rounded-sm border border-dashed px-2 py-1 text-xs text-[var(--video-editor-clip-label)] shadow-lg {tone}"
		style={clipStyle({ from: preview.from, durationInFrames: preview.durationInFrames, type })}
		{...{ [marker]: '' }}
	>
		<span class="block truncate">{preview.label}</span>
	</div>
{/each}
{#if media && (media.trackId === trackId || media.secondaryTrackId === trackId)}
	<div
		class="pointer-events-none absolute top-1 z-20 flex h-[calc(100%-8px)] items-center overflow-hidden rounded-sm border border-dashed px-2 py-1 text-xs text-[var(--video-editor-clip-label)] shadow-lg {media.valid
			? 'border-[var(--video-editor-accent-strong)] bg-[color-mix(in_oklch,var(--video-editor-accent)_30%,transparent)]'
			: 'border-[var(--video-editor-danger)] bg-[color-mix(in_oklch,var(--video-editor-danger)_25%,transparent)]'}"
		style={`left:${timelineX(media.from)}px;width:${frameToPx(media.durationInFrames)}px`}
		data-media-drop-preview
		data-valid={String(media.valid)}
		data-reason={media.reason ?? undefined}
		data-secondary={String(media.secondaryTrackId === trackId)}
	>
		<span class="block truncate">{media.label}</span>
	</div>
{/if}
