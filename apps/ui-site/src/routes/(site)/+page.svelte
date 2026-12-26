<script lang="ts">
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<svelte:head>
	<title>OpenPost UI</title>
</svelte:head>

<div class="@container grid grid-cols-1 gap-px sm:grid-cols-2 2xl:grid-cols-3">
	{#each data.tiles as { entry, wide, Demo } (entry.slug)}
		<section
			class="relative flex min-h-64 min-w-0 flex-col outline outline-border"
			aria-label={entry.name}
		>
			<a
				href="/components/{entry.slug}"
				class="px-4 pt-3 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:underline"
				>{entry.name}</a
			>
			<div
				class={[
					'flex flex-1 justify-center overflow-hidden p-6',
					wide ? 'flex-col' : 'flex-wrap content-center items-center gap-3'
				]}
			>
				<Demo />
			</div>
		</section>
	{/each}
</div>
