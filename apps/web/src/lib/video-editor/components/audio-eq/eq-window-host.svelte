<!-- Mounts the EQ window, loaded on first open, while its target exists. -->
<script lang="ts">
	import { readEqTarget } from '$lib/video-editor/audio/eq-target';
	import { eqWindow } from '$lib/video-editor/audio/eq-window.svelte';

	let { onedit }: { onedit: () => void } = $props();

	const target = $derived(eqWindow.target);
	const visible = $derived(target !== null && readEqTarget(target).exists);
</script>

{#if target && visible}
	{#await import('./audio-eq-window.svelte') then { default: AudioEqWindow }}
		<AudioEqWindow {target} {onedit} />
	{/await}
{/if}
