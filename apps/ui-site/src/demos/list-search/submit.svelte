<script lang="ts">
	import ListSearch from '@openpost/web/lib/components/list-search.svelte';

	let search = $state('glaze');
	let applied = $state('');
</script>

<div class="grid w-full max-w-sm gap-3">
	<ListSearch
		label="Search pictures"
		bind:value={search}
		onsubmit={() => (applied = search.trim())}
		submitLabel="Search"
	/>
	<p class="text-sm text-muted-foreground" role="status">
		{applied ? `Results for “${applied}”` : 'Press Enter to search.'}
	</p>
</div>
