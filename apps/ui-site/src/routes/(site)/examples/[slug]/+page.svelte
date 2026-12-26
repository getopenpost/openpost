<script lang="ts">
	import ExampleFrame from '#lib/frame/example-frame.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<svelte:head>
	<title>{data.example.name} · OpenPost UI</title>
</svelte:head>

<ExampleFrame
	path={data.example.path}
	title="{data.example.name} with sample data"
	class="flex-1"
/>
