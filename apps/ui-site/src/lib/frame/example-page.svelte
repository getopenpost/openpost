<script lang="ts">
	import type { Component } from 'svelte';
	import { Button } from '@openpost/ui/components/button';

	let { load }: { load: () => Promise<{ default: Component }> } = $props();
	let pending = $derived(load());
</script>

{#await pending}
	<p class="p-6 text-sm text-muted-foreground" role="status">Loading example…</p>
{:then page}
	<page.default />
{:catch}
	<div class="flex flex-col items-center gap-3 p-6 text-center text-sm">
		<p role="alert">Couldn’t load the example.</p>
		<Button variant="outline" onclick={() => (pending = load())}>Try again</Button>
	</div>
{/await}
