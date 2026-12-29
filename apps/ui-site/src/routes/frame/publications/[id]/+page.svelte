<!-- A route of its own, because the app's page reads the post's id from the route. -->
<script lang="ts">
	import type { Component } from 'svelte';
	import ExamplePage from '#lib/frame/example-page.svelte';

	const [load] = Object.values(
		import.meta.glob<{ default: Component }>(
			'../../../../../../web/src/routes/publications/\\[id\\]/+page.svelte'
		)
	);
</script>

<ExamplePage {load} />
