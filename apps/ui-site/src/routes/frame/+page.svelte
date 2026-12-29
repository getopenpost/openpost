<script lang="ts">
	import { page } from '$app/state';
	import ExamplePage from '#lib/frame/example-page.svelte';
	import { appPage } from '#lib/frame/pages.ts';

	const load = appPage('/')!;
</script>

<!-- The frame first waits for the site to name the page. -->
{#if page.url.pathname === '/'}<ExamplePage {load} />{/if}
