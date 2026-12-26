<script lang="ts">
	import EmptyState from '@openpost/web/lib/components/empty-state.svelte';
	import ItemList from '@openpost/web/lib/components/item-list.svelte';
	import ItemRow from '@openpost/web/lib/components/item-row.svelte';

	const all = [
		{ name: 'Autumn sale', visits: 212 },
		{ name: 'Glaze workshop', visits: 48 }
	];
	let links = $state.raw(all);

	const archive = (name: string) => (links = links.filter((link) => link.name !== name));
</script>

{#if links.length}
	<ItemList aria-label="Links">
		{#each links as { name, visits } (name)}
			<ItemRow
				menuLabel="Actions for {name}"
				entries={() => [
					{
						kind: 'item',
						id: 'archive',
						label: 'Archive',
						icon: 'archive',
						run: () => archive(name)
					}
				]}
			>
				{#snippet title()}<span class="truncate">{name}</span>{/snippet}
				{#snippet trailing()}{visits} visits{/snippet}
			</ItemRow>
		{/each}
	</ItemList>
{:else}
	<EmptyState
		themeIconRole="link"
		title="No links"
		headingLevel={3}
		actionLabel="Bring them back"
		onAction={() => (links = all)}
	/>
{/if}
