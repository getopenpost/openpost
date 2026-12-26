<!-- A route of its own, because the app's page reads the post's id from the route. -->
<script lang="ts">
	import type { Component } from 'svelte';

	const [load] = Object.values(
		import.meta.glob('../../../../../../web/src/routes/publications/\\[id\\]/+page.svelte')
	);
</script>

{#await load() then module}
	{@const Page = (module as { default: Component }).default}
	<Page />
{/await}
