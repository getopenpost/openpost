<script lang="ts">
	import { m } from '$lib/paraglide/messages';
	import {
		formatLinkedSyncOffset,
		linkedSyncBadgeMinimumWidth
	} from '$lib/video-editor/timeline/linked-sync-display';

	let {
		offsetFrames,
		fps,
		clipWidthPx
	}: { offsetFrames: number; fps: number; clipWidthPx: number } = $props();

	const label = $derived(formatLinkedSyncOffset(offsetFrames, fps));
	const description = $derived(m.video_editor_linked_sync_offset({ offset: label }));
	const minimumWidth = $derived(linkedSyncBadgeMinimumWidth(label));
</script>

{#if clipWidthPx >= minimumWidth}
	<span
		role="img"
		class="relative z-10 me-1 shrink-0 rounded bg-[var(--video-editor-warning)] px-1 py-0.5 font-mono text-[8px] font-semibold text-[var(--video-editor-warning-text)] ring-1 ring-[var(--video-editor-shadow)]"
		title={description}
		aria-label={description}
	>
		{label}
	</span>
{/if}
