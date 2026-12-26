<script lang="ts">
	import type { Component } from 'svelte';
	import { page } from '$app/state';
	import { appPage } from '#lib/frame/pages.ts';

	const load = $derived(appPage(page.url.pathname));
	let Page = $state.raw<Component | null>(null);

	$effect(() => {
		let current = true;
		void load?.().then((module) => {
			if (current) Page = module.default;
		});
		return () => (current = false);
	});
</script>

{#if Page}<Page />{/if}
