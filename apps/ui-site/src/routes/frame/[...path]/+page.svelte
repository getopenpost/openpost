<script lang="ts">
	import { page } from '$app/state';
	import ExamplePage from '#lib/frame/example-page.svelte';
	import { appPage } from '#lib/frame/pages.ts';

	const load = $derived(appPage(page.url.pathname));
</script>

{#if load}<ExamplePage {load} />{/if}
