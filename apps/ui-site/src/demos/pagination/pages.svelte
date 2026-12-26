<script lang="ts">
	import * as Pagination from '@openpost/ui/components/pagination';

	let page = $state(2);
</script>

<Pagination.Root count={30} perPage={10} bind:page>
	{#snippet children({ pages })}
		<Pagination.Content>
			<Pagination.Item><Pagination.Previous label="" /></Pagination.Item>
			{#each pages as item (item.key)}
				<Pagination.Item>
					{#if item.type === 'ellipsis'}
						<Pagination.Ellipsis />
					{:else}
						<Pagination.Link page={item} isActive={page === item.value} />
					{/if}
				</Pagination.Item>
			{/each}
			<Pagination.Item><Pagination.Next label="" /></Pagination.Item>
		</Pagination.Content>
	{/snippet}
</Pagination.Root>
