<!-- Source keyframes drawn on a video clip while "Snap cuts to keyframes" is on and the timeline is zoomed in. -->
<script lang="ts">
	import type { TimelineItem } from '../project/types';
	import { mediaPool } from '../media/pool.svelte';
	import { keyframeFramesForItem } from '../timeline/actions/keyframe-cuts';

	let { item, fps, pxPerFrame }: { item: TimelineItem; fps: number; pxPerFrame: number } = $props();

	const offsets = $derived(
		keyframeFramesForItem(item, item.mediaId ? mediaPool.get(item.mediaId) : undefined, fps).map(
			(frame) => (frame - item.from) * pxPerFrame
		)
	);
</script>

{#each offsets as offset, index (index)}
	<span
		class="pointer-events-none absolute bottom-0 z-10 h-2 w-px bg-[var(--video-editor-clip-label)] opacity-70"
		style:left={`${offset}px`}
		aria-hidden="true"
		data-keyframe-tick
	></span>
{/each}
