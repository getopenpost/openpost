<script lang="ts">
	import { Badge } from '@openpost/ui/components/badge';
	import ItemList from '@openpost/web/lib/components/item-list.svelte';
	import ItemRow from '@openpost/web/lib/components/item-row.svelte';

	let posts = $state([
		{
			title: 'Print sale opens Friday',
			where: 'Instagram, Bluesky',
			time: 'Fri, 9:00',
			favorite: true
		},
		{ title: 'Studio tour in 40 seconds', where: 'TikTok', time: 'Sat, 18:30', favorite: false },
		{ title: 'How we mix the green glaze', where: 'LinkedIn', time: 'Mon, 8:15', favorite: false }
	]);
	let opened = $state('');
</script>

<ItemList aria-label="Scheduled posts">
	{#each posts as post (post.title)}
		<ItemRow
			onclick={() => (opened = post.title)}
			selected={opened === post.title}
			menuLabel="Actions for {post.title}"
			entries={() => [
				{
					kind: 'item',
					id: 'favorite',
					label: post.favorite ? 'Remove favorite' : 'Favorite',
					icon: 'favorite',
					run: () => (post.favorite = !post.favorite)
				},
				{ kind: 'separator', id: 'line' },
				{
					kind: 'item',
					id: 'delete',
					label: 'Delete',
					icon: 'delete',
					destructive: true,
					run: () => (posts = posts.filter(({ title }) => title !== post.title))
				}
			]}
		>
			{#snippet title()}
				<span class="truncate">{post.title}</span>
				{#if post.favorite}<Badge>Favorite</Badge>{/if}
			{/snippet}
			{#snippet detail()}{post.where}{/snippet}
			{#snippet trailing()}{post.time}{/snippet}
		</ItemRow>
	{/each}
</ItemList>
