<!-- Compact edit comparison overlay: 2-up for rolling/ripple, 4-up with baseline corners for slip/slide. -->
<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import { editPreviewStore } from '#lib/video-editor/preview/edit-preview-store.svelte.ts';
	import {
		buildEditPreviewPanels,
		createFittedVirtualItem,
		type EditPreviewPanel
	} from '#lib/video-editor/timeline/edit-preview-frames.ts';
	import PreviewLayer from './preview-layer.svelte';
	import { shouldUseAutomaticProxy } from '#lib/video-editor/media/proxy-client.ts';
	import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';

	let {
		canvasWidth,
		canvasHeight,
		urls,
		proxyUrls
	}: {
		canvasWidth: number;
		canvasHeight: number;
		urls: Record<string, string>;
		proxyUrls: Record<string, string>;
	} = $props();

	const state = $derived(editPreviewStore.current);
	const panels = $derived(
		state ? buildEditPreviewPanels(state, timelineStore.items, timelineStore.fps) : []
	);
	const isFourUp = $derived(panels.length === 4);
	const overlayLabel = $derived.by(() => {
		if (!state) return '';
		if (state.kind === 'rolling') return m.video_editor_edit_preview_rolling();
		if (state.kind === 'ripple') return m.video_editor_edit_preview_ripple();
		if (state.kind === 'slip') return m.video_editor_edit_preview_slip();
		if (state.kind === 'slide') return m.video_editor_tool_slide();
		return '';
	});

	function urlForPanel(panel: EditPreviewPanel): string | null {
		const item = panel.item;
		if (!item?.mediaId) return null;
		const media = mediaPool.get(item.mediaId);
		if (media && shouldUseAutomaticProxy(media, 'auto') && proxyUrls[item.mediaId]) {
			return proxyUrls[item.mediaId] ?? null;
		}
		return urls[item.mediaId] ?? null;
	}

	/** Panels alternate leading and trailing sides; only a trailing gap has nothing after it. */
	function gapLabel(index: number): string {
		return index % 2 === 1
			? m.video_editor_edit_preview_nothing_after()
			: m.video_editor_edit_preview_gap_label();
	}

	function displayLabel(panel: EditPreviewPanel, index: number): string {
		if (panel.label === 'OUT') return m.video_editor_edit_preview_out();
		if (panel.label === 'IN') return m.video_editor_edit_preview_in();
		return gapLabel(index);
	}
</script>

{#snippet previewPanel(panel: EditPreviewPanel, index: number, baseline: boolean)}
	<div
		class={baseline
			? 'absolute -end-1 -bottom-1 w-[42%] overflow-hidden rounded-md border border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] shadow-md sm:w-[38%]'
			: 'flex flex-col overflow-hidden rounded-md border border-[var(--video-editor-border)] bg-[var(--video-editor-panel)]'}
		data-testid={baseline ? 'edit-preview-baseline' : 'edit-preview-panel'}
		data-edit-preview-label={panel.label}
		data-edit-preview-frame={panel.frame ?? 'gap'}
		data-edit-preview-baseline={baseline ? 'true' : 'false'}
	>
		<div
			class={baseline
				? 'flex items-center justify-between gap-1 border-b border-[var(--video-editor-border)] bg-[var(--video-editor-surface)] px-1.5 py-0.5 text-xs leading-none text-[var(--video-editor-muted)]'
				: 'flex items-center justify-between gap-1 border-b border-[var(--video-editor-border)] bg-[var(--video-editor-surface)] px-2 py-1 text-xs leading-none font-medium text-[var(--video-editor-text)]'}
		>
			<span class="truncate"
				>{baseline ? m.video_editor_color_before() : displayLabel(panel, index)}</span
			>
			{#if panel.timecode}
				<span class="font-mono text-[var(--video-editor-muted)] tabular-nums">{panel.timecode}</span
				>
			{/if}
		</div>
		<div class="relative aspect-video w-full overflow-hidden bg-[var(--canvas-pasteboard)]">
			{#if panel.item}
				{@const virtual = createFittedVirtualItem(panel.item, canvasWidth, canvasHeight)}
				{@const url = urlForPanel(panel)}
				<div class="absolute inset-0">
					<PreviewLayer
						item={virtual}
						displayFrame={panel.frame ?? virtual.from}
						{url}
						audioUrl={url}
						{canvasWidth}
						{canvasHeight}
						previewScale={baseline ? 0.35 : 0.5}
						selected={false}
						onselect={() => {}}
					/>
				</div>
			{:else}
				<div
					class={baseline
						? 'flex size-full items-center justify-center bg-[repeating-linear-gradient(45deg,var(--video-editor-lane)_0_6px,var(--video-editor-lane-alt)_6px_12px)] text-xs font-medium text-[var(--video-editor-muted)]'
						: 'flex size-full items-center justify-center bg-[repeating-linear-gradient(45deg,var(--video-editor-lane)_0_8px,var(--video-editor-lane-alt)_8px_16px)] text-xs font-medium text-[var(--video-editor-muted)]'}
					data-edit-preview-gap="true"
				>
					{gapLabel(index)}
				</div>
			{/if}
		</div>
	</div>
{/snippet}

{#if state && panels.length > 0}
	<div
		class="pointer-events-none absolute inset-x-2 top-2 z-30 flex flex-col items-center gap-1"
		role="region"
		aria-label={overlayLabel}
		data-testid="edit-preview-overlay"
		data-edit-preview-kind={state.kind}
	>
		<div
			class="flex max-w-full flex-col items-center gap-1.5 rounded-lg border border-[var(--video-editor-border)] bg-[var(--video-editor-surface)]/95 p-2 text-[var(--video-editor-text)] shadow-lg backdrop-blur"
		>
			<div class="flex items-center gap-1.5 text-xs font-medium text-[var(--video-editor-muted)]">
				<span
					class="rounded bg-[var(--video-editor-control)] px-1.5 py-0.5 text-xs font-medium text-[var(--video-editor-text)]"
					>{overlayLabel}</span
				>
			</div>
			{#if isFourUp}
				<div
					class="grid w-full max-w-[min(560px,calc(100vw-16px))] grid-cols-2 gap-1.5 sm:max-w-[560px]"
					style="container-type:inline-size"
				>
					{#each panels.slice(0, 2) as panel, index (panel.label + '-main-' + index)}
						{@const corner = panels[index + 2]}
						<div class="relative">
							{@render previewPanel(panel, index, false)}
							{#if corner}
								{@render previewPanel(corner, index, true)}
							{/if}
						</div>
					{/each}
				</div>
			{:else}
				<div
					class="grid w-full max-w-[min(360px,calc(100vw-16px))] grid-cols-2 gap-1.5 sm:max-w-[360px]"
				>
					{#each panels as panel, index (panel.label + '-' + panel.frame)}
						{@render previewPanel(panel, index, false)}
					{/each}
				</div>
			{/if}
		</div>
	</div>
{/if}
