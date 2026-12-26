<script lang="ts">
	import { onMount } from 'svelte';
	import { Button } from '@openpost/ui/components/button';
	import SectionLoading from '@openpost/web/lib/components/section-loading.svelte';

	const workshops = ['Glaze basics, Saturday', 'Linocut for two, Sunday', 'Kiln night, Tuesday'];
	let loading = $state(false);

	function load(wait: number) {
		loading = true;
		setTimeout(() => (loading = false), wait);
	}

	onMount(() => load(2500));
</script>

<div class="mb-4 flex gap-2">
	<Button variant="outline" size="sm" disabled={loading} onclick={() => load(100)}>Quick</Button>
	<Button variant="outline" size="sm" disabled={loading} onclick={() => load(2500)}>Slow</Button>
</div>
{#if loading}
	<SectionLoading rows={3} />
{:else}
	<ul class="grid gap-2">
		{#each workshops as workshop (workshop)}
			<li class="flex h-11 items-center rounded-md border border-border px-3 text-sm">
				{workshop}
			</li>
		{/each}
	</ul>
{/if}
