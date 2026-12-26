<script lang="ts">
	import type { Component } from 'svelte';
	import { page } from '$app/state';
	import { Button } from '@openpost/ui/components/button';

	const routes = '../../../../../web/src/routes';
	const pages = import.meta.glob([
		'../../../../../web/src/routes/+page.svelte',
		'../../../../../web/src/routes/{today,calendar,publications,analytics,ideas,media,settings,workflows,studio,accounts,links}/+page.svelte',
		'../../../../../web/src/routes/inbox/*/+page.svelte'
	]);
	const load = $derived<(() => Promise<unknown>) | undefined>(
		pages[`${routes}${page.url.pathname.replace(/\/$/, '')}/+page.svelte`]
	);
	let Page = $state.raw<Component | null>(null);

	$effect(() => {
		let current = true;
		void load?.().then((module) => {
			if (current) Page = (module as { default: Component }).default;
		});
		return () => (current = false);
	});
</script>

{#if load}
	{#if Page}<Page />{/if}
{:else}
	<div class="flex min-h-80 flex-col items-center justify-center gap-4 px-6 text-center">
		<p class="text-sm text-muted-foreground">This page is not one of the examples.</p>
		<Button variant="outline" onclick={() => history.back()}>Go back</Button>
	</div>
{/if}
