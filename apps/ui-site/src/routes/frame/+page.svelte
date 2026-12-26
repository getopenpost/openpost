<script lang="ts">
	import { onMount, type Component } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';

	const [load] = Object.values(import.meta.glob('../../../../web/src/routes/+page.svelte'));

	// The page to open is named after `#`. From here on the address is the app's own.
	onMount(() => {
		if (page.url.pathname !== '/') void goto(location.hash.slice(1) || '/', { replace: true });
	});
</script>

<!-- The app's own `/` lands on this route, because both have an empty path. -->
{#if page.url.pathname === '/'}
	{#await load() then module}
		{@const Page = (module as { default: Component }).default}
		<Page />
	{/await}
{/if}
