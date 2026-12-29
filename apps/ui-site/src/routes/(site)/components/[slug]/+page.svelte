<script lang="ts">
	import Demo from '#lib/demos/demo.svelte';
	import { panel } from '#lib/theme-panel/panel.svelte.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const { entry, demos } = $derived(data);
	$effect(() => panel.about(entry));
</script>

<svelte:head>
	<title>{entry.name} · OpenPost UI</title>
</svelte:head>

<div
	class="mx-auto w-full max-w-4xl space-y-10 px-[min(1rem,5%)] py-8 wrap-anywhere sm:px-[min(2rem,6%)] sm:py-12"
>
	<header class="space-y-2">
		<h1 data-theme-type="title" data-app-title>{entry.name}</h1>
		<p class="max-w-prose text-muted-foreground">{entry.summary}</p>
		<code dir="ltr" class="block pt-1 font-mono text-xs wrap-anywhere text-muted-foreground">
			{entry.source}
		</code>
	</header>
	{#each demos as demo (`${entry.slug}/${demo.file}`)}
		<Demo {...demo} />
	{/each}
</div>
