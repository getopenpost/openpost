<script lang="ts">
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<svelte:head>
	<title>OpenPost UI</title>
</svelte:head>

<div class="@container grid grid-cols-1 gap-px bg-border sm:grid-cols-2 2xl:grid-cols-3">
	{#each data.tiles as { entry, Demo } (entry.slug)}
		<section class="relative flex min-h-64 flex-col bg-background" aria-label={entry.name}>
			<a
				href="/components/{entry.slug}"
				class="px-4 pt-3 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:underline"
				>{entry.name}</a
			>
			<div
				class="flex flex-1 flex-wrap content-center items-center justify-center gap-3 overflow-hidden p-6"
			>
				<Demo />
			</div>
		</section>
	{/each}
</div>
