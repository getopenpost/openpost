<script lang="ts">
	import ListSearch from '@openpost/web/lib/components/list-search.svelte';

	const posts = [
		'Print sale opens Friday',
		'How we mix the green glaze',
		'Studio tour in 40 seconds'
	];
	let search = $state('');
	const found = $derived(
		posts.filter((post) => post.toLowerCase().includes(search.trim().toLowerCase()))
	);
</script>

<div class="grid min-h-40 w-full max-w-sm content-start gap-3">
	<ListSearch
		label="Search posts"
		bind:value={search}
		clearLabel="Clear search"
		onclear={() => (search = '')}
	/>
	<ul class="grid gap-2 px-3 text-sm" aria-label="Posts">
		{#each found as post (post)}
			<li>{post}</li>
		{:else}
			<li class="text-muted-foreground">No posts match.</li>
		{/each}
	</ul>
</div>
