<script lang="ts">
	import * as Pagination from '@openpost/ui/components/pagination';

	let page = $state(6);
</script>

<Pagination.Root count={240} perPage={20} bind:page>
	{#snippet children({ pages })}
		<Pagination.Content class="flex-wrap justify-center">
			<Pagination.Item><Pagination.Previous /></Pagination.Item>
			{#each pages as item (item.key)}
				<Pagination.Item>
					{#if item.type === 'ellipsis'}
						<Pagination.Ellipsis />
					{:else}
						<Pagination.Link page={item} isActive={page === item.value} />
					{/if}
				</Pagination.Item>
			{/each}
			<Pagination.Item><Pagination.Next /></Pagination.Item>
		</Pagination.Content>
	{/snippet}
</Pagination.Root>
