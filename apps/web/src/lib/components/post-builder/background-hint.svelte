<script lang="ts">
	import { onMount } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';

	/** Says that slow work goes on without the person. Mount it while the work runs. */
	let { inPage = false }: { inPage?: boolean } = $props();
	let slow = $state(false);
	onMount(() => {
		const timer = setTimeout(() => (slow = true), 8_000);
		return () => clearTimeout(timer);
	});
</script>

<!-- The line keeps its place from the start, so nothing moves when it appears. -->
<p class="min-h-5 text-sm text-muted-foreground" role="status">
	{#if slow}{inPage ? m.ideate_background_page() : m.ideate_background_dialog()}{/if}
</p>
