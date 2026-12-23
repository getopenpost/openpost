<script lang="ts">
	import type { SocialAccount } from '#lib/api/client.ts';
	import ItemList from '#lib/components/item-list.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { formatActivityTime } from '#lib/relative-time.ts';
	import type { PostCommands } from './post-commands.svelte.ts';
	import { postNetworks, type PostItem } from './post-item.ts';
	import PostDraftState from './post-draft-state.svelte';
	import PostNetworks from './post-networks.svelte';
	import PostRow from './post-row.svelte';
	import type { DraftSelection } from './draft-selection.svelte.ts';

	let {
		posts,
		accounts,
		commands,
		selection,
		now
	}: {
		posts: PostItem[];
		accounts: SocialAccount[];
		commands: PostCommands;
		selection: DraftSelection;
		now: number;
	} = $props();
</script>

<ItemList>
	{#each posts as post (post.id)}
		{@const networks = postNetworks(post.destinations, accounts)}
		{@const touched = post.publication.updated_at || post.publication.created_at}
		{@const edited = m.image_editor_design_edited({ time: formatActivityTime(touched, now) })}
		<PostRow
			{post}
			entries={() => commands.menu(post)}
			picked={selection.active ? selection.has(post.id) : undefined}
			pickable={selection.canPick(post.id)}
			onpick={() => selection.toggle(post.id)}
		>
			{#snippet detail()}
				<PostDraftState {post} timeZone={commands.timeZone} {now} />
				<span
					class="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 whitespace-normal sm:hidden"
				>
					{#if networks.length}<PostNetworks {networks} />{/if}
					{edited}
				</span>
			{/snippet}
			{#snippet marks()}
				<PostNetworks {networks} />
			{/snippet}
			{#snippet trailing()}
				<time datetime={touched} class="hidden w-44 text-end text-xs whitespace-nowrap md:block"
					>{edited}</time
				>
			{/snippet}
		</PostRow>
	{/each}
</ItemList>
