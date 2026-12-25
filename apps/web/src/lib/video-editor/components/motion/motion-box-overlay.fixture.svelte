<!-- Mounts the drawing overlay as the preview does: only while its clip is being drawn on. -->
<script lang="ts">
	import { motionSession } from '../../motion/motion-session.svelte.ts';
	import { timelineStore } from '../../timeline/stores/timeline-store.svelte.ts';
	import MotionBoxOverlay from './motion-box-overlay.svelte';

	const item = $derived(timelineStore.itemById.get(motionSession.boxMode?.itemId ?? ''));
</script>

{#if item}
	<MotionBoxOverlay {item} width={1920} height={1080} frame={15} />
{/if}
