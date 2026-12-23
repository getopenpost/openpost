<!-- Types a line that was found. The whole line keeps its place from the start, and assistive
technology reads it once. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { reducedMotion } from '@openpost/ui/motion';

	let { text, still = false }: { text: string; still?: boolean } = $props();

	const TYPING_MS = 700;
	const characters = $derived([...text]);
	let shown = $state(0);
	let typing = $state(false);

	onMount(() => {
		if (still || reducedMotion()) return;
		typing = true;
		const started = performance.now();
		let frame = requestAnimationFrame(function step(now) {
			const progress = Math.min(1, (now - started) / TYPING_MS);
			shown = Math.ceil(progress * characters.length);
			if (progress < 1) frame = requestAnimationFrame(step);
			else typing = false;
		});
		return () => cancelAnimationFrame(frame);
	});
</script>

{#if typing}
	<span class="sr-only">{text}</span><span aria-hidden="true"
		>{characters.slice(0, shown).join('')}<span class="opacity-0"
			>{characters.slice(shown).join('')}</span
		></span
	>
{:else}{text}{/if}
