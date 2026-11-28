<script lang="ts">
	import { timelineStore } from '../timeline/stores/timeline-store.svelte';
	import AudioEffectsPanel from './audio-effects-panel.svelte';
	let { onedit = () => {} }: { onedit?: () => void } = $props();
	const item = $derived(timelineStore.itemById.get('audio'));
</script>

{#if item}<AudioEffectsPanel items={[item]} primaryId={item.id} defaultOpen {onedit} />{/if}
